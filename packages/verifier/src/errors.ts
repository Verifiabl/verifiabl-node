import { isRetryableStatus } from "@verifiabl/internal-transport";

/**
 * Error codes in {@link VerifierRejectedError.code}, {@link VerifierAuthError.code}
 * and {@link VerifierServiceError.code}. The API may add codes, so a `code`
 * property is a `string`, not only these values.
 */
export const VerifierErrorCodes = {
  /**
   * The payload could not be verified: the barcode text is unreadable, fails
   * decryption, or has no registered payslip. The API does not say which.
   * Thrown as {@link VerifierRejectedError}.
   */
  NotVerified: "NOT_VERIFIED",
  /**
   * The request was malformed, so the SDK and API disagree about its format.
   * Thrown as a non-retryable {@link VerifierServiceError} with
   * {@link VerifierServiceError.fieldErrors}.
   */
  ValidationFailed: "VALIDATION_FAILED",
  /**
   * The access token was missing or invalid, even after a refresh. Thrown as
   * {@link VerifierAuthError}.
   */
  Unauthorized: "UNAUTHORIZED",
  /** The credentials cannot verify payslips. Thrown as {@link VerifierAuthError}. */
  Forbidden: "FORBIDDEN",
  /**
   * The request body is larger than the API accepts. The client limits the
   * barcode length first, so this is a non-retryable {@link VerifierServiceError}.
   */
  PayloadTooLarge: "PAYLOAD_TOO_LARGE",
  /**
   * The request content type is not supported. Thrown as a non-retryable
   * {@link VerifierServiceError}.
   */
  UnsupportedMediaType: "UNSUPPORTED_MEDIA_TYPE",
  /**
   * The {@link VerificationRequest.idempotencyKey} was used for a different
   * payslip, or first used more than 1 hour ago. Nothing was verified or
   * charged. Thrown as a non-retryable {@link VerifierServiceError}. To verify
   * again, use a new {@link VerificationRequest}.
   */
  IdempotencyKeyReused: "IDEMPOTENCY_KEY_REUSED",
  /** Too many requests. Retried automatically up to `maxRetries` times. */
  RateLimited: "RATE_LIMITED",
  /**
   * An unexpected server error, or the code given to an error response with no
   * Verifiabl error body. Retried automatically only when its HTTP status is
   * 408, 429 or 5xx, within `maxRetries` and the deadline.
   */
  InternalError: "INTERNAL_ERROR",
  /** A Verifiabl dependency is unavailable. Retried automatically. */
  ServiceUnavailable: "SERVICE_UNAVAILABLE",
} as const;

/** A code listed in {@link VerifierErrorCodes}. */
export type VerifierErrorCode = (typeof VerifierErrorCodes)[keyof typeof VerifierErrorCodes];

/**
 * Diagnostics every {@link VerifierError} can carry. Keep messages and causes
 * free of payloads, payslip data and credentials.
 */
export interface VerifierErrorOptions {
  /** The underlying error, such as a network fault. */
  cause?: unknown;
  /** The API response's `X-Request-Id`. */
  requestId?: string | undefined;
  /** Server-requested delay before another attempt, in milliseconds. */
  retryAfterMs?: number | undefined;
  /** The {@link VerificationRequest.idempotencyKey} of the failed call. */
  idempotencyKey?: string | undefined;
}

// Set once by VerifierError's static block, so the transport can record the
// key on an error it created without the request, as the .NET SDK does.
let recordKey: (error: VerifierError, key: string) => void;

/**
 * Base class for every failure a {@link VerifierClient} or a Verifiabl
 * extraction package reports, so one `instanceof VerifierError` check covers
 * them all.
 *
 * {@link VerifierRejectedError} means the payload could not be verified.
 * {@link PayloadExtractionError} means no payload could be read from a
 * document, so nothing was verified. Every other subclass is an operational
 * failure; check {@link VerifierError.isRetryable} to decide whether to try
 * again later. An invalid argument throws `TypeError` or `RangeError`, and an
 * abort you requested rejects with your signal's reason.
 *
 * The set of subclasses is closed: extraction packages throw
 * {@link PayloadExtractionError} rather than defining their own.
 */
export abstract class VerifierError extends Error {
  /**
   * The API response's `X-Request-Id`, from the last attempt when the call was
   * retried. Quote it to Verifiabl support. Undefined when no API response was
   * handled, such as for token-endpoint and network failures.
   */
  readonly requestId: string | undefined;

  /**
   * Server-requested delay before another attempt, in milliseconds, measured
   * when the response was handled. Undefined when no positive, valid
   * `Retry-After` was supplied. This is not permission to retry: also check
   * {@link VerifierError.isRetryable} and your deadline.
   */
  readonly retryAfterMs: number | undefined;

  #idempotencyKey: string | undefined;

  static {
    recordKey = (error, key) => {
      error.#idempotencyKey ??= key;
    };
  }

  protected constructor(message: string, options: VerifierErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
    this.#idempotencyKey = options.idempotencyKey;
  }

  /**
   * Whether the same call may succeed later, such as after an outage or rate
   * limit. It does not show whether the previous attempt completed. To retry,
   * send the same {@link VerificationRequest} again, so Verifiabl does not
   * charge twice. The client may already have retried up to `maxRetries`
   * times, token requests included.
   */
  abstract get isRetryable(): boolean;

  /**
   * The {@link VerificationRequest.idempotencyKey} of the failed call. The
   * verification can complete even when the call fails. Quote the key when you
   * ask Verifiabl about the verification or its charge. Undefined when the SDK
   * did not start a verification call: for a {@link PayloadExtractionError},
   * and when {@link VerifierClient} rejects empty or over-long text.
   */
  get idempotencyKey(): string | undefined {
    return this.#idempotencyKey;
  }
}

/** Record the request's key on an error the transport created without it. */
export function recordIdempotencyKey(error: VerifierError, key: string): void {
  recordKey(error, key);
}

/** Options for {@link VerifierRejectedError}. */
export interface VerifierRejectedErrorOptions extends VerifierErrorOptions {
  /** HTTP status, or undefined when the client checked the text without sending it. */
  status?: number | undefined;
  /** A finer cause. Only issuer self-test routes send one. */
  reason?: string | undefined;
  /** Extra detail, when the API sends it. */
  detail?: string | undefined;
}

/**
 * The payload could not be verified. The text cannot be read, Verifiabl has no
 * record of it, its issuer has no active key, or it does not decrypt to a
 * valid payslip payload; the API does not say which. A damaged scan or a code
 * from another product or environment gives the same result. Sending the same
 * text again usually gives the same answer, so it is not retryable.
 *
 * {@link VerifierRejectedError.code} is `NOT_VERIFIED`. Quote
 * {@link VerifierError.requestId} to Verifiabl support to find the cause.
 */
export class VerifierRejectedError extends VerifierError {
  override readonly name = "VerifierRejectedError";
  /** `NOT_VERIFIED`. */
  readonly code: string;
  /** HTTP status, or undefined when the client checked the text without sending it. */
  readonly status: number | undefined;
  /**
   * A finer cause, sent only by the issuer self-test routes so issuers can
   * debug their own payslips. Verifier routes send none.
   */
  readonly reason: string | undefined;
  /** Extra detail, when the API sends it. */
  readonly detail: string | undefined;

  /** Create a rejection for an adapter or test fake. */
  constructor(code: string, message: string, options: VerifierRejectedErrorOptions = {}) {
    super(message, options);
    this.code = code;
    this.status = options.status;
    this.reason = options.reason;
    this.detail = options.detail;
  }

  get isRetryable(): boolean {
    return false;
  }
}

/** Options for {@link VerifierAuthError}. */
export interface VerifierAuthErrorOptions extends VerifierErrorOptions {
  /** HTTP status of the failed response, when there was one. */
  status?: number | undefined;
  /** `UNAUTHORIZED` or `FORBIDDEN` when the verification API refused the call. */
  code?: string | undefined;
}

/**
 * Authentication could not be completed: the OAuth token request failed, or
 * the verification API answered 401 or 403. Check
 * {@link VerifierError.isRetryable} first; for non-retryable failures, check
 * credentials, environment and permissions.
 */
export class VerifierAuthError extends VerifierError {
  override readonly name = "VerifierAuthError";
  /** HTTP status of the failed response, when there was one. */
  readonly status: number | undefined;
  /**
   * `UNAUTHORIZED` or `FORBIDDEN` when the verification API refused the call.
   * Undefined for token endpoint failures.
   */
  readonly code: string | undefined;

  /** Create an instance for an adapter or test fake. */
  constructor(message: string, options: VerifierAuthErrorOptions = {}) {
    super(message, options);
    this.status = options.status;
    this.code = options.code;
  }

  /**
   * True when the token endpoint was unreachable or returned 408, 429 or 5xx.
   * Other statuses, including a 2xx whose body is not a usable token, mean the
   * credentials, permissions or token URL need fixing.
   */
  get isRetryable(): boolean {
    return this.status === undefined || isRetryableStatus(this.status);
  }
}

/** A request field that failed validation. */
export interface VerifierFieldError {
  /** The field, such as `barcode`. */
  readonly path: string;
  /** Why it failed. */
  readonly message: string;
}

/** Options for {@link VerifierServiceError}. */
export interface VerifierServiceErrorOptions extends VerifierErrorOptions {
  /** A finer reason for some codes, when the API sends one. */
  reason?: string | undefined;
  /** Extra detail, when the API sends it. */
  detail?: string | undefined;
  /** The request fields that failed validation. */
  fieldErrors?: readonly VerifierFieldError[] | undefined;
}

/**
 * Verifiabl returned an error that is not a failed verification or about the
 * credentials, such as an outage, a rate limit or a malformed request. Check
 * {@link VerifierError.isRetryable}, and quote {@link VerifierError.requestId}
 * to Verifiabl support. Match on {@link VerifierServiceError.code}, not the
 * message.
 */
export class VerifierServiceError extends VerifierError {
  override readonly name = "VerifierServiceError";
  /** HTTP status. */
  readonly status: number;
  /**
   * Stable error code, such as `SERVICE_UNAVAILABLE`. `INTERNAL_ERROR` when
   * the response had no Verifiabl error body.
   */
  readonly code: string;
  /** A finer reason for some codes, when the API sends one. */
  readonly reason: string | undefined;
  /** Extra detail, when the API sends it. */
  readonly detail: string | undefined;
  /** The request fields that failed validation. Empty for other errors. */
  readonly fieldErrors: readonly VerifierFieldError[];

  /** Create a service failure for an adapter or test fake. */
  constructor(
    status: number,
    code: string,
    message: string,
    options: VerifierServiceErrorOptions = {},
  ) {
    super(message, options);
    this.status = status;
    this.code = code;
    this.reason = options.reason;
    this.detail = options.detail;
    this.fieldErrors = Object.freeze(
      (options.fieldErrors ?? []).map(({ path, message }) => Object.freeze({ path, message })),
    );
  }

  /** True for 408, 429 and 5xx responses. */
  get isRetryable(): boolean {
    return isRetryableStatus(this.status);
  }
}

/**
 * A verification exceeded the client's `timeoutMs`, including token fetches
 * and retries.
 */
export class VerifierTimeoutError extends VerifierError {
  override readonly name = "VerifierTimeoutError";
  /** The deadline that was exceeded, in milliseconds. */
  readonly timeoutMs: number;

  /** Create an instance for an adapter or test fake. */
  constructor(message: string, timeoutMs: number, options: VerifierErrorOptions = {}) {
    super(message, options);
    this.timeoutMs = timeoutMs;
  }

  get isRetryable(): boolean {
    return true;
  }
}

/** Options for {@link VerifierTransportError}. */
export interface VerifierTransportErrorOptions extends VerifierErrorOptions {
  /** HTTP status when a response arrived but could not be parsed. */
  status?: number | undefined;
  /** Whether the call may succeed later. Defaults to true. */
  isRetryable?: boolean | undefined;
}

/**
 * The request failed before a response arrived, or a 2xx response was not the
 * shape the SDK expects. A network fault keeps its error in `cause`, and a
 * response of the wrong shape keeps a description of the unexpected field. An
 * empty or invalid JSON response has no `cause`, because a JSON parser's error
 * can quote the decrypted response.
 */
export class VerifierTransportError extends VerifierError {
  override readonly name = "VerifierTransportError";
  /** HTTP status when a response arrived but could not be parsed; otherwise undefined. */
  readonly status: number | undefined;
  readonly #isRetryable: boolean;

  /** Create an instance for an adapter or test fake. */
  constructor(message: string, options: VerifierTransportErrorOptions = {}) {
    super(message, options);
    this.status = options.status;
    this.#isRetryable = options.isRetryable ?? true;
  }

  /**
   * True for network faults. False when a 2xx response was malformed: the API
   * answered, so a retry would likely get the same response. Quote
   * {@link VerifierError.requestId} to Verifiabl support.
   */
  get isRetryable(): boolean {
    return this.#isRetryable;
  }
}

/**
 * Why a {@link PayloadExtractionError} was thrown. Later versions may add
 * values; treat unknown values like `unreadable`.
 *
 * - `not_found`: the input holds no readable Verifiabl payload.
 * - `ambiguous`: the input holds two different Verifiabl payloads in the same
 *   kind of copy, such as two QR codes. Verify each payslip separately.
 * - `limit_exceeded`: the input is larger or more complex than a payslip
 *   needs, so it was not read in full.
 * - `unreadable`: the input could not be parsed at all, such as a damaged or
 *   encrypted PDF.
 * - `timed_out`: extraction did not finish within its time budget.
 */
export const payloadExtractionFailures = [
  "not_found",
  "ambiguous",
  "limit_exceeded",
  "unreadable",
  "timed_out",
] as const;

/** A value in {@link payloadExtractionFailures}. */
export type PayloadExtractionFailure = (typeof payloadExtractionFailures)[number];

/** Options for {@link PayloadExtractionError}. */
export interface PayloadExtractionErrorOptions {
  /** The underlying error. Keep it free of payloads, images and personal data. */
  cause?: unknown;
}

/**
 * Thrown by an optional extraction package when no single Verifiabl payload
 * could be read from a document or image. Nothing was sent to Verifiabl.
 *
 * No payload was verified, and this is not a failed verification. The input
 * may not carry a Verifiabl payload, or the copy may be too poor to read;
 * {@link PayloadExtractionError.failure} says which. Messages never contain
 * payload text.
 */
export class PayloadExtractionError extends VerifierError {
  override readonly name = "PayloadExtractionError";
  /** Why extraction failed. */
  readonly failure: PayloadExtractionFailure;

  /** Create an instance for an extraction package, adapter or test fake. */
  constructor(
    failure: PayloadExtractionFailure,
    message: string,
    options: PayloadExtractionErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.failure = failure;
  }

  /**
   * True only for `timed_out`, which may succeed with less load. Other
   * failures repeat for the same input.
   */
  get isRetryable(): boolean {
    return this.failure === "timed_out";
  }
}
