import { VerifierClient, type VerifierClientOptions } from "../client.js";
import { transportOf } from "../transport.js";

export const REFERENCE = "n5waC35dPCoRtMXW5_gJqw";
export const BARCODE = `https://v.sandbox.verifiabl.io/v/${REFERENCE}#2.JVSWY3DPO5XXE3DE`;
export const EMPLOYEE_NAME = "Taylor Nguyen";

export const VERIFIED_BODY = {
  verified: true,
  verifiabl_reference: REFERENCE,
  employee: { employee_name: EMPLOYEE_NAME, account_name: "T Nguyen" },
  payslip: {
    schema: "au.payslip.v2",
    issued_at: "2026-04-04T00:00:00.000Z",
    payslip_non_pii: { currency: "AUD", gross: "3000.00", net: "2400.00" },
  },
  decrypted_at: "2026-06-09T09:10:11.123Z",
};

export interface CapturedRequest {
  url: string;
  headers: Headers;
  body: string;
}

export type Responder = (
  request: CapturedRequest,
  signal: AbortSignal,
) => Response | Promise<Response>;

export class FakeFetch {
  readonly requests: CapturedRequest[] = [];
  responder: Responder;

  constructor(responder: Responder) {
    this.responder = responder;
  }

  get tokenRequests(): CapturedRequest[] {
    return this.requests.filter(isTokenRequest);
  }

  get apiRequests(): CapturedRequest[] {
    return this.requests.filter((request) => !isTokenRequest(request));
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const request: CapturedRequest = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    this.requests.push(request);
    const signal = init?.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    return this.responder(request, signal);
  };
}

export function isTokenRequest(request: CapturedRequest): boolean {
  return new URL(request.url).pathname.includes("oauth");
}

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function token(accessToken = "token-1", expiresIn = 3600): Response {
  return json(200, { access_token: accessToken, token_type: "Bearer", expires_in: expiresIn });
}

/** Answer token requests with a token and API requests with `responses` in turn, repeating the last. */
export function respond(...responses: (() => Response)[]): Responder {
  let call = 0;
  return (request) => {
    if (isTokenRequest(request)) {
      return token();
    }
    const next = responses[Math.min(call++, responses.length - 1)];
    if (next === undefined) {
      throw new Error("No response configured");
    }
    return next();
  };
}

/** Never answers; rejects when the request is aborted. */
export function hang(signal: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

export function createClient(
  responder: Responder,
  options: Partial<VerifierClientOptions> = {},
): { client: VerifierClient; fake: FakeFetch; delays: number[] } {
  const fake = new FakeFetch(responder);
  const client = new VerifierClient({
    auth: { clientId: "verifier-client", clientSecret: "verifier-secret" },
    environment: "sandbox",
    fetch: fake.fetch,
    ...options,
  });
  const delays: number[] = [];
  transportOf(client).delay = async (delayMs) => {
    delays.push(delayMs);
  };
  return { client, fake, delays };
}
