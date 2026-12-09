import {
  type ApiResponse,
  ApiTransport,
  parseJsonText,
  type TransportErrors,
} from "@verifiabl/internal-transport";
import {
  VerifierAuthError,
  type VerifierError,
  VerifierErrorCodes,
  VerifierRejectedError,
  VerifierServiceError,
  VerifierTimeoutError,
  VerifierTransportError,
} from "./errors.js";
import { type ErrorBody, errorBodyFromWire, UnexpectedShapeError } from "./wire.js";

// The token, retry and deadline behaviour is shared with @verifiabl/issuer in
// internal/transport. This file maps its outcomes to the verifier's errors.

const VERIFIER_SCOPE = "verifiabl:verifier";

export interface VerifierTransportSettings {
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  baseUrl: string;
  maxRetries: number;
  fetch: typeof globalThis.fetch;
  userAgent: string;
}

// Token failures carry no requestId: the token endpoint is the identity
// provider, not a Verifiabl API service, so support cannot look its IDs up.
const verifierErrors: TransportErrors = {
  tokenUnreachable: (cause) =>
    new VerifierAuthError("Could not reach the Verifiabl OAuth token endpoint.", { cause }),
  tokenRejected: (status, retryAfterMs) =>
    new VerifierAuthError(`Verifiabl OAuth token request failed with status ${status}.`, {
      status,
      retryAfterMs,
    }),
  tokenMalformed: (problem, status, retryAfterMs) =>
    new VerifierAuthError(
      problem === "json"
        ? "Verifiabl OAuth token response was not valid JSON."
        : "Verifiabl OAuth token response had an unexpected shape.",
      { status, retryAfterMs },
    ),
  timeout: (timeoutMs) =>
    new VerifierTimeoutError(
      `The Verifiabl verification did not complete within ${timeoutMs} ms.`,
      timeoutMs,
    ),
  aborted: (reason) => reason,
  network: (cause, path) =>
    new VerifierTransportError(
      `The Verifiabl API call to ${path} failed with a transport error: ${errorMessage(cause)}`,
      { cause },
    ),
};

interface ClientState {
  transport: ApiTransport;
  timeoutMs: number;
}

// Kept here, not in client.ts, so the published declarations never name the
// bundled transport's types.
const states = new WeakMap<object, ClientState>();

export function attachTransport(
  client: object,
  settings: VerifierTransportSettings,
  timeoutMs: number,
): void {
  const transport = new ApiTransport({
    ...settings,
    scope: VERIFIER_SCOPE,
    errors: verifierErrors,
  });
  states.set(client, { transport, timeoutMs });
}

export function stateOf(client: object): ClientState {
  const state = states.get(client);
  if (state === undefined) {
    throw new TypeError("Not a VerifierClient");
  }
  return state;
}

/** The client's transport. Internal: tests replace its retry delay. */
export function transportOf(client: object): ApiTransport {
  return stateOf(client).transport;
}

/** Parse a 2xx response with `parse`, or throw the {@link VerifierError} for any other. */
export function handleResponse<T>(
  response: ApiResponse,
  parse: (value: unknown, requestId: string | undefined) => T,
): T {
  const { status, requestId } = response;

  if (!response.ok) {
    throw errorFromResponse(
      status,
      errorBodyFromWire(parseJsonText(response.text)?.value),
      requestId,
      response.retryAfterMs,
    );
  }

  const value = parseSuccessBody(response.text, status, requestId);
  try {
    return parse(value, requestId);
  } catch (error) {
    if (error instanceof UnexpectedShapeError) {
      throw new VerifierTransportError(error.message, {
        cause: error,
        isRetryable: false,
        status,
        requestId,
      });
    }
    throw error;
  }
}

function errorFromResponse(
  status: number,
  body: ErrorBody | undefined,
  requestId: string | undefined,
  retryAfterMs: number | undefined,
): VerifierError {
  // By status, not code: a gateway can refuse credentials without a Verifiabl body.
  if (status === 401 || status === 403) {
    const fallbackCode =
      status === 401 ? VerifierErrorCodes.Unauthorized : VerifierErrorCodes.Forbidden;
    return new VerifierAuthError(`Verifiabl refused the credentials with status ${status}.`, {
      status,
      code: body?.code ?? fallbackCode,
      requestId,
      retryAfterMs,
    });
  }

  if (body?.code === VerifierErrorCodes.NotVerified) {
    return new VerifierRejectedError(body.code, body.error, {
      status,
      requestId,
      reason: body.reason,
      detail: body.detail,
    });
  }

  return new VerifierServiceError(
    status,
    body?.code ?? VerifierErrorCodes.InternalError,
    body?.error ?? `Verifiabl verification request failed with status ${status}.`,
    {
      requestId,
      retryAfterMs,
      reason: body?.reason,
      detail: body?.detail,
      fieldErrors: body?.fieldErrors,
    },
  );
}

function parseSuccessBody(text: string, status: number, requestId: string | undefined): unknown {
  if (text.trim().length === 0) {
    throw new VerifierTransportError(
      `Verifiabl API returned an empty response body with status ${status}.`,
      { isRetryable: false, status, requestId },
    );
  }
  const parsed = parseJsonText(text);
  if (parsed === undefined) {
    throw new VerifierTransportError(`Verifiabl API returned invalid JSON with status ${status}.`, {
      isRetryable: false,
      status,
      requestId,
    });
  }
  return parsed.value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
