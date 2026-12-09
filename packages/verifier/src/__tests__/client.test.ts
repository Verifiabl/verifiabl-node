import { inspect } from "node:util";
import packageJson from "../../package.json" with { type: "json" };
import { VerifierClient } from "../client.js";
import {
  VerifierAuthError,
  type VerifierError,
  VerifierErrorCodes,
  VerifierRejectedError,
  VerifierServiceError,
  VerifierTimeoutError,
  VerifierTransportError,
} from "../errors.js";
import { VerificationRequest } from "../request.js";
import { transportOf } from "../transport.js";
import {
  BARCODE,
  createClient,
  EMPLOYEE_NAME,
  hang,
  isTokenRequest,
  json,
  REFERENCE,
  respond,
  token,
  VERIFIED_BODY,
} from "./fakeFetch.js";

const verified = () => json(200, VERIFIED_BODY);
const SUPPLIED_KEY = "5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80";

async function rejection<T extends VerifierError>(
  promise: Promise<unknown>,
  type: abstract new (...args: never[]) => T,
): Promise<T> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(type);
  return error as T;
}

describe("sending", () => {
  it("sends the barcode unchanged with a verifier token", async () => {
    const { client, fake } = createClient(respond(verified));

    await client.verify(new VerificationRequest(BARCODE));

    const [tokenRequest] = fake.tokenRequests;
    expect(fake.tokenRequests).toHaveLength(1);
    expect(tokenRequest?.url).toBe("https://auth.sandbox.verifiabl.io/oauth/token");
    expect(JSON.parse(tokenRequest?.body ?? "")).toMatchObject({
      grant_type: "client_credentials",
      client_id: "verifier-client",
      audience: "https://verify.sandbox.verifiabl.io",
      scope: "verifiabl:verifier",
    });

    const [apiRequest] = fake.apiRequests;
    expect(fake.apiRequests).toHaveLength(1);
    expect(apiRequest?.url).toBe("https://verify.sandbox.verifiabl.io/v1/verifications/payload");
    expect(apiRequest?.headers.get("authorization")).toBe("Bearer token-1");
    expect(apiRequest?.headers.get("user-agent")).toBe(
      `verifiabl-verifier-node/${packageJson.version} (node ${process.versions.node})`,
    );
    expect(JSON.parse(apiRequest?.body ?? "")).toEqual({ barcode: BARCODE });
  });

  it("uses production endpoints by default", async () => {
    const { client, fake } = createClient(respond(verified), { environment: undefined });

    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.tokenRequests[0]?.url).toBe("https://auth.verifiabl.io/oauth/token");
    expect(fake.apiRequests[0]?.url).toBe("https://verify.verifiabl.io/v1/verifications/payload");
  });

  it.each([
    `1|${REFERENCE}|YWJj`,
    `2|${REFERENCE}|JVSWY3DP`,
    `https://v.verifiabl.io/v/1%7C${REFERENCE}%7CYWJj`,
    "  text the API must validate  ",
  ])("forwards %j unchanged", async (payload) => {
    const { client, fake } = createClient(respond(verified));

    await client.verify(new VerificationRequest(payload));

    expect(JSON.parse(fake.apiRequests[0]?.body ?? "").barcode).toBe(payload);
  });

  it("allows localhost overrides for development", async () => {
    const { client, fake } = createClient(respond(verified), {
      auth: {
        clientId: "id",
        clientSecret: "secret",
        tokenUrl: "http://localhost:4010/oauth/token",
      },
      verifierBaseUrl: "http://localhost:4020/",
    });

    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.tokenRequests[0]?.url).toBe("http://localhost:4010/oauth/token");
    expect(fake.apiRequests[0]?.url).toBe("http://localhost:4020/v1/verifications/payload");
  });
});

describe("results", () => {
  it("returns the verified payslip", async () => {
    const { client } = createClient(respond(verified));

    const result = await client.verify(new VerificationRequest(BARCODE));

    expect(result.verifiablReference).toBe(REFERENCE);
    expect(result.schema).toBe("au.payslip.v2");
    expect(result.decryptedAt.toISOString()).toBe("2026-06-09T09:10:11.123Z");
    expect(result.employee.employee_name).toBe(EMPLOYEE_NAME);
    expect(result.payslip).toMatchObject({ payslip_non_pii: { gross: "3000.00" } });
  });

  it("keeps future schemas and fields", async () => {
    const body = structuredClone(VERIFIED_BODY);
    body.payslip.schema = "future.payslip.v3";
    Object.assign(body.payslip, { future_field: { kept: true } });
    const { client } = createClient(respond(() => json(200, body)));

    const result = await client.verify(new VerificationRequest(BARCODE));

    expect(result.schema).toBe("future.payslip.v3");
    expect(result.payslip.future_field).toEqual({ kept: true });
    expect(result.employee.account_name).toBe("T Nguyen");
  });

  it("reads a decryption time without a zone as UTC", async () => {
    const body = { ...VERIFIED_BODY, decrypted_at: "2026-06-09T09:10:11" };
    const { client } = createClient(respond(() => json(200, body)));

    const result = await client.verify(new VerificationRequest(BARCODE));

    expect(result.decryptedAt.toISOString()).toBe("2026-06-09T09:10:11.000Z");
  });

  it("carries the request ID and idempotency key", async () => {
    const { client } = createClient(
      respond(() => json(200, VERIFIED_BODY, { "x-request-id": "request-success-1" })),
    );
    const request = new VerificationRequest(BARCODE);

    const result = await client.verify(request);

    expect(result.requestId).toBe("request-success-1");
    expect(result.idempotencyKey).toBe(request.idempotencyKey);
  });

  it("omits employee and payslip data when logged", async () => {
    const { client } = createClient(respond(verified));

    const result = await client.verify(new VerificationRequest(BARCODE));

    for (const text of [String(result), inspect(result)]) {
      expect(text).toContain(REFERENCE);
      expect(text).toContain("au.payslip.v2");
      expect(text).not.toContain(EMPLOYEE_NAME);
      expect(text).not.toContain("3000.00");
    }
  });
});

describe("API errors", () => {
  it("treats NOT_VERIFIED as a rejection that is not retried", async () => {
    const { client, fake } = createClient(
      respond(() =>
        json(422, { error: "Not verified", code: "NOT_VERIFIED" }, { "x-request-id": "request-1" }),
      ),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierRejectedError,
    );

    expect(error.code).toBe(VerifierErrorCodes.NotVerified);
    expect(error.status).toBe(422);
    expect(error.requestId).toBe("request-1");
    expect(error.isRetryable).toBe(false);
    expect(error.name).toBe("VerifierRejectedError");
    expect(fake.apiRequests).toHaveLength(1);
  });

  it("keeps a rejection's reason and detail", async () => {
    const { client } = createClient(
      respond(() =>
        json(422, {
          error: "Not verified",
          code: "NOT_VERIFIED",
          reason: "reference_not_found",
          detail: "No record",
        }),
      ),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierRejectedError,
    );

    expect(error.reason).toBe("reference_not_found");
    expect(error.detail).toBe("No record");
  });

  it.each([
    {
      error: "Validation failed",
      code: "VALIDATION_FAILED",
      field_errors: [{ path: "barcode", message: "Expected string" }],
    },
    {
      error: "Validation failed",
      code: "VALIDATION_FAILED",
      field_errors: [{ path: "", message: 'Unrecognized key: "extra"' }],
    },
    {
      error: "Validation failed",
      code: "VALIDATION_FAILED",
      reason: "invalid_barcode",
      field_errors: [{ path: "barcode", message: "Invalid" }, { path: 1 }],
    },
  ])("treats validation errors as service errors with their fields", async (body) => {
    const { client, fake } = createClient(respond(() => json(400, body)));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierServiceError,
    );

    expect(error.code).toBe(VerifierErrorCodes.ValidationFailed);
    expect(error.status).toBe(400);
    expect(error.isRetryable).toBe(false);
    expect(error.fieldErrors).toHaveLength(1);
    expect(fake.apiRequests).toHaveLength(1);
  });

  it.each([
    [413, "PAYLOAD_TOO_LARGE"],
    [415, "UNSUPPORTED_MEDIA_TYPE"],
    [409, "IDEMPOTENCY_KEY_REUSED"],
  ])("does not retry %i %s", async (status, code) => {
    const { client, fake } = createClient(respond(() => json(status, { error: "Refused", code })));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierServiceError,
    );

    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    expect(error.isRetryable).toBe(false);
    expect(fake.apiRequests).toHaveLength(1);
  });

  it("reads only the X-Request-Id header", async () => {
    const { client } = createClient(
      respond(() =>
        json(
          403,
          { error: "Forbidden", code: "FORBIDDEN" },
          { "request-id": "request-other", "x-verifiabl-request-id": "request-other" },
        ),
      ),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.requestId).toBeUndefined();
  });

  it("treats 403 as a non-retryable auth error", async () => {
    const { client, fake } = createClient(
      respond(() => json(403, "<html>Forbidden</html>", { "retry-after": "60" })),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.status).toBe(403);
    expect(error.code).toBe(VerifierErrorCodes.Forbidden);
    expect(error.isRetryable).toBe(false);
    expect(error.retryAfterMs).toBe(60_000);
    expect(fake.apiRequests).toHaveLength(1);
  });

  it("treats 401 after a refresh as an auth error", async () => {
    const { client, fake } = createClient(respond(() => json(401, {})));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.code).toBe(VerifierErrorCodes.Unauthorized);
    expect(error.isRetryable).toBe(false);
    expect(fake.apiRequests).toHaveLength(2);
    expect(fake.tokenRequests).toHaveLength(2);
  });

  it("does not treat errors without a Verifiabl body as rejections", async () => {
    const { client } = createClient(respond(() => json(422, "Unprocessable")));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierServiceError,
    );

    expect(error.code).toBe(VerifierErrorCodes.InternalError);
    expect(error.status).toBe(422);
  });

  it("keeps decrypted details out of an invalid JSON error", async () => {
    // V8 quotes the input around an unexpected token.
    const body = `{"verified":true,"employee":{"employee_name":${EMPLOYEE_NAME}}}`;
    const { client } = createClient(respond(() => json(200, body)));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierTransportError,
    );

    expect(inspect(error)).not.toContain("Nguyen");
    expect(error.cause).toBeUndefined();
  });

  it.each([
    "",
    "not-json",
    '{"verified":false}',
    JSON.stringify({ ...VERIFIED_BODY, verifiabl_reference: "" }),
  ])("reports the malformed success body %j as a non-retryable transport error", async (body) => {
    const { client, fake } = createClient(
      respond(() => json(200, body, { "x-request-id": "malformed-1" })),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierTransportError,
    );

    expect(error.status).toBe(200);
    expect(error.requestId).toBe("malformed-1");
    expect(error.isRetryable).toBe(false);
    expect(error.retryAfterMs).toBeUndefined();
    expect(fake.apiRequests).toHaveLength(1);
    expect(String(error)).not.toContain(BARCODE);
  });
});

describe("retries", () => {
  it.each([408, 429, 500, 502, 503, 504])("retries %i", async (status) => {
    const { client, fake } = createClient(respond(() => json(status, {}), verified));

    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.apiRequests).toHaveLength(2);
  });

  it("reports the last response when retries run out", async () => {
    let call = 0;
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        return token();
      }
      call += 1;
      return json(
        503,
        { error: "Busy", code: "SERVICE_UNAVAILABLE" },
        { "x-request-id": `request-${call}` },
      );
    });

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierServiceError,
    );

    expect(error.requestId).toBe("request-3");
    expect(error.isRetryable).toBe(true);
    expect(fake.apiRequests).toHaveLength(3);
  });

  it("retries network faults", async () => {
    let call = 0;
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        return token();
      }
      call += 1;
      if (call === 1) {
        throw new TypeError("fetch failed");
      }
      return verified();
    });

    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.apiRequests).toHaveLength(2);
  });

  it("retries a connection that fails while the body arrives", async () => {
    let call = 0;
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        return token();
      }
      call += 1;
      if (call === 1) {
        const body = new ReadableStream({
          start(controller) {
            controller.error(new TypeError("terminated"));
          },
        });
        return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
      }
      return verified();
    });
    const request = new VerificationRequest(BARCODE);

    const result = await client.verify(request);

    expect(result.verifiablReference).toBe(REFERENCE);
    expect(fake.apiRequests.map((apiRequest) => apiRequest.headers.get("idempotency-key"))).toEqual(
      [request.idempotencyKey, request.idempotencyKey],
    );
  });

  it("reports exhausted network retries as retryable transport errors", async () => {
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        return token();
      }
      throw new TypeError("fetch failed");
    });

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierTransportError,
    );

    expect(error.isRetryable).toBe(true);
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(fake.apiRequests).toHaveLength(3);
  });

  it.each([0, 2])(
    "keeps the final response's Retry-After with maxRetries %i",
    async (maxRetries) => {
      let call = 0;
      const { client, fake, delays } = createClient(
        (request) => {
          if (isTokenRequest(request)) {
            return token();
          }
          call += 1;
          return json(
            429,
            { error: "Busy", code: "RATE_LIMITED" },
            { "retry-after": String(call), "x-request-id": `request-${call}` },
          );
        },
        { maxRetries },
      );

      const error = await rejection(
        client.verify(new VerificationRequest(BARCODE)),
        VerifierServiceError,
      );

      expect(error.retryAfterMs).toBe((1 + maxRetries) * 1000);
      expect(error.requestId).toBe(`request-${1 + maxRetries}`);
      expect(fake.apiRequests).toHaveLength(1 + maxRetries);
      expect(delays).toHaveLength(maxRetries);
      if (maxRetries > 0) {
        expect(delays[0]).toBe(1000);
      }
    },
  );

  it("reports the response when Retry-After goes past the deadline", async () => {
    const { client, fake, delays } = createClient(
      respond(() => json(429, { error: "Busy", code: "RATE_LIMITED" }, { "retry-after": "60" })),
      { timeoutMs: 30_000 },
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierServiceError,
    );

    expect(error.code).toBe(VerifierErrorCodes.RateLimited);
    expect(error.retryAfterMs).toBe(60_000);
    expect(error.isRetryable).toBe(true);
    expect(fake.apiRequests).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it.each([undefined, "invalid", "0", "-1", "Wed, 01 Jan 2020 00:00:00 GMT"])(
    "does not expose the Retry-After %j",
    async (header) => {
      const headers: Record<string, string> = header === undefined ? {} : { "retry-after": header };
      const { client } = createClient(
        respond(() => json(503, "{}", headers)),
        { maxRetries: 0 },
      );

      const error = await rejection(
        client.verify(new VerificationRequest(BARCODE)),
        VerifierServiceError,
      );

      expect(error.isRetryable).toBe(true);
      expect(error.retryAfterMs).toBeUndefined();
    },
  );

  it("exposes a Retry-After date as the remaining delay", async () => {
    const retryAt = new Date(Date.now() + 120_000).toUTCString();
    const { client } = createClient(() =>
      json(503, "{}", { "retry-after": retryAt, "x-request-id": "token-1" }),
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.isRetryable).toBe(true);
    expect(error.status).toBe(503);
    expect(error.requestId).toBeUndefined();
    expect(error.retryAfterMs).toBeGreaterThan(110_000);
    expect(error.retryAfterMs).toBeLessThanOrEqual(120_000);
  });
});

describe("tokens", () => {
  it("refreshes a rejected token once", async () => {
    let tokens = 0;
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        tokens += 1;
        return token(`token-${tokens}`);
      }
      return request.headers.get("authorization") === "Bearer token-1" ? json(401, {}) : verified();
    });

    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.tokenRequests).toHaveLength(2);
    expect(fake.apiRequests.map((request) => request.headers.get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
  });

  it("reuses tokens across calls", async () => {
    const { client, fake } = createClient(respond(verified));

    await client.verify(new VerificationRequest(BARCODE));
    await client.verify(new VerificationRequest(BARCODE));

    expect(fake.tokenRequests).toHaveLength(1);
  });

  it("refreshes a token within its refresh buffer of expiry", async () => {
    let tokens = 0;
    const { client, fake } = createClient((request) => {
      if (isTokenRequest(request)) {
        tokens += 1;
        return token(`token-${tokens}`, 120);
      }
      return verified();
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await client.verify(new VerificationRequest(BARCODE));
      clock.mockReturnValue(now + 59_000);
      await client.verify(new VerificationRequest(BARCODE));
      clock.mockReturnValue(now + 61_000);
      await client.verify(new VerificationRequest(BARCODE));
    } finally {
      clock.mockRestore();
    }

    expect(fake.tokenRequests).toHaveLength(2);
  });

  it("shares one token request between concurrent calls", async () => {
    let releaseToken: () => void = () => {};
    const tokenReleased = new Promise<void>((resolve) => {
      releaseToken = resolve;
    });
    const { client, fake } = createClient(async (request) => {
      if (isTokenRequest(request)) {
        await tokenReleased;
        return token();
      }
      return verified();
    });

    const calls = [1, 2, 3].map(() => client.verify(new VerificationRequest(BARCODE)));
    releaseToken();
    await Promise.all(calls);

    expect(fake.tokenRequests).toHaveLength(1);
    expect(fake.apiRequests).toHaveLength(3);
  });

  it("does not clear a token that another call refreshed after a late 401", async () => {
    let tokens = 0;
    let releaseLateRejection: () => void = () => {};
    const lateRejection = new Promise<void>((resolve) => {
      releaseLateRejection = resolve;
    });
    const { client, fake } = createClient(async (request) => {
      if (isTokenRequest(request)) {
        tokens += 1;
        return token(`token-${tokens}`);
      }
      if (request.headers.get("authorization") === "Bearer token-1") {
        if (JSON.parse(request.body).barcode === "late") {
          await lateRejection;
        }
        return json(401, {});
      }
      return verified();
    });

    const late = client.verify(new VerificationRequest("late"));
    await client.verify(new VerificationRequest("early"));
    releaseLateRejection();
    await late;
    await client.verify(new VerificationRequest("cached"));

    expect(fake.tokenRequests).toHaveLength(2);
  });

  it.each([
    [401, false],
    [400, false],
    [503, true],
  ])("reports a token endpoint %i as an auth error", async (status, retryable) => {
    const { client, fake } = createClient(() => json(status, { error: "unavailable" }), {
      maxRetries: 2,
    });

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.status).toBe(status);
    expect(error.code).toBeUndefined();
    expect(error.isRetryable).toBe(retryable);
    // A transient failure is still retryable after the SDK's own retries.
    expect(fake.tokenRequests).toHaveLength(retryable ? 3 : 1);
    expect(fake.apiRequests).toHaveLength(0);
  });

  it("gives each call waiting on a failed token request its own idempotency key", async () => {
    const { client } = createClient(() => json(503, { error: "unavailable" }));
    const requests = [new VerificationRequest(BARCODE), new VerificationRequest(BARCODE)];

    const errors = await Promise.all(
      requests.map((request) => rejection(client.verify(request), VerifierAuthError)),
    );

    expect(errors[0]).not.toBe(errors[1]);
    expect(errors.map((error) => error.idempotencyKey)).toEqual(
      requests.map((request) => request.idempotencyKey),
    );
  });

  it("treats an unreachable token endpoint as retryable", async () => {
    const { client } = createClient(() => {
      throw new TypeError("fetch failed");
    });

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.isRetryable).toBe(true);
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it.each([
    "",
    "{}",
    '{"access_token":"t","token_type":"mac","expires_in":60}',
    '{"access_token":"secret-token\\r\\nunexpected","token_type":"Bearer","expires_in":60}',
  ])("gives the malformed token response %j no request ID", async (body) => {
    const { client } = createClient(() => json(200, body, { "x-request-id": "token-malformed-1" }));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.status).toBe(200);
    expect(error.isRetryable).toBe(false);
    expect(error.requestId).toBeUndefined();
    expect(error.retryAfterMs).toBeUndefined();
    expect(inspect(error)).not.toContain("secret-token");
  });

  it.each(["not-json", "{}"])("keeps a malformed token response's Retry-After", async (body) => {
    const { client } = createClient(() => json(200, body, { "retry-after": "60" }));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(error.isRetryable).toBe(false);
    expect(error.retryAfterMs).toBe(60_000);
  });

  it("never puts the client secret in errors", async () => {
    const { client } = createClient(() => json(401, { error: "invalid_client" }));

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierAuthError,
    );

    expect(`${String(error)} ${inspect(error)}`).not.toContain("verifier-secret");
  });
});

describe("deadline and abort", () => {
  it("times out slow calls", async () => {
    const { client } = createClient(
      (request, signal) => (isTokenRequest(request) ? token() : hang(signal)),
      { timeoutMs: 50 },
    );

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierTimeoutError,
    );

    expect(error.isRetryable).toBe(true);
    expect(error.timeoutMs).toBe(50);
  });

  it("times out a slow token request", async () => {
    const { client } = createClient((_request, signal) => hang(signal), { timeoutMs: 50 });

    await rejection(client.verify(new VerificationRequest(BARCODE)), VerifierTimeoutError);
  });

  it("applies one deadline across retry delays", async () => {
    let call = 0;
    const { client } = createClient(
      (request, signal) => {
        if (isTokenRequest(request)) {
          return token();
        }
        call += 1;
        return call === 1 ? json(503, {}) : hang(signal);
      },
      { timeoutMs: 1_000 },
    );
    transportOf(client).delay = (_delayMs, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 600);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
      });
    const startedAt = performance.now();

    const error = await rejection(
      client.verify(new VerificationRequest(BARCODE)),
      VerifierTimeoutError,
    );

    expect(error.timeoutMs).toBe(1_000);
    expect(call).toBe(2);
    expect(performance.now() - startedAt).toBeLessThan(1_400);
  });

  it("rejects with the caller's abort reason, not a timeout", async () => {
    const { client } = createClient(respond(verified));
    const controller = new AbortController();
    const reason = new Error("caller stopped");
    controller.abort(reason);

    await expect(
      client.verify(new VerificationRequest(BARCODE), { signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it("stops a call in progress when the caller aborts", async () => {
    const { client } = createClient((request, signal) =>
      isTokenRequest(request) ? token() : hang(signal),
    );
    const controller = new AbortController();

    const call = client.verify(new VerificationRequest(BARCODE), { signal: controller.signal });
    controller.abort();

    await expect(call).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects with a reason that has no string form when aborted before the call", async () => {
    const { client } = createClient(respond(verified));
    const controller = new AbortController();
    const reason = Object.create(null);
    controller.abort(reason);

    await expect(
      client.verify(new VerificationRequest(BARCODE), { signal: controller.signal }),
    ).rejects.toBe(reason);
  });

  it("rejects with a reason that has no string form when aborted during the call", async () => {
    const { client } = createClient((request, signal) =>
      isTokenRequest(request) ? token() : hang(signal),
    );
    const controller = new AbortController();
    const reason = Object.create(null);

    const call = client.verify(new VerificationRequest(BARCODE), { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort(reason);

    await expect(call).rejects.toBe(reason);
  });
});

describe("local checks", () => {
  it.each([0, VerifierClient.maxBarcodeLength + 1])(
    "rejects a barcode of length %i without a request",
    async (length) => {
      const { client, fake } = createClient(respond(verified));

      const call = client.verify(new VerificationRequest("A".repeat(length)));
      const error = await rejection(call, VerifierRejectedError);

      expect(error.code).toBe(VerifierErrorCodes.NotVerified);
      expect(error.status).toBeUndefined();
      expect(error.reason).toBeUndefined();
      expect(error.idempotencyKey).toBeUndefined();
      expect(fake.requests).toHaveLength(0);
    },
  );

  it("sends a barcode of the maximum length", async () => {
    const { client, fake } = createClient(respond(verified));

    await client.verify(new VerificationRequest("A".repeat(VerifierClient.maxBarcodeLength)));

    expect(fake.apiRequests).toHaveLength(1);
  });

  it("rejects requests that are not VerificationRequests", async () => {
    const { client } = createClient(respond(verified));

    await expect(client.verify(null as never)).rejects.toBeInstanceOf(TypeError);
    await expect(client.verify({ barcode: BARCODE } as never)).rejects.toBeInstanceOf(TypeError);
    await expect(
      client.verify(new VerificationRequest(BARCODE), { signal: "stop" as never }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("validates options", () => {
    const auth = { clientId: "id", clientSecret: "secret" };

    expect(() => new VerifierClient(undefined as never)).toThrow(TypeError);
    expect(() => new VerifierClient({} as never)).toThrow(TypeError);
    expect(() => new VerifierClient({ auth: { clientId: " ", clientSecret: "secret" } })).toThrow(
      TypeError,
    );
    expect(
      () => new VerifierClient({ auth, verifierBaseUrl: "http://verify.example.com" }),
    ).toThrow(TypeError);
    expect(() => new VerifierClient({ auth, verifierBaseUrl: "not a url" })).toThrow(TypeError);
    for (const tokenUrl of [
      "https://user:example-password@auth.verifiabl.io/oauth/token",
      "http://:example-password@localhost:4010/oauth/token",
    ]) {
      const error = (() => {
        try {
          new VerifierClient({ auth: { ...auth, tokenUrl } });
        } catch (thrown) {
          return thrown;
        }
      })();
      expect(error).toBeInstanceOf(TypeError);
      expect(inspect(error)).not.toContain("example-password");
    }
    expect(
      () =>
        new VerifierClient({
          auth,
          verifierBaseUrl: "https://user:example-password@verify.verifiabl.io",
        }),
    ).toThrow(TypeError);
    expect(
      () =>
        new VerifierClient({
          auth: { ...auth, tokenUrl: "https://auth.example.com/oauth/token" },
        }),
    ).toThrow(TypeError);
    expect(() => new VerifierClient({ auth, maxRetries: -1 })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, maxRetries: 1.5 })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, timeoutMs: 0 })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, timeoutMs: Number.NaN })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, timeoutMs: 1000.5 })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, timeoutMs: 2 ** 31 })).toThrow(RangeError);
    expect(() => new VerifierClient({ auth, environment: "staging" as never })).toThrow(TypeError);
    expect(() => new VerifierClient({ auth, fetch: "fetch" as never })).toThrow(TypeError);
  });
});

describe("idempotency keys", () => {
  it("sends the request's key on every attempt", async () => {
    const { client, fake } = createClient(
      respond(
        () => json(503, {}),
        () => json(401, {}),
        verified,
      ),
    );
    const request = new VerificationRequest(BARCODE);

    await client.verify(request);

    const keys = fake.apiRequests.map((apiRequest) => apiRequest.headers.get("idempotency-key"));
    expect(keys).toEqual([request.idempotencyKey, request.idempotencyKey, request.idempotencyKey]);
    expect(fake.tokenRequests[0]?.headers.get("idempotency-key")).toBeNull();
  });

  it("gives each request its own key and reuses it on a replay", async () => {
    const { client, fake } = createClient(respond(verified));
    const first = new VerificationRequest(BARCODE);
    const second = new VerificationRequest(BARCODE);

    await client.verify(first);
    await client.verify(first);
    await client.verify(second);

    const keys = fake.apiRequests.map((apiRequest) => apiRequest.headers.get("idempotency-key"));
    expect(keys).toEqual([first.idempotencyKey, first.idempotencyKey, second.idempotencyKey]);
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });

  it("sends a supplied key", async () => {
    const { client, fake } = createClient(respond(verified));

    const result = await client.verify(
      new VerificationRequest(BARCODE, { idempotencyKey: SUPPLIED_KEY.toUpperCase() }),
    );

    expect(fake.apiRequests[0]?.headers.get("idempotency-key")).toBe(SUPPLIED_KEY);
    expect(result.idempotencyKey).toBe(SUPPLIED_KEY);
  });

  it("puts the key on service, transport, rejection, token and timeout failures", async () => {
    const request = new VerificationRequest(BARCODE);
    const service = createClient(
      respond(() => json(503, { error: "Busy", code: "SERVICE_UNAVAILABLE" })),
    );
    const transport = createClient((apiRequest) => {
      if (isTokenRequest(apiRequest)) {
        return token();
      }
      throw new TypeError("connection reset");
    });
    const rejecting = createClient(
      respond(() => json(422, { error: "Not verified", code: "NOT_VERIFIED" })),
    );
    const tokenFailure = createClient(() => json(503, { error: "unavailable" }));
    const slow = createClient(
      (apiRequest, signal) => (isTokenRequest(apiRequest) ? token() : hang(signal)),
      { timeoutMs: 50 },
    );

    const errors = [
      await rejection(service.client.verify(request), VerifierServiceError),
      await rejection(transport.client.verify(request), VerifierTransportError),
      await rejection(rejecting.client.verify(request), VerifierRejectedError),
      await rejection(tokenFailure.client.verify(request), VerifierAuthError),
      await rejection(slow.client.verify(request), VerifierTimeoutError),
    ];

    for (const error of errors) {
      expect(error.idempotencyKey).toBe(request.idempotencyKey);
    }
    expect(tokenFailure.fake.apiRequests).toHaveLength(0);
  });
});
