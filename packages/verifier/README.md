# @verifiabl/verifier

`@verifiabl/verifier` is the Verifiabl verifier SDK for Node.js. You give it a payload from a QR code or PDF metadata. Verifiabl checks the payload and returns the payslip data that its issuer registered.

The SDK holds no decryption keys, parses no PDFs or images, never fetches scan links and has no runtime dependencies. To read payloads from documents, use the optional [`@verifiabl/verifier-extraction`](https://www.npmjs.com/package/@verifiabl/verifier-extraction) add-on or your own libraries.

A successful verification shows that the payload matches the record that its issuer registered. It does not examine the rest of the document. It does not show that the data of the issuer is correct or current, or that the applicant is the person named.

## Install

Node.js 22 or newer.

```sh
npm install @verifiabl/verifier
```

## Verify a payload

Make one client with the client ID and client secret from your verifier onboarding, and use it again for each verification, so that calls share its token:

```ts
import { VerificationRequest, VerifierClient } from "@verifiabl/verifier";

const verifier = new VerifierClient({
  environment: "sandbox",
  auth: {
    clientId: process.env.VERIFIABL_CLIENT_ID!,
    clientSecret: process.env.VERIFIABL_CLIENT_SECRET!,
  },
});

const request = new VerificationRequest(extractedPayload);
const verified = await verifier.verify(request, { signal });
```

Give bare payloads (`1|…|…` or `2|…|…`) or scan links without change. The API parses and validates them.

| Property | Contents |
| --- | --- |
| `payslip` | The registered record. JSON fields and unknown schemas are kept. Money values are decimal strings. |
| `employee` | The decrypted employee details |
| `idempotencyKey` | Store it with your decision. Use it to ask Verifiabl about the verification or its charge. |
| `requestId` | Give it to Verifiabl support to find the request |

Keep payloads, employee details and payslip values out of logs. `String(result)` and `util.inspect` omit the data. `JSON.stringify` does not.

If the `signal` aborts after the SDK sends the request, Verifiabl can still record and charge the verification. The call rejects with the signal's reason.

To send requests through your own HTTP stack, pass a `fetch` function in the options. The SDK applies its own deadline and retries, so do not add them there.

## Map the result

Map the verified data after verification, with a function that your application owns. The client runs no mapping:

```ts
import type { VerificationResult } from "@verifiabl/verifier";

interface MappedPayslip {
  reference: string;
  currency: string;
  gross: string;
}

function mapPayslip(verified: VerificationResult): MappedPayslip {
  if (verified.schema !== "au.payslip.v2") {
    throw new Error("This mapping requires au.payslip.v2.");
  }
  const fields = verified.payslip.payslip_non_pii;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) {
    throw new Error("The payslip has no payslip_non_pii.");
  }
  const { currency, gross } = fields;
  if (typeof currency !== "string" || typeof gross !== "string") {
    throw new Error("The payslip has no currency or gross.");
  }
  return { reference: verified.verifiablReference, currency, gross };
}
```

This example keeps the exact money string, and fails on a missing field or an unsupported schema. A mapping failure does not undo the verification. Do not call the API again because of it.

## Errors

| Error | Meaning | Retry |
| --- | --- | --- |
| `VerifierRejectedError`, code `NOT_VERIFIED` | The payload could not be verified. | No |
| `PayloadExtractionError` | Only from an extraction package, such as `@verifiabl/verifier-extraction`. No single payload was read from the document, so the SDK sent nothing. `failure` gives the reason. This is not a failed verification. | If `isRetryable`: only `timed_out`, which can succeed with less load |
| `VerifierAuthError` | Authentication failed. If it is not retryable, check the client ID, the secret, the permissions and the environment. | If `isRetryable` |
| `VerifierServiceError` | Verifiabl returned an error, such as an outage, a rate limit or a malformed request. Give `requestId` to Verifiabl support. | If `isRetryable` |
| `VerifierTimeoutError`, `VerifierTransportError` | The deadline expired, the connection failed, or a successful response was malformed. A malformed response is not retryable: report it. It is not a failed verification. | If `isRetryable` |
| Your signal's reason | You aborted the call. The verification can still have completed. | With the same request |

All of these errors except an abort extend `VerifierError`. An invalid argument throws `TypeError` or `RangeError`.

`NOT_VERIFIED` has many causes, and the API does not say which: the text cannot be read, Verifiabl has no record of it, its issuer has no active key, or it does not decrypt to a valid payslip payload. A damaged scan, or a code from a different product or environment, gives the same result. Empty or too-long text gets the same answer, without a request.

A client for one environment cannot verify payslips from the other. Check the environment before you act on many `NOT_VERIFIED` results.

Some `VerifierServiceError` codes need attention:

- `VALIDATION_FAILED`, `PAYLOAD_TOO_LARGE` and `UNSUPPORTED_MEDIA_TYPE`: the SDK and the API do not agree about the request. These are not retryable, and are not a failed verification.
- `IDEMPOTENCY_KEY_REUSED`: the key was used for a different payslip, or first used more than 1 hour ago. Nothing was verified or charged. To verify again, use a new `VerificationRequest`.

```ts
import {
  PayloadExtractionError,
  VerifierAuthError,
  VerifierError,
  VerifierRejectedError,
  VerifierServiceError,
} from "@verifiabl/verifier";

try {
  const verified = await verifier.verify(request, { signal });
} catch (error) {
  if (error instanceof VerifierRejectedError) {
    // The payload could not be verified. Log error.code, not the payload.
  } else if (error instanceof VerifierError && error.isRetryable) {
    // Verifiabl is unreachable or busy. Send the same request again later.
  } else if (error instanceof PayloadExtractionError) {
    // An extraction package only: no payload was read, so nothing was verified.
  } else if (error instanceof VerifierAuthError) {
    // Fix the credentials, permissions or environment.
  } else if (error instanceof VerifierServiceError) {
    // Give error.requestId to Verifiabl support.
  } else if (error instanceof VerifierError) {
    // The verification could not be completed. This is not a failed verification.
  } else {
    throw error;
  }
}
```

### Diagnostics

Each `VerifierError` has these optional properties:

| Property | Contents |
| --- | --- |
| `idempotencyKey` | The key of the failed call. A timeout or a dropped connection does not prove that the verification failed. Give the key when you ask Verifiabl if the verification completed or was charged. It is undefined if the SDK did not start a verification call, such as for `PayloadExtractionError` or for empty or too-long text. |
| `requestId` | The `X-Request-Id` of the last attempt. Give it to Verifiabl support. A token-endpoint failure has none. |
| `retryAfterMs` | The delay that the server asked for, in milliseconds, measured when the SDK handled the response. It is undefined for a missing, invalid or non-positive header. If you queue the failure, store the time to retry, not the delay. It does not make a failure retryable. |

`VerifierTransportError` for a malformed response also has `requestId` and the HTTP `status`, but not the response body. A network failure can have neither.

## Retries

Each `VerificationRequest` has its own `idempotencyKey`. Each attempt sends it in the `Idempotency-Key` header, so Verifiabl charges a retried verification once. A new request is a new verification.

### Built-in retries

One deadline, `timeoutMs` (default 30 seconds), covers the token, the verification and the retry delays. The SDK retries a transient HTTP or network failure up to `maxRetries` times (default 2), on the token endpoint as well as the API; both count against the same limit. Set `maxRetries: 0` to stop these retries. A token-endpoint failure gives `VerifierAuthError`, as does a token request that has not finished after 10 seconds. The SDK refreshes a rejected token once for each attempt.

If a `Retry-After` or a delay goes past the deadline, the SDK does not retry. The call fails with the last response and its `retryAfterMs`, not with a timeout.

### Your own retries

`isRetryable` tells you that the same call can succeed later. It does not tell you if the previous attempt completed. Thus, retry in less than 1 hour with the same `VerificationRequest`, or with a new request that has the `idempotencyKey` of the failure.

Use the built-in retries, unless your application must schedule attempts. For your own retries, set `maxRetries: 0`, so that the attempts do not multiply. The one token refresh after a 401 still occurs.

This helper makes one more call at most. It does not shorten a long `retryAfterMs`, and one deadline covers the two calls and the delay. It sends the same request again, so the retry sends the same key:

```ts
import { setTimeout as sleep } from "node:timers/promises";
import {
  type VerificationRequest,
  type VerificationResult,
  type Verifier,
  VerifierError,
} from "@verifiabl/verifier";

async function verifyWithOneRetry(
  verifier: Verifier,
  request: VerificationRequest,
  signal?: AbortSignal,
): Promise<VerificationResult> {
  const deadline = AbortSignal.timeout(120_000);
  const combined = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
  try {
    return await verifier.verify(request, { signal: combined });
  } catch (error) {
    if (!(error instanceof VerifierError) || !error.isRetryable) {
      throw error;
    }
    const delayMs = error.retryAfterMs ?? 2_000;
    // Escalate to the caller for scheduling rather than shortening a long wait.
    if (delayMs > 60_000) {
      throw error;
    }
    // timers/promises rejects with its own AbortError; rethrow the signal's reason.
    await sleep(delayMs, undefined, { signal: combined }).catch((sleepError: unknown) => {
      throw combined.aborted ? combined.reason : sleepError;
    });
    return verifier.verify(request, { signal: combined });
  }
}
```

Put the error handling above around this helper. It does not retry a second failure. Its deadline rejects with a `TimeoutError`, as your abort rejects with its reason. Map the result outside the helper, so that a mapping failure does not cause a second verification.

To retry from a new request, such as after a restart or from a queue, save the key with your work item before the first attempt. Then pass it to the new request:

```ts
const request = new VerificationRequest(extractedPayload, { idempotencyKey: savedKey });
```

A key is valid for one payslip, for 1 hour from its first use. Do not use one key for different verifications.

## Read payloads from documents

The optional [`@verifiabl/verifier-extraction`](https://www.npmjs.com/package/@verifiabl/verifier-extraction) add-on reads the payload in a payslip PDF or image in a WebAssembly sandbox, and verifies it through any `Verifier`:

```ts
import { readFile } from "node:fs/promises";
import { verifyPdf } from "@verifiabl/verifier-extraction";

const result = await verifyPdf(verifier, await readFile("payslip.pdf"), { signal });
const verified = result.verification;
```

It verifies the metadata payload of the PDF, and reads its QR code only when there is no metadata payload. If no single payload can be read, it throws `PayloadExtractionError` and sends nothing. See its README for images, pixels, limits and the sandbox.

If you read PDFs or QR codes with your own libraries, send the metadata payload of the PDF, or the QR code text if there is no metadata payload, without change:

```ts
// metadata and qrCode come from your own PDF and QR libraries, unchanged.
// Read the QR code only when the PDF has no metadata payload.
const request = new VerificationRequest(metadata ?? qrCode);
const verified = await verifier.verify(request, { signal });
```

The metadata payload is the XMP property `payload` in the `https://verifiabl.io/ns/` namespace. `isVerifiablShaped` finds the Verifiabl codes in the other text that your QR reader returns, so that other codes do not become API calls. `areSamePayload` tells whether two codes on one document carry the same payload.

## Test with fakes

Depend on the `Verifier` interface to fake or decorate verification. It has one method, `verify(request, options)`. Results and errors have public constructors for tests. Pass the diagnostics of an error in its options:

```ts
import { VerifierErrorCodes, VerifierServiceError } from "@verifiabl/verifier";

const failure = new VerifierServiceError(503, VerifierErrorCodes.ServiceUnavailable, "Unavailable", {
  requestId: "request-1",
  retryAfterMs: 30_000,
});
```

A `VerificationResult` that you make does not verify anything. It copies its JSON inputs, so it does not share them with the caller.

## Support

Report issues at [github.com/Verifiabl/verifiabl-node](https://github.com/Verifiabl/verifiabl-node/issues). To build and test the SDK, see [DEVELOPMENT.md](https://github.com/Verifiabl/verifiabl-node/blob/main/DEVELOPMENT.md).

## License

MIT. See [LICENSE](https://github.com/Verifiabl/verifiabl-node/blob/main/LICENSE).
