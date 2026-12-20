import {
  type AbortSignalLike,
  ApiTransport,
  abortError,
  apiOrigin,
  assertMaxRetries,
  assertTimeoutMs,
  isAbortLike,
  parseJsonText,
  type TransportErrors,
  type TransportObserver,
  tokenEndpoint,
} from "@verifiabl/internal-transport";
import {
  generateVerifiablReference,
  resolveEnvironment,
  type VerifiablEnvironment,
} from "./payload.js";
import {
  type BatchRecordRequest,
  type BatchRecordResult,
  batchRecordRequestSchema,
  IV_REUSED_CODE,
  localBatchValidationError,
  type RegisterAndBuildBarcodeRequest,
  type RegisterAndBuildBarcodeResponse,
  type RegisterNonPiiBatchRequest,
  type RegisterNonPiiBatchResponse,
  type RegisterNonPiiRequest,
  type RegisterNonPiiResponse,
  registerAndBuildBarcodeFromWire,
  registerAndBuildBarcodeRequestSchema,
  registerAndBuildBarcodeToWire,
  registerNonPiiBatchEnvelopeSchema,
  registerNonPiiBatchFromWire,
  registerNonPiiBatchToWire,
  registerNonPiiRequestSchema,
  registrationFromWire,
  registrationToWire,
  SUPPORTED_PAYSLIP_SCHEMAS,
  type VerifiablErrorBody,
  type VerifiablErrorCode,
  verifiablErrorBodySchema,
} from "./types.js";

/**
 * Error thrown for any non-2xx Verifiabl API response. Match on `code`
 * (stable) rather than `message` (may change).
 *
 * `code` is "INTERNAL_ERROR" when the response carried no parseable
 * Verifiabl error body (e.g. a gateway error page); check `status` for
 * the raw HTTP status in that case.
 */
export class VerifiablApiError extends Error {
  readonly status: number;
  readonly code: VerifiablErrorCode;
  readonly body: VerifiablErrorBody | undefined;
  /**
   * The response's `X-Request-Id`, from the last attempt when the call was
   * retried. Quote it to Verifiabl support.
   */
  readonly requestId: string | undefined;
  /**
   * Wait the server asked for in `Retry-After`, in milliseconds. Undefined if
   * absent or unusable. Does not mean the request is safe to retry.
   */
  readonly retryAfterMs: number | undefined;

  constructor(
    status: number,
    body: VerifiablErrorBody | undefined,
    requestId?: string,
    retryAfterMs?: number,
  ) {
    super(body?.error ?? `Verifiabl API request failed with status ${status}`);
    this.name = "VerifiablApiError";
    this.status = status;
    this.code = body?.code ?? "INTERNAL_ERROR";
    this.body = body;
    this.requestId = requestId;
    this.retryAfterMs = retryAfterMs;
  }
}

const IV_REUSE_MESSAGE =
  "The iv in encryption_metadata is already registered to your issuer. Encrypt the " +
  "payslip again with encryptPii to get a new iv, then resend the record with the " +
  "new encryption metadata. Rebuild any barcode that you rendered from the previous " +
  "ciphertext. Resending the record unchanged gives the same result.";

/**
 * Thrown when the API rejects a registration because its
 * `encryptionMetadata.iv` is already registered to your issuer. A subclass of
 * {@link VerifiablApiError}, so existing handling still catches it.
 *
 * Encrypt the payslip again with `encryptPii` to get a new iv, resend the
 * record with the new encryption metadata, and rebuild any barcode that you
 * rendered from the previous ciphertext. Resending the same request gives the
 * same result.
 */
export class VerifiablIvReuseError extends VerifiablApiError {
  constructor(
    status: number,
    body: VerifiablErrorBody | undefined,
    requestId?: string,
    retryAfterMs?: number,
  ) {
    super(status, body, requestId, retryAfterMs);
    this.name = "VerifiablIvReuseError";
    this.message = IV_REUSE_MESSAGE;
  }
}

function createApiError(
  status: number,
  body: VerifiablErrorBody | undefined,
  requestId: string | undefined,
  retryAfterMs: number | undefined,
): VerifiablApiError {
  if (body?.code === IV_REUSED_CODE) {
    return new VerifiablIvReuseError(status, body, requestId, retryAfterMs);
  }
  return new VerifiablApiError(status, body, requestId, retryAfterMs);
}

/**
 * Error thrown when an OAuth access token cannot be obtained. `status` is
 * the HTTP status returned by the token endpoint, including a 2xx whose body
 * was not a usable token. It is undefined when no response arrived or its body
 * could not be read.
 */
export class VerifiablAuthError extends Error {
  readonly status: number | undefined;
  /**
   * Wait the token endpoint asked for in `Retry-After`, in milliseconds.
   * Undefined if absent or unusable. Does not mean a retry will succeed.
   */
  readonly retryAfterMs: number | undefined;

  constructor(message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.name = "VerifiablAuthError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export type { VerifiablEnvironment } from "./payload.js";

/**
 * How the client authenticates to the Verifiabl API.
 *
 * Pass the OAuth2 `clientId`/`clientSecret` issued during onboarding and
 * the client fetches, caches, and refreshes access tokens automatically.
 */
export interface VerifiablAuth {
  /** OAuth client id issued by Verifiabl during onboarding. */
  clientId: string;
  /** OAuth client secret. Load from a secrets manager; never hard-code it. */
  clientSecret: string;
  /**
   * OAuth token endpoint (default: the environment's auth service,
   * e.g. https://auth.verifiabl.io/oauth/token). Overrides must use a
   * Verifiabl auth host, or localhost for local development.
   */
  tokenUrl?: string;
}

const ISSUER_SCOPE = "verifiabl:issuer";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;

export interface VerifiablRequestOptions {
  /**
   * Deadline for this call, including token requests and retries, in whole
   * milliseconds. Defaults to the client's timeoutMs.
   */
  timeoutMs?: number;
  /** Abort signal for this request. */
  signal?: AbortSignal;
}

export interface VerifiablRequestEvent {
  method: "POST";
  url: string;
  path: string;
}

export interface VerifiablResponseEvent extends VerifiablRequestEvent {
  status: number;
  elapsedMs: number;
  /** The response's `X-Request-Id`. Quote it to Verifiabl support. */
  requestId: string | undefined;
}

export interface VerifiablErrorEvent extends VerifiablRequestEvent {
  elapsedMs: number;
  error: unknown;
}

// Replaced with the package version in both published bundles at build time.
declare const __VERIFIABL_ISSUER_VERSION__: string;

export interface VerifiablClientOptions {
  /** How to authenticate. See {@link VerifiablAuth}. */
  auth: VerifiablAuth;
  /** API environment. Defaults to "production". */
  environment?: VerifiablEnvironment;
  /**
   * Advanced local development override for issuer API calls
   * (`registerNonPii`, `registerNonPiiBatch`, and `registerAndBuildBarcode`). Most
   * integrations should leave this unset and use `environment` instead.
   * Must use https, except localhost may use http.
   */
  issuerBaseUrl?: string;
  /**
   * Deadline for each call, including token requests and retries, in whole
   * milliseconds (default: 30000).
   */
  timeoutMs?: number;
  /**
   * Maximum automatic retries after the first attempt (default: 2). Retries
   * use exponential backoff with jitter and honour `Retry-After`. Registration
   * calls carry client-generated references and retry `429`, `408`, `5xx`, and
   * network faults. `registerAndBuildBarcode` retries only `429` because its
   * server-generated reference cannot deduplicate an ambiguous replay. Every
   * call retries `408`, `429`, `5xx` and network faults on the OAuth token
   * request within the same limit. A retry whose wait would outlast the
   * deadline is skipped, and the call rejects with the last response's error,
   * network error or `VerifiablAuthError`.
   */
  maxRetries?: number;
  /** Custom fetch implementation (for testing or instrumentation). */
  fetch?: typeof globalThis.fetch;
  /** Called before each Verifiabl API request. Bodies are not included. */
  onRequest?: (event: VerifiablRequestEvent) => void;
  /** Called after each Verifiabl API response. Bodies are not included. */
  onResponse?: (event: VerifiablResponseEvent) => void;
  /** Called when an issuer API request fails before receiving a response. */
  onError?: (event: VerifiablErrorEvent) => void;
}

/**
 * Minimal typed client for the Verifiabl API. Uses native fetch with no
 * runtime HTTP dependencies. Requires Node.js 20+.
 */
export class VerifiablClient {
  private readonly transport: ApiTransport;
  private readonly timeoutMs: number;

  constructor(options: VerifiablClientOptions) {
    const origins = resolveEnvironment(options.environment ?? "production");
    const auth = validateAuth(options.auth);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    assertTimeoutMs(timeoutMs);
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    assertMaxRetries(maxRetries);
    if (options.fetch === undefined && globalThis.fetch === undefined) {
      throw new Error("A fetch implementation is required");
    }
    this.timeoutMs = timeoutMs;
    this.transport = new ApiTransport({
      clientId: auth.clientId,
      clientSecret: auth.clientSecret,
      tokenUrl: auth.tokenUrl === undefined ? origins.tokenUrl : tokenEndpoint(auth.tokenUrl),
      baseUrl: apiOrigin(options.issuerBaseUrl ?? origins.issuerBaseUrl, "issuerBaseUrl"),
      scope: ISSUER_SCOPE,
      maxRetries,
      fetch: options.fetch ?? globalThis.fetch,
      userAgent: `verifiabl-issuer-node/${__VERIFIABL_ISSUER_VERSION__} (node ${process.versions.node})`,
      errors: issuerErrors,
      observer: observerFor(options),
      // A custom fetch sees an AbortError, whatever reason the caller gave.
      callerAbortReason: abortError,
    });
  }

  /**
   * Register non-PII payslip data and decryption metadata. Returns the
   * Verifiabl reference to embed in a locally generated barcode. The SDK
   * generates and sends a reference when one is not supplied, making transient
   * failures safe to retry. Supply and persist `verifiablReference` when retries
   * must remain correlated across separate calls or process restarts.
   *
   * Throws {@link VerifiablIvReuseError} when the iv has already been
   * registered by this issuer.
   */
  async registerNonPii(
    request: RegisterNonPiiRequest,
    options: VerifiablRequestOptions = {},
  ): Promise<RegisterNonPiiResponse> {
    const parsed = registerNonPiiRequestSchema.parse(request);
    const body = registrationToWire({
      ...parsed,
      verifiablReference: parsed.verifiablReference ?? generateVerifiablReference(),
    });
    return this.post("/v1/registerNonPII", body, options, registrationFromWire, true);
  }

  /**
   * Register non-PII payslip data and have the API build the barcode.
   * Sends the encrypted PII alongside the non-PII data.
   *
   * Throws {@link VerifiablIvReuseError} when the iv has already been
   * registered by this issuer.
   */
  async registerAndBuildBarcode(
    request: RegisterAndBuildBarcodeRequest,
    options: VerifiablRequestOptions = {},
  ): Promise<RegisterAndBuildBarcodeResponse> {
    const body = registerAndBuildBarcodeToWire(registerAndBuildBarcodeRequestSchema.parse(request));
    return this.post(
      "/v1/registerAndBuildBarcode",
      body,
      options,
      registerAndBuildBarcodeFromWire,
      false,
    );
  }

  /**
   * Register a batch of non-PII payslip records in a single request, up to
   * `MAX_BATCH_RECORDS` records. Each record carries an issuer-generated
   * Verifiabl reference (from `generateVerifiablReference`) and the same
   * fields as `registerNonPii`. Results come back in the same order as the
   * input records (`results[i]` is the outcome of `records[i]`); one bad record
   * never fails the batch.
   *
   * A record whose iv is already registered by this issuer, or repeated within
   * this batch, comes back as an error result that `isIvReuseResult` matches.
   */
  async registerNonPiiBatch(
    request: RegisterNonPiiBatchRequest,
    options: VerifiablRequestOptions = {},
  ): Promise<RegisterNonPiiBatchResponse> {
    // Envelope first (reference, schema id, timestamp, encryption metadata): a
    // bad one fails the request, as it does at the API. The payslip body is then
    // checked per record, so one non-conforming payslip becomes that record's
    // error result instead of costing the caller the rest of the pay run. A
    // record rejected here is never sent.
    const { records } = registerNonPiiBatchEnvelopeSchema.parse(request);
    // oxlint-disable-next-line unicorn/no-new-array -- sparse on purpose: a hole marks a record with no result yet.
    const results = new Array<BatchRecordResult | undefined>(records.length);
    const sendable: { index: number; record: BatchRecordRequest }[] = [];
    records.forEach((record, index) => {
      if (!SUPPORTED_PAYSLIP_SCHEMAS.some((schema) => schema === record.schema)) {
        // Safe to echo: the envelope already pinned this to the schema-id format,
        // so it cannot carry anything but a version identifier.
        results[index] = {
          status: "error",
          code: "VALIDATION_FAILED",
          detail: `unsupported schema '${record.schema}'`,
          verifiablReference: record.verifiablReference,
          ...(record.externalId !== undefined ? { externalId: record.externalId } : {}),
        };
        return;
      }
      const parsed = batchRecordRequestSchema.safeParse(record);
      if (parsed.success) {
        sendable.push({
          index,
          record: parsed.data,
        });
      } else {
        results[index] = localBatchValidationError(record, parsed.error);
      }
    });

    if (sendable.length > 0) {
      const body = registerNonPiiBatchToWire({ records: sendable.map((entry) => entry.record) });
      const response = await this.post(
        "/v1/registerNonPIIBatch",
        body,
        options,
        registerNonPiiBatchFromWire,
        true,
      );
      response.results.forEach((result, position) => {
        const entry = sendable[position];
        if (entry) {
          results[entry.index] = result;
        }
      });
    }

    // results[i] must line up with records[i]. A hole can only be a record we
    // sent that the API returned no result for, so fill it from that record's
    // own input rather than hand back a sparse array or a result with no
    // reference to correlate on.
    // Array.from over the length, not results.map: results is a sparse array, and
    // map would skip the holes rather than fill them.
    const sentByIndex = new Map(sendable.map((entry) => [entry.index, entry.record]));
    const filled: BatchRecordResult[] = Array.from({ length: records.length }, (_, index) => {
      const result = results[index];
      if (result !== undefined) {
        return result;
      }
      const record = sentByIndex.get(index);
      return {
        status: "error",
        code: "INTERNAL_ERROR",
        detail: `no result returned for record at index ${index}`,
        verifiablReference: record?.verifiablReference ?? "",
        ...(record?.externalId !== undefined ? { externalId: record.externalId } : {}),
      };
    });
    return { results: filled };
  }

  private async post<T>(
    path: string,
    body: unknown,
    options: VerifiablRequestOptions,
    parseResponse: (value: unknown) => T,
    idempotent: boolean,
  ): Promise<T> {
    const { timeoutMs, signal } = resolveRequestOptions(options, this.timeoutMs);
    const response = await this.transport.post({
      path,
      body,
      timeoutMs,
      signal,
      retry: idempotent ? "transient" : "rateLimitOnly",
    });
    if (!response.ok) {
      throw createApiError(
        response.status,
        parseErrorBody(response.text),
        response.requestId,
        response.retryAfterMs,
      );
    }
    return parseResponse(parseSuccessBody(response.text, response.status));
  }
}

// The issuer's public failure contract: auth failures are VerifiablAuthError;
// network faults, aborts and timeouts reject with the platform's own error.
const issuerErrors: TransportErrors = {
  tokenUnreachable: (cause) =>
    isAbortLike(cause)
      ? cause
      : new VerifiablAuthError("Could not reach the Verifiabl OAuth token endpoint"),
  tokenRejected: (status, retryAfterMs) =>
    new VerifiablAuthError(
      `Verifiabl OAuth token request failed with status ${status}`,
      status,
      retryAfterMs,
    ),
  tokenMalformed: (problem, status, retryAfterMs) =>
    new VerifiablAuthError(
      problem === "json"
        ? "Verifiabl OAuth token response was not valid JSON"
        : "Verifiabl OAuth token response had an unexpected shape",
      status,
      retryAfterMs,
    ),
  timeout: () => new DOMException("The operation timed out", "TimeoutError"),
  aborted: (_reason, thrown) => abortError(thrown),
  network: (cause) => cause,
};

function observerFor(options: VerifiablClientOptions): TransportObserver {
  const { onRequest, onResponse, onError } = options;
  return {
    onRequest: (event) => callHook(onRequest, { method: "POST", ...event }),
    onResponse: (event) => callHook(onResponse, { method: "POST", ...event }),
    onError: (event) => callHook(onError, { method: "POST", ...event }),
  };
}

function validateAuth(auth: VerifiablAuth): VerifiablAuth {
  if (typeof auth !== "object" || auth === null) {
    throw new Error("auth is required: pass { clientId, clientSecret }");
  }

  const clientId = objectProperty(auth, "clientId");
  const clientSecret = objectProperty(auth, "clientSecret");
  const tokenUrl = objectProperty(auth, "tokenUrl");

  if (typeof clientId !== "string" || typeof clientSecret !== "string") {
    throw new Error("auth must include { clientId: string, clientSecret: string }");
  }
  const trimmedClientId = clientId.trim();
  const trimmedClientSecret = clientSecret.trim();
  if (trimmedClientId.length === 0 || trimmedClientSecret.length === 0) {
    throw new Error("auth.clientId and auth.clientSecret are required");
  }
  if (tokenUrl !== undefined && typeof tokenUrl !== "string") {
    throw new Error("auth.tokenUrl must be a string");
  }
  const trimmedTokenUrl = tokenUrl?.trim();
  if (trimmedTokenUrl !== undefined && trimmedTokenUrl.length === 0) {
    throw new Error("auth.tokenUrl must not be empty");
  }

  return trimmedTokenUrl === undefined
    ? { clientId: trimmedClientId, clientSecret: trimmedClientSecret }
    : { clientId: trimmedClientId, clientSecret: trimmedClientSecret, tokenUrl: trimmedTokenUrl };
}

function objectProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function resolveRequestOptions(
  options: unknown,
  defaultTimeoutMs: number,
): { timeoutMs: number; signal: AbortSignalLike | undefined } {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new Error("options must be an object");
  }
  const timeoutMs = objectProperty(options, "timeoutMs") ?? defaultTimeoutMs;
  assertTimeoutMs(timeoutMs);
  const signal = objectProperty(options, "signal");
  if (signal !== undefined && !isAbortSignalLike(signal)) {
    throw new Error("signal must be an AbortSignal");
  }
  return { timeoutMs, signal };
}

function isAbortSignalLike(value: unknown): value is AbortSignalLike {
  if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) {
    return true;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "aborted") === "boolean" &&
    typeof Reflect.get(value, "addEventListener") === "function" &&
    typeof Reflect.get(value, "removeEventListener") === "function"
  );
}

function callHook<T>(hook: ((event: T) => unknown) | undefined, event: T): void {
  try {
    const result = hook?.(event);
    void Promise.resolve(result).catch(() => {
      // Observability hooks must not change API request behaviour.
    });
  } catch {
    // Observability hooks must not change API request behaviour.
  }
}

function parseSuccessBody(text: string, status: number): unknown {
  if (text.trim().length === 0) {
    return undefined;
  }
  const parsed = parseJsonText(text);
  if (parsed === undefined) {
    throw new Error(`Verifiabl API returned invalid JSON with status ${status}`);
  }
  return parsed.value;
}

function parseErrorBody(text: string): VerifiablErrorBody | undefined {
  const parsed = verifiablErrorBodySchema.safeParse(parseJsonText(text)?.value);
  return parsed.success ? parsed.data : undefined;
}
