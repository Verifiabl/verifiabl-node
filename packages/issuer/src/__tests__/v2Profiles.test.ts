import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JURISDICTION_PII_MAX_BYTES } from "../generated/jurisdictionPiiProfiles.js";
import {
  australianEtpComponents,
  australianEtpTypes,
  australianLumpSumTypes,
  australianPayslipV2Schema,
  newZealandPayslipV2Schema,
  supportedV2Currencies,
} from "../payslipV2.js";
import {
  AUSTRALIAN_PII_FIELD_ORDER,
  AUSTRALIAN_PII_TEXT_PROFILE_ID,
  type AustralianPiiFields,
  formatAustralianPii,
  formatNewZealandPii,
  NEW_ZEALAND_PII_FIELD_ORDER,
  NEW_ZEALAND_PII_TEXT_PROFILE_ID,
  type NewZealandPiiFields,
  PiiValidationError,
} from "../pii.js";
import {
  registerNonPiiBatchToWire,
  registerNonPiiRequestSchema,
  registrationToWire,
} from "../types.js";

const metadata = {
  iv: new Uint8Array(12),
  tag: new Uint8Array(16),
};

describe("AU2 and NZ2 encrypted PII", () => {
  it("formats AU2 in its permanent order and prefers the ABN", () => {
    expect(
      formatAustralianPii({
        employeeName: "Taylor Nguyen",
        position: "Payroll Officer",
        department: "Finance",
        employerName: "Example Software Pty Ltd",
        employerAbn: "12 345 678 901",
        bsb: "062-000",
        accountNumber: "****5678",
        accountName: "T Nguyen",
        address: {
          lines: ["12 Example St"],
          suburb: "Sydney",
          stateOrTerritory: "NSW",
          postcode: "2000",
        },
      }),
    ).toBe(
      "AU2|Taylor Nguyen|Payroll Officer|Finance|12 345 678 901|062-000|****5678|T Nguyen|" +
        "12 Example St, Sydney NSW 2000",
    );
    expect(formatAustralianPii({ employerName: "Example Software Pty Ltd" })).toBe(
      "AU2||||Example Software Pty Ltd||||",
    );
  });

  it("formats NZ2 in its permanent order", () => {
    expect(
      formatNewZealandPii({
        employeeName: "Taylor Nguyen",
        irdNumber: "***-***-789",
        position: "Payroll Officer",
        department: "Finance",
        employerName: "Example Software Limited",
        accountNumber: "**-****-****5678-**",
        accountName: "T Nguyen",
        address: {
          lines: ["12 Example Street"],
          suburb: "Te Aro",
          city: "Wellington",
          postcode: "6011",
        },
      }),
    ).toBe(
      "NZ2|Taylor Nguyen|***-***-789|Payroll Officer|Finance|Example Software Limited|**-****-****5678-**|" +
        "T Nguyen|12 Example Street, Te Aro, Wellington 6011",
    );
  });

  it("preserves all positions and enforces the full payload limit", () => {
    expect(formatAustralianPii({})).toBe("AU2||||||||");
    expect(formatNewZealandPii({})).toBe("NZ2||||||||");
    const boundary = formatAustralianPii({ employeeName: "a".repeat(1013) });
    expect(Buffer.byteLength(boundary, "utf8")).toBe(JURISDICTION_PII_MAX_BYTES);
    expect(() => formatAustralianPii({ employeeName: "a".repeat(1014) })).toThrow(RangeError);
  });

  it("publishes the finalized profile metadata", () => {
    expect(AUSTRALIAN_PII_TEXT_PROFILE_ID).toBe("io.verifiabl.au2-pii-text.v1");
    expect(NEW_ZEALAND_PII_TEXT_PROFILE_ID).toBe("io.verifiabl.nz2-pii-text.v1");
    expect(AUSTRALIAN_PII_FIELD_ORDER).toEqual([
      "employeeName",
      "position",
      "department",
      "employerIdentity",
      "bsb",
      "accountNumber",
      "accountName",
      "address",
    ]);
    expect(NEW_ZEALAND_PII_FIELD_ORDER).toEqual([
      "employeeName",
      "irdNumber",
      "position",
      "department",
      "employerName",
      "accountNumber",
      "accountName",
      "address",
    ]);
  });
});

type ProfileInput =
  | { profile: "AU2"; fields: AustralianPiiFields }
  | { profile: "NZ2"; fields: NewZealandPiiFields };

interface JurisdictionPiiVectors {
  valid: (ProfileInput & { id: string; plaintext: string; plaintextUtf8Hex: string })[];
  invalid: (ProfileInput & { id: string; expectedError: "invalid-text" | "payload-too-large" })[];
}

const jurisdictionVectors: JurisdictionPiiVectors = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "fixtures",
      "jurisdiction-pii-profile-vectors-v1.json",
    ),
    "utf8",
  ),
);

function formatProfile(input: ProfileInput): string {
  return input.profile === "AU2"
    ? formatAustralianPii(input.fields)
    : formatNewZealandPii(input.fields);
}

describe("AU2 and NZ2 conformance vectors", () => {
  it.each(jurisdictionVectors.valid)("formats $id byte for byte", (vector) => {
    const plaintext = formatProfile(vector);
    expect(plaintext).toBe(vector.plaintext);
    expect(Buffer.from(plaintext, "utf8").toString("hex")).toBe(vector.plaintextUtf8Hex);
  });

  it.each(jurisdictionVectors.invalid)("rejects $id", (vector) => {
    expect(() => formatProfile(vector)).toThrow(
      vector.expectedError === "payload-too-large" ? RangeError : PiiValidationError,
    );
  });
});

describe("AU2 and NZ2 registration", () => {
  const minimalAu = {
    periodEnd: "2026-05-31",
    paymentDate: "2026-06-04",
    currency: "AUD",
    gross: "1",
    paygw: "2",
    net: "3",
  } as const;

  it("sends decimal strings exactly as given", () => {
    for (const value of [
      "1234",
      "1234.56",
      "47.3684",
      "-123.45",
      "0.00",
      "1.50",
      "1.5",
      "0.10000000000000000001",
    ]) {
      expect(australianPayslipV2Schema.parse({ ...minimalAu, gross: value }).gross).toBe(value);
    }
  });

  it("rejects numbers outside the decimal grammar without echoing the value", () => {
    for (const value of [
      "",
      "1e3",
      "+1",
      "1,234.56",
      "$1234.56",
      "(123.45)",
      "1.",
      ".5",
      " 1",
      "1\n",
      "١٢",
    ]) {
      const result = australianPayslipV2Schema.safeParse({ ...minimalAu, gross: value });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["gross"]);
    }
    const leaked = australianPayslipV2Schema.safeParse({ ...minimalAu, gross: "SECRET-8125" });
    expect(JSON.stringify(leaked.error?.issues)).not.toContain("SECRET");
    for (const value of [1234.56, { value: "1234.56" }, null]) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, gross: value }).success).toBe(
        false,
      );
    }
  });

  it("requires a supported ISO 4217 currency", () => {
    const { currency: _, ...withoutCurrency } = minimalAu;
    expect(australianPayslipV2Schema.safeParse(withoutCurrency).success).toBe(false);
    expect(
      newZealandPayslipV2Schema.safeParse({
        periodEnd: "2026-05-31",
        paymentDate: "2026-06-04",
        gross: "1",
        paye: "2",
        net: "3",
      }).success,
    ).toBe(false);
    for (const currency of ["JPY", "BHD", "XAF", "XOF", "XCD", "XPF", "ZWG"]) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, currency }).success).toBe(true);
    }
    for (const currency of ["aud", "AU", "ZWL", "XYZ", "XTS", "XXX", "XAU", "CLF"]) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, currency }).success).toBe(false);
    }
  });

  it("accepts an 'other' earnings line for a pay code that fits no type", () => {
    const other = { type: "other", amount: "200.00", ytdAmount: "600.00" } as const;
    expect(australianPayslipV2Schema.safeParse({ ...minimalAu, earnings: [other] }).success).toBe(
      true,
    );
    expect(
      newZealandPayslipV2Schema.safeParse({
        periodEnd: "2026-05-31",
        paymentDate: "2026-06-04",
        currency: "NZD",
        gross: "1",
        paye: "2",
        net: "3",
        earnings: [other],
      }).success,
    ).toBe(true);
  });

  it("requires a lump sum type on lump_sum and an ETP type and component on etp", () => {
    const parse = (line: Record<string, string>) =>
      australianPayslipV2Schema.safeParse({ ...minimalAu, earnings: [line] });
    for (const lumpSumType of australianLumpSumTypes) {
      expect(parse({ type: "lump_sum", lumpSumType, amount: "100.00" }).success).toBe(true);
    }
    for (const etpType of australianEtpTypes) {
      for (const etpComponent of australianEtpComponents) {
        expect(
          parse({ type: "etp", etpType, etpComponent, amount: "100.00", ytdAmount: "100.00" })
            .success,
        ).toBe(true);
      }
    }
    for (const line of [
      { type: "lump_sum", amount: "100.00" },
      { type: "etp", etpComponent: "taxable", amount: "100.00" },
      { type: "etp", etpType: "redundancy", amount: "100.00" },
      { type: "etp", etpType: "redundancy", etpComponent: "tax-free", amount: "100.00" },
      { type: "lump_sum", lumpSumType: "w", amount: "100.00" },
      { type: "etp", etpType: "a_redundancy", etpComponent: "taxable", amount: "100.00" },
      { type: "lump_sum", etpType: "redundancy", amount: "100.00" },
      { type: "lump_sum", lumpSumType: "b", etpComponent: "taxable", amount: "100.00" },
      {
        type: "etp",
        etpType: "redundancy",
        etpComponent: "taxable",
        lumpSumType: "a_redundancy",
        amount: "100.00",
      },
      { type: "ordinary", lumpSumType: "a_redundancy", amount: "100.00" },
      { type: "return_to_work", etpType: "redundancy", amount: "100.00" },
      { type: "ordinary", etpComponent: "tax_free", amount: "100.00" },
    ]) {
      expect(parse(line).success).toBe(false);
    }
    expect(
      newZealandPayslipV2Schema.safeParse({
        periodEnd: "2026-05-31",
        paymentDate: "2026-06-04",
        currency: "NZD",
        gross: "1",
        paye: "2",
        net: "3",
        earnings: [{ type: "etp", etpType: "redundancy", etpComponent: "taxable", amount: "1" }],
      }).success,
    ).toBe(false);
  });

  it("maps lump sum and ETP types to their wire fields", () => {
    const body = registrationToWire({
      schema: "au.payslip.v2",
      issuedAt: "2026-06-11T00:00:00Z",
      payslipNonPii: {
        ...minimalAu,
        earnings: [
          { type: "lump_sum", lumpSumType: "e", amount: "500.00", ytdAmount: "500.00" },
          { type: "etp", etpType: "death_trustee", etpComponent: "tax_free", amount: "9000.00" },
        ],
      },
      encryptionMetadata: metadata,
    });
    expect((body.payslip_non_pii as { earnings: unknown }).earnings).toEqual([
      { type: "lump_sum", lump_sum_type: "e", amount: "500.00", ytd_amount: "500.00" },
      { type: "etp", etp_type: "death_trustee", etp_component: "tax_free", amount: "9000.00" },
    ]);
  });

  it("accepts four-weekly and semi-monthly AU2 pay frequencies", () => {
    for (const payFrequency of ["four_weekly", "semi_monthly"] as const) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, payFrequency }).success).toBe(
        true,
      );
    }
    expect(
      australianPayslipV2Schema.safeParse({ ...minimalAu, payFrequency: "half_monthly" }).success,
    ).toBe(false);
  });

  it("accepts an other employer super contribution in AU2", () => {
    for (const contributionType of [
      "superannuation_guarantee",
      "resc",
      "salary_sacrifice",
      "other",
    ]) {
      const superannuation = [{ contributionType, amount: "120.00" }];
      expect(
        australianPayslipV2Schema.safeParse({ ...minimalAu, superannuation }).success,
        contributionType,
      ).toBe(true);
    }
    const superannuation = [{ contributionType: "employee_voluntary", amount: "120.00" }];
    expect(australianPayslipV2Schema.safeParse({ ...minimalAu, superannuation }).success).toBe(
      false,
    );
  });

  it("accepts every base rate period in AU2 and NZ2", () => {
    const minimalNz = {
      periodEnd: "2026-05-31",
      paymentDate: "2026-06-04",
      currency: "NZD",
      gross: "1",
      paye: "2",
      net: "3",
    } as const;
    for (const per of ["hour", "day", "week", "fortnight", "month", "year"]) {
      const baseRate = { amount: "450.00", per };
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, baseRate }).success, per).toBe(
        true,
      );
      expect(newZealandPayslipV2Schema.safeParse({ ...minimalNz, baseRate }).success, per).toBe(
        true,
      );
    }
    for (const baseRate of [
      { amount: "450.00", per: "fixed" },
      { amount: "450.00", per: "Per Day" },
      { amount: "450.00" },
      "450.00",
    ]) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, baseRate }).success).toBe(false);
      expect(newZealandPayslipV2Schema.safeParse({ ...minimalNz, baseRate }).success).toBe(false);
    }
  });

  it("accepts AU2 leave balances only under the closed keys and units", () => {
    for (const unit of ["hours", "days", "weeks"]) {
      const leaveBalances = { longService: { amount: "-1.5", unit } };
      expect(
        australianPayslipV2Schema.safeParse({ ...minimalAu, leaveBalances }).success,
        unit,
      ).toBe(true);
    }
    for (const leaveBalances of [
      { familyAndDomesticViolence: { amount: "10", unit: "days" } },
      { study: { amount: "10", unit: "days" } },
      { annual: { amount: "10", unit: "months" } },
      { annual: { amount: "10" } },
      { annual: { amount: 10, unit: "days" } },
    ]) {
      expect(australianPayslipV2Schema.safeParse({ ...minimalAu, leaveBalances }).success).toBe(
        false,
      );
    }
  });

  it("maps AU2 without a period start", () => {
    expect(
      registrationToWire({
        schema: "au.payslip.v2",
        issuedAt: "2026-06-11T00:00:00Z",
        payslipNonPii: {
          periodEnd: "2026-05-31",
          paymentDate: "2026-06-04",
          currency: "AUD",
          gross: "8125",
          paygw: "2030.00",
          net: "6095.00",
          baseRate: { amount: "47.3684", per: "hour" },
          earnings: [{ type: "ordinary", units: "-76.00", rate: "47.3684", amount: "3600.00" }],
        },
        encryptionMetadata: metadata,
      }),
    ).toMatchObject({
      schema: "au.payslip.v2",
      payslip_non_pii: {
        period_end: "2026-05-31",
        payment_date: "2026-06-04",
        currency: "AUD",
        gross: "8125",
        paygw: "2030.00",
        net: "6095.00",
        base_rate: { amount: "47.3684", per: "hour" },
        earnings: [{ type: "ordinary", units: "-76.00", rate: "47.3684", amount: "3600.00" }],
      },
    });
    expect(
      registrationToWire({
        schema: "au.payslip.v2",
        issuedAt: "2026-06-11T00:00:00Z",
        payslipNonPii: { ...minimalAu, gross: "0", paygw: "0", net: "0" },
        encryptionMetadata: metadata,
      }),
    ).not.toHaveProperty("payslip_non_pii.period_start");
  });

  it("maps NZ2 descriptive and statutory fields", () => {
    expect(
      registrationToWire({
        schema: "nz.payslip.v2",
        issuedAt: "2026-06-11T00:00:00Z",
        payslipNonPii: {
          periodEnd: "2026-05-31",
          paymentDate: "2026-06-04",
          currency: "NZD",
          gross: "6000.00",
          paye: "1500.00",
          net: "4500.00",
          taxCode: "M SL",
          studentLoan: "-25.00",
          leaveBalances: { annual: { amount: "76.5", unit: "hours" } },
        },
        encryptionMetadata: metadata,
      }),
    ).toMatchObject({
      payslip_non_pii: {
        currency: "NZD",
        tax_code: "M SL",
        student_loan: "-25.00",
        leave_balances: { annual: { amount: "76.5", unit: "hours" } },
      },
    });
  });

  it("selects the non-PII contract by schema, not by PII marker", () => {
    const request = {
      schema: "au.payslip.v2" as const,
      issuedAt: "2026-06-11T00:00:00Z",
      payslipNonPii: minimalAu,
      encryptionMetadata: metadata,
    };
    expect(registrationToWire(request)).toMatchObject({ schema: "au.payslip.v2" });
    expect(
      registerNonPiiBatchToWire({
        records: [{ ...request, verifiablReference: "AbCdEfGhIjKlMnOpQrStUv" }],
      }),
    ).toMatchObject({ records: [{ schema: "au.payslip.v2" }] });
    expect(
      registerNonPiiRequestSchema.safeParse({ ...request, schema: "nz.payslip.v2" }).success,
    ).toBe(false);
  });

  it("publishes the payable ISO 4217 currency list", () => {
    expect(supportedV2Currencies).toHaveLength(155);
    expect(new Set(supportedV2Currencies).size).toBe(155);
    expect(supportedV2Currencies).toEqual([...supportedV2Currencies].sort());
    expect(supportedV2Currencies).toEqual(expect.arrayContaining(["AUD", "NZD", "JPY"]));
  });

  it("checks a USI's shape, not the ABN checksum, and names an 11-digit value", () => {
    const withUsi = (usi: string) =>
      australianPayslipV2Schema.safeParse({
        ...minimalAu,
        superannuation: [
          { contributionType: "superannuation_guarantee" as const, amount: "0", usi },
        ],
      });

    expect(withUsi("60905115063001").success).toBe(true);
    expect(withUsi("12345678901001").success).toBe(true);

    const abn = withUsi("60905115063");
    expect(abn.error?.issues.map((issue) => issue.message)).toEqual([
      "usi has 11 digits, so it looks like an ABN. Send a self-managed fund's contributions with no usi.",
    ]);
    expect(JSON.stringify(abn.error?.issues)).not.toContain("60905115063");

    expect(withUsi("TAYLORNGUYEN").error?.issues.map((issue) => issue.message)).toEqual([
      "usi must be a fund ABN plus 3-digit product suffix or a SPIN",
    ]);
  });

  it("maps both v2 schemas in batch requests", () => {
    const records = [
      {
        schema: "au.payslip.v2" as const,
        issuedAt: "2026-06-11T00:00:00Z",
        verifiablReference: "AbCdEfGhIjKlMnOpQrStUv",
        payslipNonPii: minimalAu,
        encryptionMetadata: metadata,
      },
      {
        schema: "nz.payslip.v2" as const,
        issuedAt: "2026-06-11T00:00:00Z",
        verifiablReference: "ZbCdEfGhIjKlMnOpQrStUv",
        payslipNonPii: {
          periodEnd: "2026-05-31",
          paymentDate: "2026-06-04",
          currency: "NZD" as const,
          gross: "1",
          paye: "2",
          net: "3",
        },
        encryptionMetadata: metadata,
      },
    ];

    expect(registerNonPiiBatchToWire({ records })).toMatchObject({
      records: [
        { schema: "au.payslip.v2", payslip_non_pii: { gross: "1" } },
        { schema: "nz.payslip.v2", payslip_non_pii: { paye: "2" } },
      ],
    });
  });
});
