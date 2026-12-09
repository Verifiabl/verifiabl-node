import {
  PayloadExtractionError,
  payloadExtractionFailures,
  recordIdempotencyKey,
  VerifierAuthError,
  VerifierError,
  VerifierErrorCodes,
  VerifierRejectedError,
  VerifierServiceError,
  VerifierTimeoutError,
  VerifierTransportError,
} from "../errors.js";

const KEY = "5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80";

describe("errors for adapters and fakes", () => {
  it("keep the diagnostics they are given", () => {
    const cause = new Error("upstream");
    const error = new VerifierServiceError(
      503,
      VerifierErrorCodes.ServiceUnavailable,
      "Unavailable",
      {
        requestId: "request-1",
        retryAfterMs: 30_000,
        idempotencyKey: KEY,
        reason: "maintenance",
        detail: "Back soon",
        fieldErrors: [{ path: "barcode", message: "Invalid" }],
        cause,
      },
    );

    expect(error).toBeInstanceOf(VerifierError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("VerifierServiceError");
    expect(error.message).toBe("Unavailable");
    expect(error.status).toBe(503);
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.requestId).toBe("request-1");
    expect(error.retryAfterMs).toBe(30_000);
    expect(error.idempotencyKey).toBe(KEY);
    expect(error.reason).toBe("maintenance");
    expect(error.detail).toBe("Back soon");
    expect(error.fieldErrors).toEqual([{ path: "barcode", message: "Invalid" }]);
    expect(Object.isFrozen(error.fieldErrors)).toBe(true);
    expect(error.cause).toBe(cause);
    expect(error.isRetryable).toBe(true);
  });

  it("leave optional diagnostics undefined", () => {
    const error = new VerifierRejectedError(VerifierErrorCodes.NotVerified, "Not verified");

    expect(error.requestId).toBeUndefined();
    expect(error.retryAfterMs).toBeUndefined();
    expect(error.idempotencyKey).toBeUndefined();
    expect(error.status).toBeUndefined();
    expect("cause" in error).toBe(false);
  });

  it.each([
    [new VerifierRejectedError("NOT_VERIFIED", "m"), false],
    [new VerifierAuthError("m"), true],
    [new VerifierAuthError("m", { status: 401 }), false],
    [new VerifierAuthError("m", { status: 429 }), true],
    [new VerifierServiceError(400, "VALIDATION_FAILED", "m"), false],
    [new VerifierServiceError(408, "INTERNAL_ERROR", "m"), true],
    [new VerifierServiceError(599, "INTERNAL_ERROR", "m"), true],
    [new VerifierServiceError(600, "INTERNAL_ERROR", "m"), false],
    [new VerifierTimeoutError("m", 30_000), true],
    [new VerifierTransportError("m"), true],
    [new VerifierTransportError("m", { isRetryable: false, status: 200 }), false],
  ])("%s is retryable: %s", (error, retryable) => {
    expect(error.isRetryable).toBe(retryable);
  });

  it("record the idempotency key only when none is set", () => {
    const unset = new VerifierTimeoutError("m", 1);
    const set = new VerifierTimeoutError("m", 1, { idempotencyKey: KEY });

    recordIdempotencyKey(unset, "01890a5d-ac96-774b-bcce-b302099a8057");
    recordIdempotencyKey(set, "01890a5d-ac96-774b-bcce-b302099a8057");

    expect(unset.idempotencyKey).toBe("01890a5d-ac96-774b-bcce-b302099a8057");
    expect(set.idempotencyKey).toBe(KEY);
  });
});

describe("PayloadExtractionError", () => {
  it.each(payloadExtractionFailures)("for %s has no idempotency key", (failure) => {
    const error = new PayloadExtractionError(failure, "No payload was read.");

    expect(error).toBeInstanceOf(VerifierError);
    expect(error.name).toBe("PayloadExtractionError");
    expect(error.failure).toBe(failure);
    expect(error.idempotencyKey).toBeUndefined();
    expect(error.requestId).toBeUndefined();
    expect(error.isRetryable).toBe(failure === "timed_out");
  });

  it("keeps its cause", () => {
    const cause = new Error("module trapped");

    expect(new PayloadExtractionError("unreadable", "Unreadable.", { cause }).cause).toBe(cause);
  });
});
