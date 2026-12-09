import { inspect } from "node:util";
import { parseJsonText } from "../json.js";
import { readRetryAfterMs } from "../retry.js";
import { apiOrigin, assertTimeoutMs, tokenEndpoint } from "../settings.js";
import { abortError } from "../signals.js";
import { tokenFromWire } from "../token.js";
import {
  ApiTransport,
  type PostOptions,
  type TransportErrors,
  type TransportSettings,
} from "../transport.js";

// These cases are the transport's contract. Each package's own tests cover
// how it maps the outcomes to its public errors.

const API = "https://api.example.test";
const TOKEN_URL = "https://auth.example.test/oauth/token";
const PATH = "/v1/things";
const EMPLOYEE_NAME = "Ana Leota";

/** Tags each outcome, so a test can tell which hook built the error. */
const errors: TransportErrors = {
  tokenUnreachable: (cause) => ({ kind: "tokenUnreachable", cause }),
  tokenRejected: (status, retryAfterMs) => ({ kind: "tokenRejected", status, retryAfterMs }),
  tokenMalformed: (problem, status) => ({ kind: "tokenMalformed", problem, status }),
  timeout: (timeoutMs) => ({ kind: "timeout", timeoutMs }),
  aborted: (reason) => ({ kind: "aborted", reason }),
  network: (cause, path) => ({ kind: "network", cause, path }),
};

type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

function tokenResponse(accessToken = "token-1"): Response {
  return Response.json({ access_token: accessToken, token_type: "Bearer", expires_in: 3600 });
}

function setup(api: Responder, options: { token?: Responder; maxRetries?: number } = {}) {
  const apiCalls: RequestInit[] = [];
  const delays: number[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init = {}) => {
    const url = String(input);
    if (url === TOKEN_URL) {
      return options.token ? options.token(url, init) : tokenResponse();
    }
    apiCalls.push(init);
    return api(url, init);
  });
  const settings: TransportSettings = {
    clientId: "client",
    clientSecret: "secret",
    tokenUrl: TOKEN_URL,
    baseUrl: API,
    scope: "verifiabl:test",
    maxRetries: options.maxRetries ?? 2,
    fetch,
    userAgent: "transport-test",
    errors,
  };
  const transport = new ApiTransport(settings);
  transport.delay = async (delayMs) => {
    delays.push(delayMs);
  };
  return { transport, fetch, apiCalls, delays };
}

function post(transport: ApiTransport, overrides: Partial<PostOptions> = {}) {
  return transport.post({
    path: PATH,
    body: { value: 1 },
    timeoutMs: 30_000,
    retry: "transient",
    headers: { "idempotency-key": "key-1" },
    ...overrides,
  });
}

/**
 * Answers each token request with the next outcome, then with a fresh token.
 * An Error is thrown as a network fault.
 */
function sequence(...outcomes: (Response | Error)[]) {
  let index = 0;
  return vi.fn<Responder>(() => {
    const outcome = outcomes[index] ?? tokenResponse();
    index += 1;
    if (outcome instanceof Error) {
      throw outcome;
    }
    return outcome;
  });
}

function failingBody(status = 200): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new TypeError("terminated"));
      },
    }),
    { status },
  );
}

describe("retries", () => {
  it("retries a body that fails after the headers, with the same headers", async () => {
    let calls = 0;
    const { transport, apiCalls } = setup(() => {
      calls += 1;
      return calls === 1 ? failingBody() : Response.json({ ok: true });
    });

    const response = await post(transport);

    expect(response).toMatchObject({ status: 200, text: '{"ok":true}' });
    expect(apiCalls).toHaveLength(2);
    for (const init of apiCalls) {
      expect(new Headers(init.headers).get("idempotency-key")).toBe("key-1");
    }
  });

  it.each([408, 429, 500, 503])(
    "retries %i within maxRetries and returns the last response",
    async (status) => {
      const { transport, apiCalls } = setup(
        () => new Response("", { status, headers: { "x-request-id": `req-${status}` } }),
        { maxRetries: 2 },
      );

      const response = await post(transport);

      expect(response).toMatchObject({ status, ok: false, requestId: `req-${status}` });
      expect(apiCalls).toHaveLength(3);
    },
  );

  it("does not retry 400", async () => {
    const { transport, apiCalls } = setup(() => new Response("", { status: 400 }));

    await expect(post(transport)).resolves.toMatchObject({ status: 400 });
    expect(apiCalls).toHaveLength(1);
  });

  it("honours Retry-After and never shortens it", async () => {
    let calls = 0;
    const { transport, delays } = setup(() => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 429, headers: { "retry-after": "3" } })
        : Response.json({});
    });

    await post(transport);

    expect(delays).toEqual([3_000]);
  });

  it("ends with the last response when Retry-After would outlast the deadline", async () => {
    const { transport, apiCalls } = setup(
      () => new Response("", { status: 429, headers: { "retry-after": "60" } }),
    );

    const response = await post(transport, { timeoutMs: 30_000 });

    expect(response).toMatchObject({ status: 429, retryAfterMs: 60_000 });
    expect(apiCalls).toHaveLength(1);
  });

  it("ends with the network fault when its backoff would outlast the deadline", async () => {
    const fault = new TypeError("connection reset");
    const { transport, apiCalls } = setup(() => {
      throw fault;
    });

    // The first backoff is at least 250 ms.
    await expect(post(transport, { timeoutMs: 100 })).rejects.toEqual({
      kind: "network",
      cause: fault,
      path: PATH,
    });
    expect(apiCalls).toHaveLength(1);
  });

  it("retries only 429 for a rateLimitOnly call", async () => {
    const fault = new TypeError("connection reset");
    const failing = setup(() => {
      throw fault;
    });
    await expect(post(failing.transport, { retry: "rateLimitOnly" })).rejects.toMatchObject({
      kind: "network",
    });
    expect(failing.apiCalls).toHaveLength(1);

    const unavailable = setup(() => new Response("", { status: 503 }));
    await expect(post(unavailable.transport, { retry: "rateLimitOnly" })).resolves.toMatchObject({
      status: 503,
    });
    expect(unavailable.apiCalls).toHaveLength(1);

    let calls = 0;
    const limited = setup(() => {
      calls += 1;
      return calls === 1 ? new Response("", { status: 429 }) : Response.json({});
    });
    await expect(post(limited.transport, { retry: "rateLimitOnly" })).resolves.toMatchObject({
      status: 200,
    });
    expect(limited.apiCalls).toHaveLength(2);
  });

  it("does not replay a fetch AbortError that no signal raised", async () => {
    const abort = new DOMException("aborted by a custom fetch", "AbortError");
    const { transport, apiCalls } = setup(() => {
      throw abort;
    });

    await expect(post(transport)).rejects.toMatchObject({ kind: "network", cause: abort });
    expect(apiCalls).toHaveLength(1);
  });
});

describe("tokens", () => {
  it("refreshes once after a 401 and then returns the second 401", async () => {
    let tokens = 0;
    const { transport, apiCalls } = setup(() => new Response("", { status: 401 }), {
      token: () => {
        tokens += 1;
        return tokenResponse(`token-${tokens}`);
      },
    });

    await expect(post(transport)).resolves.toMatchObject({ status: 401 });
    expect(apiCalls.map((init) => new Headers(init.headers).get("authorization"))).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
  });

  it("shares one token request between concurrent calls", async () => {
    let tokens = 0;
    const { transport } = setup(() => Response.json({}), {
      token: () => {
        tokens += 1;
        return tokenResponse();
      },
    });

    await Promise.all([post(transport), post(transport), post(transport)]);

    expect(tokens).toBe(1);
  });

  it("retries a 503 from the token endpoint", async () => {
    const token = sequence(new Response("", { status: 503 }), tokenResponse());
    const { transport, apiCalls, delays } = setup(() => Response.json({}), { token });

    await expect(post(transport)).resolves.toMatchObject({ status: 200 });
    expect(token).toHaveBeenCalledTimes(2);
    expect(delays).toHaveLength(1);
    expect(apiCalls).toHaveLength(1);
  });

  it("honours Retry-After on a 429 from the token endpoint", async () => {
    const token = sequence(
      new Response("", { status: 429, headers: { "retry-after": "3" } }),
      tokenResponse(),
    );
    const { transport, delays } = setup(() => Response.json({}), { token });

    await expect(post(transport)).resolves.toMatchObject({ status: 200 });
    expect(delays).toEqual([3_000]);
  });

  it("retries a network fault on the token endpoint", async () => {
    const token = sequence(new TypeError("connection reset"), tokenResponse());
    const { transport } = setup(() => Response.json({}), { token });

    await expect(post(transport)).resolves.toMatchObject({ status: 200 });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("fails at once with the token error when Retry-After would outlast the deadline", async () => {
    const token = vi.fn<Responder>(
      () => new Response("", { status: 503, headers: { "retry-after": "60" } }),
    );
    const { transport, apiCalls, delays } = setup(() => Response.json({}), { token });

    await expect(post(transport, { timeoutMs: 30_000 })).rejects.toEqual({
      kind: "tokenRejected",
      status: 503,
      retryAfterMs: 60_000,
    });
    expect(token).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
    expect(apiCalls).toHaveLength(0);
  });

  it.each([400, 401, 403])("does not retry a %i from the token endpoint", async (status) => {
    const token = vi.fn<Responder>(() => new Response("", { status }));
    const { transport, apiCalls } = setup(() => Response.json({}), { token });

    await expect(post(transport)).rejects.toMatchObject({ kind: "tokenRejected", status });
    expect(token).toHaveBeenCalledTimes(1);
    expect(apiCalls).toHaveLength(0);
  });

  it("does not replay a token fetch AbortError that no signal raised", async () => {
    const abort = new DOMException("aborted by a custom fetch", "AbortError");
    const token = vi.fn<Responder>(() => {
      throw abort;
    });
    const { transport } = setup(() => Response.json({}), { token });

    await expect(post(transport)).rejects.toEqual({ kind: "tokenUnreachable", cause: abort });
    expect(token).toHaveBeenCalledTimes(1);
  });

  it("does not retry a malformed token response", async () => {
    const token = vi.fn<Responder>(() => new Response("not JSON"));
    const { transport } = setup(() => Response.json({}), { token });

    await expect(post(transport)).rejects.toMatchObject({ kind: "tokenMalformed" });
    expect(token).toHaveBeenCalledTimes(1);
  });

  it("retries token failures for a rateLimitOnly call", async () => {
    const token = sequence(new Response("", { status: 503 }), tokenResponse());
    const { transport } = setup(() => Response.json({}), { token });

    await expect(post(transport, { retry: "rateLimitOnly" })).resolves.toMatchObject({
      status: 200,
    });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("counts token retries against maxRetries", async () => {
    const token = sequence(new Response("", { status: 503 }), tokenResponse());
    const { transport, apiCalls } = setup(() => new Response("", { status: 503 }), {
      token,
      maxRetries: 2,
    });

    await expect(post(transport)).resolves.toMatchObject({ status: 503 });
    expect(token).toHaveBeenCalledTimes(2);
    expect(apiCalls).toHaveLength(2);
  });

  it("ends with the last token error when maxRetries is spent", async () => {
    const token = vi.fn<Responder>(() => new Response("", { status: 503 }));
    const { transport, apiCalls } = setup(() => Response.json({}), { token, maxRetries: 2 });

    await expect(post(transport)).rejects.toEqual({
      kind: "tokenRejected",
      status: 503,
      retryAfterMs: undefined,
    });
    expect(token).toHaveBeenCalledTimes(3);
    expect(apiCalls).toHaveLength(0);
  });

  it("lets concurrent calls wait on one retrying token request", async () => {
    const token = sequence(new Response("", { status: 503 }), tokenResponse());
    const { transport, apiCalls } = setup(() => Response.json({}), { token });

    await Promise.all([post(transport), post(transport), post(transport)]);

    expect(token).toHaveBeenCalledTimes(2);
    expect(apiCalls).toHaveLength(3);
  });

  it("gives concurrent calls the shared token request's error", async () => {
    const token = vi.fn<Responder>(() => new Response("", { status: 503 }));
    const { transport } = setup(() => Response.json({}), { token, maxRetries: 1 });

    const results = await Promise.allSettled([post(transport), post(transport), post(transport)]);

    const reasons = results.map((result) =>
      result.status === "rejected" ? result.reason : result,
    );
    expect(reasons).toEqual(
      Array(3).fill({ kind: "tokenRejected", status: 503, retryAfterMs: undefined }),
    );
    // Each call gets its own error, because packages record per-call details on it.
    expect(new Set(reasons).size).toBe(3);
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("reports an unreachable token endpoint with the fetch error", async () => {
    const fault = new TypeError("getaddrinfo ENOTFOUND");
    const { transport } = setup(() => Response.json({}), {
      token: () => {
        throw fault;
      },
    });

    await expect(post(transport)).rejects.toEqual({ kind: "tokenUnreachable", cause: fault });
  });

  it.each([
    ["not JSON", "json"],
    ['{"access_token":"secret-token\\r\\nx","token_type":"Bearer","expires_in":3600}', "shape"],
  ])("rejects a malformed token response: %s", async (body, problem) => {
    const { transport, apiCalls } = setup(() => Response.json({}), {
      token: () => new Response(body),
    });

    const error = await post(transport).catch((e: unknown) => e);

    expect(error).toEqual({ kind: "tokenMalformed", problem, status: 200 });
    expect(inspect(error)).not.toContain("secret-token");
    expect(apiCalls).toHaveLength(0);
  });

  it("accepts only printable ASCII bearer tokens", () => {
    const read = (accessToken: unknown, tokenType: unknown = "bearer") =>
      tokenFromWire({ access_token: accessToken, token_type: tokenType, expires_in: 60 }, 0);

    expect(read("abc.DEF-123_~+/=")).toMatchObject({ accessToken: "abc.DEF-123_~+/=" });
    for (const unsafe of ["", "a b", "a\r\nb", "aé", 42]) {
      expect(read(unsafe)).toBeUndefined();
    }
    expect(read("abc", "DPoP")).toBeUndefined();
  });
});

describe("a token endpoint that does not answer", () => {
  function hungToken() {
    const signals: AbortSignal[] = [];
    const token = vi.fn<Responder>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal;
          signals.push(signal);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    return { token, signals };
  }

  function settle(call: Promise<unknown>): Promise<unknown> {
    return call.catch((error: unknown) => error);
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  it("keeps one token request open for calls with staggered deadlines", async () => {
    const { token, signals } = hungToken();
    const { transport } = setup(() => Response.json({}), { token });

    const calls: Promise<unknown>[] = [];
    for (let index = 0; index < 4; index += 1) {
      calls.push(settle(post(transport, { timeoutMs: 60 })));
      await wait(20);
    }

    expect(await Promise.all(calls)).toEqual(Array(4).fill({ kind: "timeout", timeoutMs: 60 }));
    expect(token).toHaveBeenCalledTimes(1);
    // The request outlives the calls, up to its own limit.
    expect(signals[0]?.aborted).toBe(false);
  });

  it("gives a waiting call the token after the call that started the request ends", async () => {
    let answer: (response: Response) => void = () => {};
    const token = vi.fn<Responder>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { transport, apiCalls } = setup(() => Response.json({}), { token });

    const starter = settle(post(transport, { timeoutMs: 30 }));
    const waiter = post(transport, { timeoutMs: 5_000 });
    expect(await starter).toEqual({ kind: "timeout", timeoutMs: 30 });
    answer(tokenResponse());

    await expect(waiter).resolves.toMatchObject({ status: 200 });
    expect(token).toHaveBeenCalledTimes(1);
    expect(apiCalls).toHaveLength(1);
  });

  it("ends an aborted call at once and keeps the request for the other calls", async () => {
    const { token, signals } = hungToken();
    const { transport } = setup(() => Response.json({}), { token });
    const controller = new AbortController();

    const aborted = settle(post(transport, { signal: controller.signal }));
    const other = settle(post(transport, { timeoutMs: 50 }));
    controller.abort("stop");

    expect(await aborted).toEqual({ kind: "aborted", reason: "stop" });
    expect(signals[0]?.aborted).toBe(false);
    expect(await other).toEqual({ kind: "timeout", timeoutMs: 50 });
    expect(token).toHaveBeenCalledTimes(1);
  });

  it("caches a token that arrives after every call has stopped waiting", async () => {
    let answer: (response: Response) => void = () => {};
    const token = vi.fn<Responder>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { transport, apiCalls } = setup(() => Response.json({}), { token });
    const controller = new AbortController();

    const call = settle(post(transport, { signal: controller.signal }));
    await wait(0);
    controller.abort("stop");
    expect(await call).toEqual({ kind: "aborted", reason: "stop" });
    answer(tokenResponse());
    await wait(0);

    await expect(post(transport)).resolves.toMatchObject({ status: 200 });
    expect(token).toHaveBeenCalledTimes(1);
    expect(apiCalls).toHaveLength(1);
  });

  it("ends the shared request at its own limit with a token error for each call", async () => {
    const { token } = hungToken();
    const { transport } = setup(() => Response.json({}), { token });
    transport.tokenRequestLimitMs = 50;

    const reasons = await Promise.all([settle(post(transport)), settle(post(transport))]);

    expect(reasons).toEqual(
      Array(2).fill({
        kind: "tokenUnreachable",
        cause: new Error("The token request did not complete within 50 ms"),
      }),
    );
    expect(new Set(reasons).size).toBe(2);
    expect(token).toHaveBeenCalledTimes(1);
  });

  it("fails at once when a token Retry-After would outlast the request's limit", async () => {
    const token = sequence(
      new Response("", { status: 429, headers: { "retry-after": "12" } }),
      tokenResponse(),
    );
    const { transport, delays } = setup(() => Response.json({}), { token });

    await expect(post(transport, { timeoutMs: 30_000 })).rejects.toEqual({
      kind: "tokenRejected",
      status: 429,
      retryAfterMs: 12_000,
    });
    expect(token).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });
});

describe("deadline and aborts", () => {
  it("maps a deadline that passes during a request to the timeout hook", async () => {
    const { transport } = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

    await expect(post(transport, { timeoutMs: 20 })).rejects.toEqual({
      kind: "timeout",
      timeoutMs: 20,
    });
  });

  it("maps a caller abort to the aborted hook with the caller's reason", async () => {
    const controller = new AbortController();
    const { transport } = setup(() => {
      controller.abort("stop");
      throw new DOMException("aborted", "AbortError");
    });

    await expect(post(transport, { signal: controller.signal })).rejects.toEqual({
      kind: "aborted",
      reason: "stop",
    });
  });

  it("removes its listeners from the caller's signal", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const { transport } = setup(() => Response.json({}));

    await post(transport, { signal: controller.signal });

    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});

describe("helpers", () => {
  it("drops the parser error, which quotes the body", () => {
    expect(parseJsonText(`{"employee_name": ${EMPLOYEE_NAME}}`)).toBeUndefined();
    expect(parseJsonText("  ")).toBeUndefined();
    expect(parseJsonText('{"a":1}')).toEqual({ value: { a: 1 } });
  });

  it.each([
    ["0", undefined],
    ["-1", undefined],
    ["2", 2_000],
    ["soon", undefined],
  ])("reads Retry-After %s", (value, expected) => {
    expect(readRetryAfterMs(new Headers({ "retry-after": value }))).toBe(expected);
  });

  it("makes an AbortError from a reason with no string form", () => {
    const error = abortError(Object.create(null));

    expect(error).toMatchObject({ name: "AbortError", message: "The operation was aborted" });
  });

  it.each([0, -1, 1000.5, 2_147_483_648, Number.NaN, "1000"])("rejects timeoutMs %s", (value) => {
    expect(() => assertTimeoutMs(value)).toThrow(RangeError);
  });

  it("rejects credentials in URLs without quoting them", () => {
    const withCredentials = () => apiOrigin("https://user:hunter2@api.example", "baseUrl");
    expect(withCredentials).toThrow("baseUrl must not contain credentials");
    expect(withCredentials).not.toThrow("hunter2");
    expect(() => tokenEndpoint("https://user:hunter2@auth.verifiabl.io/oauth/token")).toThrow(
      "tokenUrl must not contain credentials",
    );
  });

  it("accepts https origins and http only on loopback", () => {
    expect(apiOrigin("https://api.example/path", "baseUrl")).toBe("https://api.example");
    expect(apiOrigin("http://localhost:3001", "baseUrl")).toBe("http://localhost:3001");
    expect(() => apiOrigin("http://api.example", "baseUrl")).toThrow("https");
    expect(() => tokenEndpoint("https://evil.example/oauth/token")).toThrow("Verifiabl auth host");
  });

  it("accepts the staging auth host and .localhost names, but not lookalikes", () => {
    for (const url of [
      "https://auth.staging.verifiabl.io/oauth/token",
      "https://auth.agent1.vf.localhost/oauth/token",
      "http://auth.localhost/oauth/token",
    ]) {
      expect(tokenEndpoint(url)).toBe(url);
    }
    expect(apiOrigin("http://register.agent1.vf.localhost", "baseUrl")).toBe(
      "http://register.agent1.vf.localhost",
    );
    for (const url of [
      "http://auth.staging.verifiabl.io/oauth/token",
      "https://auth.staging.verifiabl.io.example/oauth/token",
      "https://localhost.example/oauth/token",
      "https://evillocalhost/oauth/token",
    ]) {
      expect(() => tokenEndpoint(url)).toThrow("Verifiabl auth host");
    }
  });
});
