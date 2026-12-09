import {
  type AustralianPayslipV2,
  createBarcodeSvg,
  type NewZealandPayslipV2,
  prepareAustralianV2Payslip,
  prepareNewZealandV2Payslip,
  type VerifiablClient,
} from "@verifiabl/issuer";

export const AUSTRALIAN_PAYSLIP: AustralianPayslipV2 = {
  periodStart: "2026-03-21",
  periodEnd: "2026-04-03",
  paymentDate: "2026-04-04",
  currency: "AUD",
  payFrequency: "fortnightly",
  employmentBasis: "full_time",
  gross: "4153.85",
  taxableGross: "3953.85",
  paygw: "911.00",
  net: "3077.35",
  earnings: [
    { type: "ordinary", amount: "3738.43" },
    {
      type: "paid_leave",
      leaveType: "other_paid_leave",
      units: "7.6",
      rate: "54.66",
      amount: "415.42",
    },
  ],
  salarySacrifice: [{ type: "super", amount: "200.00" }],
  deductions: [{ type: "other_post_tax", amount: "45.50" }],
  superannuation: [
    { contributionType: "superannuation_guarantee", amount: "498.46", rate: "12" },
    { contributionType: "salary_sacrifice", amount: "200.00" },
  ],
  reimbursements: "80.00",
  ytdGross: "83077.00",
  ytdPaygw: "18220.00",
};

export const NEW_ZEALAND_PAYSLIP: NewZealandPayslipV2 = {
  periodStart: "2026-04-06",
  periodEnd: "2026-04-19",
  paymentDate: "2026-04-22",
  currency: "NZD",
  payCycle: "Fortnightly",
  taxCode: "M SL",
  employmentType: "Permanent",
  hoursPaid: "80",
  gross: "3000.00",
  paye: "660.00",
  net: "2135.00",
  earnings: [
    { type: "ordinary", units: "76", rate: "37.50", amount: "2850.00" },
    { type: "overtime", units: "4", rate: "37.50", amount: "150.00" },
  ],
  studentLoan: "100.00",
  kiwisaverEmployeeDeduction: "105.00",
  kiwisaverEmployeeRate: "3.5",
  kiwisaverEmployerContribution: "105.00",
  esct: "18.37",
  leaveBalances: {
    annual: { amount: "4", unit: "weeks" },
    sick: { amount: "10", unit: "days" },
  },
  ytdGross: "3000.00",
  ytdPaye: "660.00",
};

/** Example: prepare once, persist registration and ciphertext, then register. */
export async function issuePreparedV2(client: VerifiablClient, key: Buffer) {
  const issuedAt = new Date().toISOString();
  const au = prepareAustralianV2Payslip({
    pii: { employeeName: "Example Employee", employerName: "Example Software Pty Ltd" },
    payslipNonPii: AUSTRALIAN_PAYSLIP,
    issuedAt,
    key,
  });
  // Atomically persist au.registration and
  // au.barcodeParts(au.verifiablReference).encryptedPii before sending.
  // After a restart, resend the *same* registration and render with the saved ciphertext.
  const result = await client.registerNonPii(au.registration);
  const svg = createBarcodeSvg(au.barcodeParts(result.verifiablReference), {
    environment: "sandbox",
  });

  const nz = prepareNewZealandV2Payslip({
    pii: { employeeName: "Example Employee", employerName: "Example Software Limited" },
    payslipNonPii: NEW_ZEALAND_PAYSLIP,
    issuedAt,
    key,
  });
  // API-managed issuance does not send nz.verifiablReference; the server allocates one.
  // Do not automatically replay an ambiguous API-managed failure.
  const apiManaged = await client.registerAndBuildBarcode(nz.apiManagedRegistration);
  // For pay runs instead: client.registerNonPiiBatch({ records: [
  //   { ...au.registration, verifiablReference: au.verifiablReference, externalId: "PAY-1" },
  // ] }); pair each result with its own prepared.barcodeParts(result.verifiablReference).
  return { svg, apiManaged };
}
