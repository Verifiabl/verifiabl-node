import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { parseJsonText } from "../json.js";
import { apiOrigin, assertMaxRetries, assertTimeoutMs, tokenEndpoint } from "../settings.js";
import {
  type ApiResponse,
  ApiTransport,
  type RetryPolicy,
  type TransportErrors,
} from "../transport.js";

// The fixture's description says what each field means.

const ECOSYSTEM = "node";
const API = "https://api.example.test";
const TOKEN_URL = "https://auth.sandbox.verifiabl.io/oauth/token";
const PATH = "/v1/things";

interface Step {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  fault?: "network" | "bodyReset";
}

interface Settings {
  maxRetries?: number;
  timeoutMs?: number;
  baseUrl?: string;
  tokenUrl?: string;
}

interface Expectation {
  outcome: "response" | "error" | "unauthorized" | "invalidSettings";
  status?: number;
  error?: "network" | "auth" | "timeout" | "malformedBody";
  errorStatus?: number;
  retryAfterMs?: number | null;
  apiRequests?: number;
  tokenRequests?: number;
  delays?: number;
  delaysMs?: number[];
  bearerTokens?: string[];
  sameIdempotencyKey?: boolean;
  absent?: string[];
}

interface FaultCase {
  name: string;
  maxRetries?: number;
  timeoutMs?: number;
  retry?: RetryPolicy;
  idempotencyKey?: string;
  tokenAgeSeconds?: number;
  token?: Step[];
  api?: Step[];
  parseBody?: boolean;
  construct?: Settings;
  differences?: Record<string, string>;
  expect: Expectation;
}

interface FaultCases {
  defaults: Required<Pick<FaultCase, "maxRetries" | "timeoutMs" | "retry" | "idempotencyKey">>;
  cases: FaultCase[];
}

const fixture = JSON.parse(
  readFileSync(new URL("fixtures/transport-fault-cases-v1.json", import.meta.url), "utf8"),
) as FaultCases;

type ErrorKind = NonNullable<Expectation["error"]>;

/** An error that records which outcome built it, so a case can check its kind. */
class CaseError extends Error {
  readonly kind: ErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: ErrorKind,
    status?: number,
    options?: ErrorOptions & { retryAfterMs?: number | undefined },
  ) {
    super(`${kind}${status === undefined ? "" : ` ${status}`}`, options);
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

const errors: TransportErrors = {
  tokenUnreachable: (cause) => new CaseError("auth", undefined, { cause }),
  tokenRejected: (status, retryAfterMs) => new CaseError("auth", status, { retryAfterMs }),
  tokenMalformed: (_problem, status, retryAfterMs) =>
    new CaseError("auth", status, { retryAfterMs }),
  timeout: () => new CaseError("timeout"),
  aborted: (reason) => new CaseError("network", undefined, { cause: reason }),
  network: (cause) => new CaseError("network", undefined, { cause }),
};

function respond(step: Step): Response {
  if (step.fault === "network") {
    throw new TypeError("fetch failed", { cause: new Error("connection reset") });
  }
  const init = { status: step.status ?? 200, headers: step.headers ?? {} };
  if (step.fault === "bodyReset") {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("terminated"));
      },
    });
    return new Response(body, init);
  }
  return new Response(step.body ?? "", init);
}

function tokenBody(accessToken: string): string {
  return JSON.stringify({ access_token: accessToken, token_type: "Bearer", expires_in: 3600 });
}

class FakeServer {
  readonly apiRequests: Headers[] = [];
  tokenRequests = 0;
  #tokensIssued = 0;
  readonly #token: Step[];
  readonly #api: Step[];
  readonly #tokenAgeMs: number;

  constructor(faultCase: FaultCase) {
    this.#token = faultCase.token ?? [];
    this.#api = faultCase.api ?? [];
    this.#tokenAgeMs = (faultCase.tokenAgeSeconds ?? 0) * 1_000;
  }

  readonly fetch: typeof globalThis.fetch = async (input, init = {}) => {
    if (String(input) === TOKEN_URL) {
      return this.#answerToken();
    }
    this.apiRequests.push(new Headers(init.headers));
    if (this.#tokenAgeMs > 0) {
      vi.setSystemTime(Date.now() + this.#tokenAgeMs);
    }
    const step = this.#api[Math.min(this.apiRequests.length, this.#api.length) - 1];
    return respond(step ?? { status: 200, body: "{}" });
  };

  #answerToken(): Response {
    this.tokenRequests += 1;
    const step = this.#token[this.tokenRequests - 1] ?? {
      status: 200,
      body: tokenBody(`token-${this.#tokensIssued + 1}`),
    };
    const response = respond(step);
    if (response.ok) {
      this.#tokensIssued += 1;
    }
    return response;
  }
}

function buildTransport(server: FakeServer, settings: Required<Settings>): ApiTransport {
  assertMaxRetries(settings.maxRetries);
  assertTimeoutMs(settings.timeoutMs);
  return new ApiTransport({
    clientId: "client",
    clientSecret: "secret",
    tokenUrl: tokenEndpoint(settings.tokenUrl),
    baseUrl: apiOrigin(settings.baseUrl, "baseUrl"),
    scope: "verifiabl:test",
    maxRetries: settings.maxRetries,
    fetch: server.fetch,
    userAgent: "transport-fault-cases",
    errors,
  });
}

function parseBody(response: ApiResponse): void {
  if (response.ok && parseJsonText(response.text) === undefined) {
    throw new CaseError("malformedBody", response.status);
  }
}

type Outcome = { response: ApiResponse } | { error: unknown };

function settingsFor(faultCase: FaultCase): Required<Settings> {
  const { defaults } = fixture;
  return {
    maxRetries: faultCase.maxRetries ?? defaults.maxRetries,
    timeoutMs: faultCase.timeoutMs ?? defaults.timeoutMs,
    baseUrl: API,
    tokenUrl: TOKEN_URL,
    ...faultCase.construct,
  };
}

async function run(faultCase: FaultCase) {
  const { defaults } = fixture;
  const settings = settingsFor(faultCase);
  const server = new FakeServer(faultCase);
  const delays: number[] = [];
  const transport = buildTransport(server, settings);
  transport.delay = async (delayMs) => {
    delays.push(delayMs);
  };
  let outcome: Outcome;
  try {
    const response = await transport.post({
      path: PATH,
      body: { value: 1 },
      timeoutMs: settings.timeoutMs,
      retry: faultCase.retry ?? defaults.retry,
      headers: { "idempotency-key": faultCase.idempotencyKey ?? defaults.idempotencyKey },
    });
    if (faultCase.parseBody === true) {
      parseBody(response);
    }
    outcome = { response };
  } catch (error) {
    outcome = { error };
  }
  return { server, delays, outcome };
}

function constructError(faultCase: FaultCase): { server: FakeServer; error: unknown } {
  const server = new FakeServer(faultCase);
  try {
    buildTransport(server, settingsFor(faultCase));
  } catch (error) {
    return { server, error };
  }
  throw new Error(`${faultCase.name}: building the transport did not throw`);
}

function expectOutcome(outcome: Outcome, expected: Expectation): void {
  switch (expected.outcome) {
    case "response":
      expect(outcome).toMatchObject({ response: { status: expected.status } });
      return;
    case "unauthorized":
      if ("error" in outcome) {
        expect(outcome.error).toMatchObject({ kind: "auth", status: 401 });
      } else {
        expect(outcome.response.status).toBe(401);
      }
      return;
    case "invalidSettings":
      throw new Error("invalidSettings cases are checked by checkConstructCase");
    case "error":
      expect(outcome).toHaveProperty("error");
      if ("error" in outcome) {
        expect(outcome.error).toBeInstanceOf(CaseError);
        expect(outcome.error).toMatchObject({ kind: expected.error });
        if (expected.errorStatus !== undefined) {
          expect(outcome.error).toMatchObject({ status: expected.errorStatus });
        }
      }
  }
}

function expectRetryAfter(outcome: Outcome, expected: Expectation): void {
  if (expected.retryAfterMs === undefined) {
    return;
  }
  const source = "error" in outcome ? outcome.error : outcome.response;
  expect(source).toMatchObject({ retryAfterMs: expected.retryAfterMs ?? undefined });
}

function errorText(error: unknown): string {
  const parts = [inspect(error, { depth: Number.POSITIVE_INFINITY })];
  let current: unknown = error;
  while (current instanceof Error) {
    parts.push(current.message);
    current = current.cause;
  }
  if (current !== undefined) {
    parts.push(String(current));
  }
  return parts.join("\n");
}

function expectCounts(result: Awaited<ReturnType<typeof run>>, expected: Expectation): void {
  const { server, delays } = result;
  if (expected.apiRequests !== undefined) {
    expect(server.apiRequests).toHaveLength(expected.apiRequests);
  }
  if (expected.tokenRequests !== undefined) {
    expect(server.tokenRequests).toBe(expected.tokenRequests);
  }
  if (expected.delays !== undefined) {
    expect(delays).toHaveLength(expected.delays);
  }
  if (expected.delaysMs !== undefined) {
    expect(delays).toEqual(expected.delaysMs);
  }
  if (expected.bearerTokens !== undefined) {
    const tokens = server.apiRequests.map((headers) => headers.get("authorization"));
    expect(tokens).toEqual(expected.bearerTokens.map((token) => `Bearer ${token}`));
  }
}

function expectAbsent(error: unknown, absent: string[] | undefined): void {
  const text = errorText(error);
  for (const secret of absent ?? []) {
    expect(text).not.toContain(secret);
  }
}

function checkConstructCase(faultCase: FaultCase): void {
  expect(faultCase.expect.outcome).toBe("invalidSettings");
  const { server, error } = constructError(faultCase);
  expect(error).not.toBeInstanceOf(CaseError);
  expect(server.tokenRequests).toBe(0);
  expect(server.apiRequests).toHaveLength(0);
  expectAbsent(error, faultCase.expect.absent);
}

async function checkCallCase(faultCase: FaultCase): Promise<void> {
  const result = await run(faultCase);
  const expected = faultCase.expect;

  expectOutcome(result.outcome, expected);
  expectRetryAfter(result.outcome, expected);
  expectCounts(result, expected);
  if (expected.sameIdempotencyKey === true) {
    const key = faultCase.idempotencyKey ?? fixture.defaults.idempotencyKey;
    for (const headers of result.server.apiRequests) {
      expect(headers.get("idempotency-key")).toBe(key);
    }
  }
  if ("error" in result.outcome) {
    expectAbsent(result.outcome.error, expected.absent);
  }
}

describe("transport fault cases", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const faultCase of fixture.cases) {
    it(faultCase.name, async (context) => {
      const difference = faultCase.differences?.[ECOSYSTEM];
      if (difference !== undefined) {
        context.skip(difference);
      }
      if (faultCase.construct !== undefined) {
        checkConstructCase(faultCase);
        return;
      }
      if (faultCase.tokenAgeSeconds !== undefined) {
        // Only Date: the deadline runs on performance.now() and AbortSignal timers.
        vi.useFakeTimers({ toFake: ["Date"] });
      }
      await checkCallCase(faultCase);
    });
  }
});
