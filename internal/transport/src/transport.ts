import { parseJsonText } from "./json.js";
import {
  backoffDelayMs,
  isRetryableStatus,
  type RetryDelay,
  readRetryAfterMs,
  sleep,
} from "./retry.js";
import { type AbortSignalLike, isAbortLike, linkSignals, raceAbort } from "./signals.js";
import { type CachedToken, isTokenReusable, tokenFromWire } from "./token.js";

const REQUEST_ID_HEADER = "x-request-id";

/**
 * How long one shared token request may take, retries included. It outlives
 * the call that started it, so it needs a limit of its own.
 */
const TOKEN_REQUEST_LIMIT_MS = 10_000;

/**
 * Builds each package's public errors. The transport never builds an error
 * itself, so each package keeps its own error types.
 */
export interface TransportErrors {
  /** The token endpoint could not be reached. `cause` is the fetch error. */
  tokenUnreachable(cause: unknown): unknown;
  /** The token endpoint answered with a non-2xx status. */
  tokenRejected(status: number, retryAfterMs: number | undefined): unknown;
  /** The token response was not JSON, or not a usable bearer token. `status` is the 2xx it came with. */
  tokenMalformed(
    problem: "json" | "shape",
    status: number,
    retryAfterMs: number | undefined,
  ): unknown;
  /** The call's deadline passed. */
  timeout(timeoutMs: number): unknown;
  /**
   * The caller's signal aborted the call. `thrown` is what the aborted step
   * rejected with: the fetch error, or the linked signal's reason.
   */
  aborted(reason: unknown, thrown: unknown): unknown;
  /** The request or its response body failed, and no retry is left. */
  network(cause: unknown, path: string): unknown;
}

export interface RequestEvent {
  url: string;
  path: string;
}

export interface ResponseEvent extends RequestEvent {
  status: number;
  elapsedMs: number;
  requestId: string | undefined;
}

export interface ErrorEvent extends RequestEvent {
  elapsedMs: number;
  error: unknown;
}

/** Called around each API request, not token requests. Bodies are never passed. */
export interface TransportObserver {
  onRequest?(event: RequestEvent): void;
  onResponse?(event: ResponseEvent): void;
  onError?(event: ErrorEvent): void;
}

export interface TransportSettings {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  /** The API origin. Also the token audience. */
  baseUrl: string;
  scope: string;
  maxRetries: number;
  fetch: typeof globalThis.fetch;
  userAgent: string;
  errors: TransportErrors;
  observer?: TransportObserver | undefined;
  /**
   * The reason `fetch` sees when the caller aborts. Defaults to the caller's
   * reason unchanged. It must not throw: it runs in an abort listener.
   */
  callerAbortReason?: ((reason: unknown) => unknown) | undefined;
}

/**
 * Which failures a call retries.
 *
 * - `transient`: 408, 429, 5xx, network faults and failed response bodies.
 *   Only for a call the API can deduplicate, such as one with a reference or
 *   an `Idempotency-Key`.
 * - `rateLimitOnly`: 429 only. The API rejects a rate-limited call before it
 *   does anything, so even a call it cannot deduplicate can repeat it.
 */
export type RetryPolicy = "transient" | "rateLimitOnly";

export interface PostOptions {
  path: string;
  body: unknown;
  /** Deadline for the whole call, including token requests and retries. Validated by the caller. */
  timeoutMs: number;
  signal?: AbortSignalLike | undefined;
  retry: RetryPolicy;
  /** Headers every attempt sends, such as `Idempotency-Key`. */
  headers?: Record<string, string> | undefined;
}

/** The final response of a call, with its body read. */
export interface ApiResponse {
  status: number;
  ok: boolean;
  text: string;
  requestId: string | undefined;
  retryAfterMs: number | undefined;
}

/** A failure the retry loop must pass through unchanged, such as a token error. */
class Settled {
  readonly error: unknown;

  constructor(error: unknown) {
    this.error = error;
  }
}

/**
 * The retries and time one call has left. Token requests and API requests
 * draw on the same budget, so a token outage cannot multiply a call's attempts.
 */
class RetryBudget {
  #used = 0;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;
  readonly #startedAtMs = performance.now();

  constructor(maxRetries: number, timeoutMs: number) {
    this.#maxRetries = maxRetries;
    this.#timeoutMs = timeoutMs;
  }

  /** The backoff before the next retry. */
  nextBackoffMs(): number {
    return backoffDelayMs(this.#used + 1);
  }

  /**
   * Spend one retry if one is left and a wait of `delayMs` ends before the
   * deadline, and within `limitMs` when given. False means the call ends with
   * the failure it has.
   */
  take(delayMs: number, limitMs = Number.POSITIVE_INFINITY): boolean {
    const remainingMs = this.#timeoutMs - (performance.now() - this.#startedAtMs);
    if (this.#used >= this.#maxRetries || delayMs >= Math.min(remainingMs, limitMs)) {
      return false;
    }
    this.#used += 1;
    return true;
  }
}

/** One token request's failure, and whether another request may succeed. */
interface TokenFailure {
  /** Builds the package's error. Each call gets its own, because packages record per-call details on it. */
  error: () => unknown;
  retryable: boolean;
  retryAfterMs: number | undefined;
}

/** A token request whose retries are spent. Every call that waited on it builds its own error from it. */
class FailedTokenRequest {
  readonly error: () => unknown;

  constructor(error: () => unknown) {
    this.error = error;
  }
}

/**
 * Sends authenticated JSON requests to a Verifiabl API. It fetches, caches
 * and refreshes OAuth tokens, retries a 401 once with a fresh token, retries
 * transient failures and applies one deadline to the whole call.
 */
export class ApiTransport {
  delay: RetryDelay = sleep;
  /** A seam so tests can shorten {@link TOKEN_REQUEST_LIMIT_MS}. */
  tokenRequestLimitMs = TOKEN_REQUEST_LIMIT_MS;
  readonly #settings: TransportSettings;
  #tokenCache: CachedToken | undefined;
  /** The token request concurrent calls share. It runs to its own limit, not a call's deadline. */
  #tokenInFlight: Promise<CachedToken> | undefined;

  constructor(settings: TransportSettings) {
    this.#settings = settings;
  }

  /** POST `body` to `path`. Resolves with the final response, 2xx or not. */
  async post(options: PostOptions): Promise<ApiResponse> {
    // One deadline covers the whole call: token fetches, requests, the 401
    // refresh, and every retry with its wait.
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const linked = linkSignals(options.signal, deadline, this.#settings.callerAbortReason);
    try {
      return await this.#attempts(options, linked.signal);
    } catch (error) {
      throw this.#failure(error, options, deadline);
    } finally {
      linked.release();
    }
  }

  async #attempts(options: PostOptions, signal: AbortSignal): Promise<ApiResponse> {
    const budget = new RetryBudget(this.#settings.maxRetries, options.timeoutMs);
    const json = JSON.stringify(options.body);

    while (true) {
      let response: Response;
      let text: string;
      try {
        response = await this.#sendWithAuth(options, json, signal, budget);
        // fetch resolves at the headers, so a connection can still fail while
        // the body arrives. Retry that like any network fault.
        text = await response.text();
      } catch (error) {
        if (
          error instanceof Settled ||
          signal.aborted ||
          isAbortLike(error) ||
          options.retry !== "transient"
        ) {
          throw error;
        }
        const backoffMs = budget.nextBackoffMs();
        if (!budget.take(backoffMs)) {
          throw error;
        }
        await this.delay(backoffMs, signal);
        continue;
      }

      const retryAfterMs = readRetryAfterMs(response.headers);
      if (shouldRetryStatus(response.status, options.retry)) {
        // A server-provided Retry-After is never shortened. A wait past the
        // deadline ends the call with this response and its Retry-After.
        const delayMs = retryAfterMs ?? budget.nextBackoffMs();
        if (budget.take(delayMs)) {
          await this.delay(delayMs, signal);
          continue;
        }
      }

      return {
        status: response.status,
        ok: response.ok,
        text,
        requestId: response.headers.get(REQUEST_ID_HEADER) ?? undefined,
        retryAfterMs,
      };
    }
  }

  #failure(error: unknown, options: PostOptions, deadline: AbortSignal): unknown {
    if (error instanceof Settled) {
      return error.error;
    }
    if (options.signal?.aborted) {
      return this.#settings.errors.aborted(options.signal.reason, error);
    }
    if (deadline.aborted) {
      return this.#settings.errors.timeout(options.timeoutMs);
    }
    return this.#settings.errors.network(error, options.path);
  }

  /**
   * Send one request, refreshing the OAuth token and retrying exactly once on a
   * 401. Transient retries are layered on top by {@link ApiTransport.post}.
   */
  async #sendWithAuth(
    options: PostOptions,
    json: string,
    signal: AbortSignal,
    budget: RetryBudget,
  ): Promise<Response> {
    const first = await this.#send(options, json, signal, budget);
    if (first.response.status !== 401) {
      return first.response;
    }
    await discardBody(first.response);
    // Clear only the rejected token: a late 401 must not clear a token
    // another call has just refreshed.
    if (this.#tokenCache?.accessToken === first.bearerToken) {
      this.#tokenCache = undefined;
    }
    return (await this.#send(options, json, signal, budget)).response;
  }

  async #send(
    options: PostOptions,
    json: string,
    signal: AbortSignal,
    budget: RetryBudget,
  ): Promise<{ response: Response; bearerToken: string }> {
    const startedAtMs = Date.now();
    let bearerToken: string;
    try {
      bearerToken = await this.#getBearerToken(signal, budget);
    } catch (error) {
      // The token request has had its retries, so its failure is final for
      // this call; an abort keeps its own path.
      throw signal.aborted || error instanceof Settled ? error : new Settled(error);
    }

    const url = `${this.#settings.baseUrl}${options.path}`;
    const observer = this.#settings.observer;
    observer?.onRequest?.({ url, path: options.path });
    let response: Response;
    try {
      response = await this.#settings.fetch(url, {
        method: "POST",
        headers: {
          ...options.headers,
          authorization: `Bearer ${bearerToken}`,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": this.#settings.userAgent,
        },
        body: json,
        signal,
      });
    } catch (error) {
      observer?.onError?.({ url, path: options.path, elapsedMs: Date.now() - startedAtMs, error });
      throw error;
    }
    observer?.onResponse?.({
      url,
      path: options.path,
      status: response.status,
      elapsedMs: Date.now() - startedAtMs,
      requestId: response.headers.get(REQUEST_ID_HEADER) ?? undefined,
    });
    return { response, bearerToken };
  }

  async #getBearerToken(signal: AbortSignal, budget: RetryBudget): Promise<string> {
    const cached = this.#tokenCache;
    if (cached !== undefined && isTokenReusable(cached)) {
      return cached.accessToken;
    }

    if (signal.aborted) {
      throw signal.reason;
    }
    // Single flight: concurrent calls wait for one token request, retries
    // included, and share its result rather than retry again. Each call stops
    // waiting at its own deadline or abort; the request carries on to its own
    // limit, and a token that arrives after every call has gone is cached.
    const flight = this.#tokenInFlight ?? this.#startTokenFlight(budget);
    try {
      return (await raceAbort(flight, signal)).accessToken;
    } catch (error) {
      throw error instanceof FailedTokenRequest && !signal.aborted
        ? new Settled(error.error())
        : error;
    }
  }

  /**
   * Start the shared token request. Its retries spend the budget of the call
   * that starts it. A retry is admitted only if its wait ends before that
   * call's deadline and the request's own time limit; once admitted, the
   * attempt can outlive the starting call.
   */
  #startTokenFlight(budget: RetryBudget): Promise<CachedToken> {
    const limitMs = this.tokenRequestLimitMs;
    const flight = this.#requestAccessToken(AbortSignal.timeout(limitMs), limitMs, budget);
    this.#tokenInFlight = flight;
    // Cache the token and retire the request in one step, so a call that
    // rejects the new token with a 401 starts a new request instead of
    // joining this one. No request starts while this one is in flight, so
    // retiring it never clears a newer one. Waiting calls handle a failure.
    void flight.then(
      (token) => {
        this.#tokenCache = token;
        this.#tokenInFlight = undefined;
      },
      () => {
        this.#tokenInFlight = undefined;
      },
    );
    return flight;
  }

  /**
   * Request a token, retrying 408, 429, 5xx and network faults within the
   * budget and `limitMs`, which `limit` enforces. Rejects with a
   * {@link FailedTokenRequest}.
   */
  async #requestAccessToken(
    limit: AbortSignal,
    limitMs: number,
    budget: RetryBudget,
  ): Promise<CachedToken> {
    const endsAtMs = performance.now() + limitMs;
    try {
      while (true) {
        const outcome = await this.#tokenAttempt(limit);
        if ("accessToken" in outcome) {
          return outcome;
        }
        // A server-provided Retry-After is never shortened.
        const delayMs = outcome.retryAfterMs ?? budget.nextBackoffMs();
        if (!outcome.retryable || !budget.take(delayMs, endsAtMs - performance.now())) {
          throw new FailedTokenRequest(outcome.error);
        }
        await this.delay(delayMs, limit);
      }
    } catch (error) {
      if (limit.aborted && !(error instanceof FailedTokenRequest)) {
        throw new FailedTokenRequest(() =>
          this.#settings.errors.tokenUnreachable(tokenRequestTimeout(limitMs)),
        );
      }
      throw error;
    }
  }

  async #tokenAttempt(signal: AbortSignal): Promise<CachedToken | TokenFailure> {
    const { errors } = this.#settings;
    const unreachable = (error: unknown): TokenFailure => {
      if (signal.aborted) {
        throw error;
      }
      // As for API requests, an AbortError that no signal raised is not replayed.
      return {
        error: () => errors.tokenUnreachable(error),
        retryable: !isAbortLike(error),
        retryAfterMs: undefined,
      };
    };

    let response: Response;
    try {
      response = await this.#settings.fetch(this.#settings.tokenUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": this.#settings.userAgent,
        },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: this.#settings.clientId,
          client_secret: this.#settings.clientSecret,
          audience: this.#settings.baseUrl,
          scope: this.#settings.scope,
        }),
        signal,
      });
    } catch (error) {
      return unreachable(error);
    }

    const retryAfterMs = readRetryAfterMs(response.headers);
    if (!response.ok) {
      await discardBody(response);
      return {
        error: () => errors.tokenRejected(response.status, retryAfterMs),
        retryable: isRetryableStatus(response.status),
        retryAfterMs,
      };
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      return unreachable(error);
    }
    const parsed = parseJsonText(text);
    if (parsed === undefined) {
      return {
        error: () => errors.tokenMalformed("json", response.status, retryAfterMs),
        retryable: false,
        retryAfterMs,
      };
    }
    const token = tokenFromWire(parsed.value, Date.now());
    if (token === undefined) {
      return {
        error: () => errors.tokenMalformed("shape", response.status, retryAfterMs),
        retryable: false,
        retryAfterMs,
      };
    }
    return token;
  }
}

/**
 * Not an abort error: the call's own deadline has not passed, so packages
 * report this as an unreachable token endpoint.
 */
function tokenRequestTimeout(limitMs: number): Error {
  return new Error(`The token request did not complete within ${limitMs} ms`);
}

function shouldRetryStatus(status: number, policy: RetryPolicy): boolean {
  return policy === "transient" ? isRetryableStatus(status) : status === 429;
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // A body that is already errored can reject cancellation. The response is
    // being discarded, so that error must not prevent the next attempt.
  }
}
