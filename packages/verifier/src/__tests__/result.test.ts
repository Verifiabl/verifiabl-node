import { type JsonObject, VerificationResult } from "../result.js";

const REFERENCE = "n5waC35dPCoRtMXW5_gJqw";

function init(overrides: Partial<ConstructorParameters<typeof VerificationResult>[0]> = {}) {
  return {
    verifiablReference: REFERENCE,
    schema: "au.payslip.v2",
    payslip: { schema: "au.payslip.v2", payslip_non_pii: { gross: "3000.00" } } as JsonObject,
    employee: { employee_name: "Taylor Nguyen" } as JsonObject,
    decryptedAt: new Date("2026-06-09T09:10:11Z"),
    ...overrides,
  };
}

describe("VerificationResult", () => {
  it("copies its inputs, so it does not share them with the caller", () => {
    const values = init();

    const result = new VerificationResult(values);
    (values.payslip.payslip_non_pii as JsonObject).gross = "1.00";
    values.employee.employee_name = "changed";
    values.decryptedAt.setUTCFullYear(2000);

    expect(result.payslip).toEqual({
      schema: "au.payslip.v2",
      payslip_non_pii: { gross: "3000.00" },
    });
    expect(result.employee).toEqual({ employee_name: "Taylor Nguyen" });
    expect(result.decryptedAt.toISOString()).toBe("2026-06-09T09:10:11.000Z");
    expect(result.requestId).toBeUndefined();
    expect(result.idempotencyKey).toBeUndefined();
  });

  it("keeps its diagnostics", () => {
    const result = new VerificationResult(
      init({ requestId: "request-1", idempotencyKey: "5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80" }),
    );

    expect(result.requestId).toBe("request-1");
    expect(result.idempotencyKey).toBe("5f0c2a7e-8d4b-4c19-9e3a-7b6d1f2c4e80");
  });

  it("reports an unknown schema when there is none", () => {
    expect(String(new VerificationResult(init({ schema: undefined })))).toContain(
      "schema: unknown",
    );
  });

  it.each([
    init({ verifiablReference: " " }),
    init({ payslip: [] as never }),
    init({ employee: null as never }),
    init({ employee: new Map() as never }),
    init({ decryptedAt: new Date(Number.NaN) }),
    init({ decryptedAt: "2026-06-09" as never }),
  ])("rejects invalid values", (values) => {
    expect(() => new VerificationResult(values)).toThrow(TypeError);
  });
});
