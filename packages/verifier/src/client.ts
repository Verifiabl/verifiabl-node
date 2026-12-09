import {
  apiOrigin,
  assertMaxRetries,
  assertTimeoutMs,
  tokenEndpoint,
} from "@verifiabl/internal-transport";
import {
  recordIdempotencyKey,
  VerifierError,
  VerifierErrorCodes,
  VerifierRejectedError,
} from "./errors.js";
import type { VerificationRequest } from "./request.js";
import type { VerificationResult } from "./result.js";
import { attachTransport, handleResponse, stateOf } from "./transport.js";
import { resultFromWire } from "./wire.js";

/** The Verifiabl environment a {@link VerifierClient} calls. `sandbox` holds test payslips that sandbox issuers registered. */
export type VerifierEnvironment = "production" | "sandbox";

/**
 * OAuth client credentials issued by Verifiabl during verifier onboarding. The
 * client fetches, caches and refreshes access tokens itself.
 */
export interface VerifierAuth {
  /** OAuth client ID. */
  clientId: string;
  /** OAuth client secret. Keep it out of logs and source control. */
  clientSecret: string;
  /**
   * Token endpoint override for local development. Must be a Verifiabl auth
   * host over https, or localhost. Leave unset to use the environment's
   * endpoint.
   */
  tokenUrl?: string | undefined;
}

/** Options for constructing a {@link VerifierClient}. */
export interface VerifierClientOptions {
  /** How to authenticate. Required. */
  auth: VerifierAuth;
  /** API environment. Defaults to `production`. */
  environment?: VerifierEnvironment | undefined;
  /**
   * Verification API origin override for local development. Most integrations
   * leave this unset and use `environment`. Must use https, except localhost
   * may use http.
   */
  verifierBaseUrl?: string | undefined;
  /** Deadline for each verification, including token fetches and retries, in whole milliseconds. Defaults to 30000. */
  timeoutMs?: number | undefined;
  /**
   * Maximum automatic retries after the first attempt. Defaults to 2; set 0 to
   * disable. Rate limits, timeouts, 5xx responses and network faults are
   * retried with exponential backoff, honouring `Retry-After`, on the token
   * endpoint as well as the API; both count against this limit. A retry whose
   * wait would outlast `timeoutMs` is skipped, and the last failure is thrown
   * with its {@link VerifierError.retryAfterMs}.
   */
  maxRetries?: number | undefined;
  /**
   * The fetch implementation to send requests with, such as one with a custom
   * dispatcher. Defaults to the global `fetch`. The SDK applies its own
   * deadline and retries, so do not add them here.
   */
  fetch?: typeof globalThis.fetch | undefined;
}

/** Options for one {@link Verifier.verify} call. */
export interface VerifyOptions {
  /**
   * Aborts the call. The verification can still have completed: retry with the
   * same request. An abort rejects with the signal's reason, not a
   * {@link VerifierError}.
   */
  signal?: AbortSignal | undefined;
}

/**
 * Verifies an already-extracted payload with the Verifiabl API. Depend on this
 * interface to substitute a fake or decorate the client.
 *
 * It has one method, so fakes and decorators stay small. Later versions add
 * per-verification details to {@link VerificationRequest}, not new methods
 * here. To retry a verification, send the same request again, so every
 * attempt carries its idempotency key.
 */
export interface Verifier {
  /**
   * Return the payslip data the issuer registered for an extracted payload.
   * The result is the verified data, not an assessment of the document's
   * visible contents. Your integration decides how to interpret, compare or
   * map it.
   *
   * Rejects with {@link VerifierRejectedError} when the barcode could not be
   * verified, including empty or over-long text; {@link VerifierAuthError}
   * when authentication could not be completed; {@link VerifierServiceError}
   * when Verifiabl returned an error, such as an outage or rate limit; and
   * another {@link VerifierError} for timeouts and transport faults. Check
   * {@link VerifierError.isRetryable}.
   */
  verify(request: VerificationRequest, options?: VerifyOptions): Promise<VerificationResult>;
}

const VERIFY_PATH = "/v1/verifications/payload";
const ENDPOINTS: Record<VerifierEnvironment, { verifierBaseUrl: string; tokenUrl: string }> = {
  production: {
    verifierBaseUrl: "https://verify.verifiabl.io",
    tokenUrl: "https://auth.verifiabl.io/oauth/token",
  },
  sandbox: {
    verifierBaseUrl: "https://verify.sandbox.verifiabl.io",
    tokenUrl: "https://auth.sandbox.verifiabl.io/oauth/token",
  },
};
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;

// Replaced with the package version in both published bundles at build time.
declare const __VERIFIABL_VERIFIER_VERSION__: string;

/**
 * Client for the Verifiabl verification API.
 *
 * Create one client and reuse it, so calls share its OAuth token. The SDK
 * sends extracted payload text unchanged, holds no decryption keys and does
 * not log the payload or result. It does not inspect document contents.
 */
export class VerifierClient implements Verifier {
  /**
   * The longest barcode text the API accepts, in UTF-16 code units. Longer
   * text rejects with {@link VerifierRejectedError} without a request.
   */
  static readonly maxBarcodeLength = 13_000;

  /**
   * Create a client.
   *
   * @throws TypeError or RangeError when an option is invalid.
   */
  constructor(options: VerifierClientOptions) {
    const { timeoutMs, ...settings } = resolveSettings(options);
    attachTransport(this, settings, timeoutMs);
  }

  async verify(
    request: VerificationRequest,
    options: VerifyOptions = {},
  ): Promise<VerificationResult> {
    const { barcode, idempotencyKey } = validRequest(request);
    const signal = validSignal(options);

    // The API parses the barcode, so the SDK accepts every format it does.
    // Extracted text is untrusted input, so a bad length is not verified, in
    // the returned promise like the API's own answer, not a TypeError.
    if (barcode.length === 0 || barcode.length > VerifierClient.maxBarcodeLength) {
      throw new VerifierRejectedError(
        VerifierErrorCodes.NotVerified,
        `The barcode must be between 1 and ${VerifierClient.maxBarcodeLength} characters.`,
      );
    }

    try {
      const { transport, timeoutMs } = stateOf(this);
      const response = await transport.post({
        path: VERIFY_PATH,
        body: { barcode },
        timeoutMs,
        signal,
        // Every attempt sends the same Idempotency-Key, so the API charges a
        // retried verification once.
        retry: "transient",
        headers: { "idempotency-key": idempotencyKey },
      });
      return handleResponse(response, (value, requestId) =>
        resultFromWire(value, requestId, idempotencyKey),
      );
    } catch (error) {
      if (error instanceof VerifierError) {
        recordIdempotencyKey(error, idempotencyKey);
      }
      throw error;
    }
  }
}

function resolveSettings(options: VerifierClientOptions) {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options are required");
  }
  const environment = options.environment ?? "production";
  if (environment !== "production" && environment !== "sandbox") {
    throw new TypeError('environment must be "production" or "sandbox"');
  }
  const endpoints = ENDPOINTS[environment];
  const auth = validAuth(options.auth);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  assertTimeoutMs(timeoutMs);
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  assertMaxRetries(maxRetries);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new TypeError("fetch must be a function");
  }
  return {
    clientId: auth.clientId,
    clientSecret: auth.clientSecret,
    tokenUrl: auth.tokenUrl === undefined ? endpoints.tokenUrl : tokenEndpoint(auth.tokenUrl),
    baseUrl:
      options.verifierBaseUrl === undefined
        ? endpoints.verifierBaseUrl
        : apiOrigin(options.verifierBaseUrl, "verifierBaseUrl"),
    timeoutMs,
    maxRetries,
    fetch: fetchImpl,
    userAgent: `verifiabl-verifier-node/${__VERIFIABL_VERIFIER_VERSION__} (node ${process.versions.node})`,
  };
}

function validAuth(auth: unknown): { clientId: string; clientSecret: string; tokenUrl?: string } {
  if (typeof auth !== "object" || auth === null) {
    throw new TypeError("auth is required: pass { clientId, clientSecret }");
  }
  const { clientId, clientSecret, tokenUrl } = auth as Record<string, unknown>;
  if (typeof clientId !== "string" || typeof clientSecret !== "string") {
    throw new TypeError("auth must include { clientId: string, clientSecret: string }");
  }
  if (clientId.trim() === "" || clientSecret.trim() === "") {
    throw new TypeError("auth.clientId and auth.clientSecret are required");
  }
  if (tokenUrl !== undefined && typeof tokenUrl !== "string") {
    throw new TypeError("auth.tokenUrl must be a string");
  }
  return {
    clientId: clientId.trim(),
    clientSecret: clientSecret.trim(),
    ...(tokenUrl === undefined ? {} : { tokenUrl }),
  };
}

function validRequest(request: unknown): VerificationRequest {
  // A shape check, not instanceof, so a request from another copy of the
  // package (ESM and CommonJS) still works.
  if (
    typeof request !== "object" ||
    request === null ||
    typeof Reflect.get(request, "barcode") !== "string" ||
    typeof Reflect.get(request, "idempotencyKey") !== "string"
  ) {
    throw new TypeError("request must be a VerificationRequest");
  }
  return request as VerificationRequest;
}

function validSignal(options: VerifyOptions): AbortSignal | undefined {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options must be an object");
  }
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) {
    throw new TypeError("signal must be an AbortSignal");
  }
  return options.signal;
}
