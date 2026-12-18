import { z } from "zod";

function tuple<const T extends readonly string[]>(value: T): T {
  return value;
}

export const AUSTRALIAN_PAYSLIP_V2_SCHEMA = "au.payslip.v2";
export const NEW_ZEALAND_PAYSLIP_V2_SCHEMA = "nz.payslip.v2";

/** ISO 4217 codes from SIX List One (published 2026-09-17), excluding fund codes and codes with no minor unit. */
export const supportedV2Currencies = tuple([
  "AED",
  "AFN",
  "ALL",
  "AMD",
  "AOA",
  "ARS",
  "AUD",
  "AWG",
  "AZN",
  "BAM",
  "BBD",
  "BDT",
  "BHD",
  "BIF",
  "BMD",
  "BND",
  "BOB",
  "BRL",
  "BSD",
  "BTN",
  "BWP",
  "BYN",
  "BZD",
  "CAD",
  "CDF",
  "CHF",
  "CLP",
  "CNY",
  "COP",
  "CRC",
  "CUP",
  "CVE",
  "CZK",
  "DJF",
  "DKK",
  "DOP",
  "DZD",
  "EGP",
  "ERN",
  "ETB",
  "EUR",
  "FJD",
  "FKP",
  "GBP",
  "GEL",
  "GHS",
  "GIP",
  "GMD",
  "GNF",
  "GTQ",
  "GYD",
  "HKD",
  "HNL",
  "HTG",
  "HUF",
  "IDR",
  "ILS",
  "INR",
  "IQD",
  "IRR",
  "ISK",
  "JMD",
  "JOD",
  "JPY",
  "KES",
  "KGS",
  "KHR",
  "KMF",
  "KPW",
  "KRW",
  "KWD",
  "KYD",
  "KZT",
  "LAK",
  "LBP",
  "LKR",
  "LRD",
  "LSL",
  "LYD",
  "MAD",
  "MDL",
  "MGA",
  "MKD",
  "MMK",
  "MNT",
  "MOP",
  "MRU",
  "MUR",
  "MVR",
  "MWK",
  "MXN",
  "MYR",
  "MZN",
  "NAD",
  "NGN",
  "NIO",
  "NOK",
  "NPR",
  "NZD",
  "OMR",
  "PAB",
  "PEN",
  "PGK",
  "PHP",
  "PKR",
  "PLN",
  "PYG",
  "QAR",
  "RON",
  "RSD",
  "RUB",
  "RWF",
  "SAR",
  "SBD",
  "SCR",
  "SDG",
  "SEK",
  "SGD",
  "SHP",
  "SLE",
  "SOS",
  "SRD",
  "SSP",
  "STN",
  "SVC",
  "SYP",
  "SZL",
  "THB",
  "TJS",
  "TMT",
  "TND",
  "TOP",
  "TRY",
  "TTD",
  "TWD",
  "TZS",
  "UAH",
  "UGX",
  "USD",
  "UYU",
  "UZS",
  "VED",
  "VES",
  "VND",
  "VUV",
  "WST",
  "XAF",
  "XCD",
  "XCG",
  "XOF",
  "XPF",
  "YER",
  "ZAR",
  "ZMW",
  "ZWG",
]);

/** A v2 amount, rate, or quantity: a plain decimal string sent exactly as given, for example "1234.56". */
const payslipDecimalSchema = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, "must be a plain decimal string, for example 1234.56");

// The v2 wire contract preserves printed strings in non-PII fields. Integrators must
// keep employee PII out of these values; syntax validation cannot establish that.
const printedText = z.string().min(1);
const currency = z.enum(supportedV2Currencies);

// Payslips print base rates per hour, day, week, fortnight, month or year, so AU2 and NZ2
// share one period set.
const baseRatePeriods = tuple(["hour", "day", "week", "fortnight", "month", "year"]);
/** AU2 `baseRate.per` values: the period of a base rate printed apart from the earnings lines. */
export const australianBaseRatePeriods = baseRatePeriods;
/** NZ2 `baseRate.per` values: the period of a base rate printed apart from the earnings lines. */
export const newZealandBaseRatePeriods = baseRatePeriods;
const baseRateSchema = z
  .object({ amount: payslipDecimalSchema, per: z.enum(baseRatePeriods) })
  .strict();

// Payrolls keep leave in hours, days or weeks, so the unit travels with the balance.
const leaveBalanceUnits = tuple(["hours", "days", "weeks"]);
/** AU2 `leaveBalances` `unit` values. */
export const australianLeaveBalanceUnits = leaveBalanceUnits;
/** NZ2 `leaveBalances` `unit` values. */
export const newZealandLeaveBalanceUnits = leaveBalanceUnits;
/** A printed leave balance. Negative when leave is taken in advance. */
const leaveBalanceSchema = z
  .object({ amount: payslipDecimalSchema, unit: z.enum(leaveBalanceUnits) })
  .strict();

/**
 * ATO STP Phase 2 paid-leave codes. There is deliberately no family-and-domestic
 * violence category: Fair Work reg 3.48 forbids identifying FDV leave on a pay
 * slip, so it is reported as ordinary hours, another payment type or (only at
 * the employee's request) another kind of leave.
 */
export const australianPaidLeaveTypes = tuple([
  "cash_out_in_service",
  "unused_on_termination",
  "paid_parental",
  "workers_compensation",
  "ancillary_defence",
  "other_paid_leave",
]);
/** ATO STP Phase 2 allowance codes (CD/AD/LD/MD/RD/TD/KN/QN/OD). */
export const australianAllowanceTypes = tuple([
  "cents_per_km",
  "award_transport",
  "laundry",
  "overtime_meal",
  "travel",
  "tools",
  "tasks",
  "qualifications",
  "other",
]);
/** The ATO's descriptor categories for an `other` (OD) allowance. */
export const australianOtherAllowanceCategories = tuple([
  "home_office",
  "non_deductible",
  "transport_fares",
  "uniform",
  "private_vehicle",
  "general",
]);
/** Post-tax deductions. PAYG withholding is not one: it is `paygw`. */
export const australianDeductionTypes = tuple([
  "union_professional_fees",
  "workplace_giving",
  "child_support_deduction",
  "child_support_garnishee",
  "other_post_tax",
]);
export const australianSalarySacrificeTypes = tuple(["super", "other"]);
/**
 * Employer-side only: an after-tax member contribution is a deduction. `resc` excludes salary
 * sacrifice, which has its own line. `other` is an employer contribution that is not SG, RESC or
 * salary sacrifice, such as an award or agreement rate above SG.
 */
export const australianSuperContributionTypes = tuple([
  "superannuation_guarantee",
  "resc",
  "salary_sacrifice",
  "other",
]);
export const australianPayFrequencies = tuple([
  "weekly",
  "fortnightly",
  "monthly",
  "quarterly",
  "four_weekly",
  "semi_monthly",
]);
/** STP2 employment-basis codes. Independent of `engagementType`. */
export const australianEmploymentBases = tuple([
  "full_time",
  "part_time",
  "casual",
  "labour_hire",
  "voluntary_agreement",
  "death_beneficiary",
  "non_employee",
]);
export const australianEngagementTypes = tuple(["permanent", "fixed_term"]);
/**
 * STP2 lump sum types for a `lump_sum` line: A type R, A type T, B, D and E.
 * Lump sum W is `return_to_work`; lump sum U is `paid_leave` `unused_on_termination`.
 */
export const australianLumpSumTypes = tuple(["a_redundancy", "a_other", "b", "d", "e"]);
/** ATO ETP payment codes for an `etp` line: R, O, S, P, D, N, B and T. */
export const australianEtpTypes = tuple([
  "redundancy",
  "other",
  "redundancy_split",
  "other_split",
  "death_dependant",
  "death_non_dependant",
  "death_non_dependant_split",
  "death_trustee",
]);
/** STP2 reports an ETP's taxable and tax-free components separately, so each is its own `etp` line. */
export const australianEtpComponents = tuple(["taxable", "tax_free"]);
const australianPlainEarningsTypes = tuple([
  "ordinary",
  "overtime",
  "bonus_commission",
  "directors_fees",
  "return_to_work",
  // A pay code that fits no other type.
  "other",
]);
/** Known AU2 earnings discriminators, including paid leave, allowances, lump sums and ETPs. The API may add codes later. */
export const australianEarningsTypes = tuple([
  "paid_leave",
  "allowance",
  "lump_sum",
  "etp",
  ...australianPlainEarningsTypes,
]);

/**
 * Unique Superannuation Identifier, APRA products only: a fund ABN plus a
 * 3-digit product suffix, or a SPIN (e.g. STA0100AU). A bare 11-digit ABN is
 * not accepted: that is the SMSF form, and an SMSF ABN resolves publicly to a
 * fund name that often carries the member's name. Shape only, with no ABN
 * checksum: the API stores the identifier as the payslip prints it.
 */
const usiSchema = z
  .string()
  .refine((value) => !/^\d{11}$/.test(value), {
    message:
      "usi has 11 digits, so it looks like an ABN. Send a self-managed fund's contributions with no usi.",
    abort: true,
  })
  .regex(
    /^(\d{14}|[A-Z]{3}\d{4}[A-Z]{2})$/,
    "usi must be a fund ABN plus 3-digit product suffix or a SPIN",
  );

const australianEarningsFields = {
  amount: payslipDecimalSchema,
  units: payslipDecimalSchema.optional(),
  rate: payslipDecimalSchema.optional(),
  ytdAmount: payslipDecimalSchema.optional(),
};

const australianEarningsLineSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("paid_leave"),
      leaveType: z.enum(australianPaidLeaveTypes),
      ...australianEarningsFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("allowance"),
      allowanceType: z.enum(australianAllowanceTypes),
      otherCategory: z.enum(australianOtherAllowanceCategories).optional(),
      ...australianEarningsFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("lump_sum"),
      lumpSumType: z.enum(australianLumpSumTypes),
      ...australianEarningsFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("etp"),
      etpType: z.enum(australianEtpTypes),
      etpComponent: z.enum(australianEtpComponents),
      ...australianEarningsFields,
    })
    .strict(),
  ...australianPlainEarningsTypes.map((type) =>
    z.object({ type: z.literal(type), ...australianEarningsFields }).strict(),
  ),
]);

const australianPayslipV2Fields = z
  .object({
    periodStart: z.iso.date().optional(),
    periodEnd: z.iso.date(),
    paymentDate: z.iso.date(),
    currency,
    gross: payslipDecimalSchema,
    paygw: payslipDecimalSchema,
    net: payslipDecimalSchema,
    ytdGross: payslipDecimalSchema.optional(),
    ytdPaygw: payslipDecimalSchema.optional(),
    payFrequency: z.enum(australianPayFrequencies).optional(),
    employmentBasis: z.enum(australianEmploymentBases).optional(),
    engagementType: z.enum(australianEngagementTypes).optional(),
    award: printedText.optional(),
    baseRate: baseRateSchema.optional(),
    taxableGross: payslipDecimalSchema.optional(),
    stslWithholding: payslipDecimalSchema.optional(),
    earnings: z.array(australianEarningsLineSchema).optional(),
    salarySacrifice: z
      .array(
        z
          .object({
            type: z.enum(australianSalarySacrificeTypes),
            amount: payslipDecimalSchema,
            ytdAmount: payslipDecimalSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    deductions: z
      .array(
        z
          .object({
            type: z.enum(australianDeductionTypes),
            amount: payslipDecimalSchema,
            ytdAmount: payslipDecimalSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    superannuation: z
      .array(
        z
          .object({
            contributionType: z.enum(australianSuperContributionTypes),
            amount: payslipDecimalSchema,
            rate: payslipDecimalSchema.optional(),
            ytdAmount: payslipDecimalSchema.optional(),
            usi: usiSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    reimbursements: payslipDecimalSchema.optional(),
    // Closed, with no family and domestic violence key and no key for a
    // business-named leave type, which could carry it.
    leaveBalances: z
      .object({
        annual: leaveBalanceSchema.optional(),
        annualAccruedThisPeriod: leaveBalanceSchema.optional(),
        personal: leaveBalanceSchema.optional(),
        personalAccruedThisPeriod: leaveBalanceSchema.optional(),
        longService: leaveBalanceSchema.optional(),
        longServiceAccruedThisPeriod: leaveBalanceSchema.optional(),
      })
      .strict()
      .optional(),
    ytd: z
      .object({
        taxable: payslipDecimalSchema.optional(),
        super: payslipDecimalSchema.optional(),
        nonTaxable: payslipDecimalSchema.optional(),
        postTaxDeductions: payslipDecimalSchema.optional(),
        reimbursements: payslipDecimalSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

// Interfaces, not z.input/z.output aliases: TypeDoc expands an inferred alias at every use site.
export interface AustralianPayslipV2 extends z.input<typeof australianPayslipV2Fields> {}
export interface NormalizedAustralianPayslipV2 extends z.output<typeof australianPayslipV2Fields> {}

export const australianPayslipV2Schema: z.ZodType<
  NormalizedAustralianPayslipV2,
  AustralianPayslipV2
> = australianPayslipV2Fields.superRefine((value, ctx) => {
  if (value.periodStart !== undefined && value.periodEnd < value.periodStart) {
    ctx.addIssue({
      code: "custom",
      path: ["periodEnd"],
      message: "periodEnd must not be before periodStart",
    });
  }
  for (const [index, line] of (value.earnings ?? []).entries()) {
    if (line.type !== "allowance") continue;
    if (line.allowanceType === "other" && line.otherCategory === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["earnings", index, "otherCategory"],
        message: "otherCategory is required on an 'other' allowance",
      });
    } else if (line.allowanceType !== "other" && line.otherCategory !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["earnings", index, "otherCategory"],
        message: "otherCategory applies only to allowanceType 'other'",
      });
    }
  }
});

export const newZealandPaidLeaveTypes = tuple([
  "annual_holiday",
  "public_holiday",
  "alternative_holiday",
  "sick_leave",
  "bereavement_leave",
  "other_paid_leave",
]);
export const newZealandAllowanceTypes = tuple([
  "meal",
  "travel",
  "accommodation",
  "vehicle",
  "phone",
  "tools",
  "uniform",
  "on_call",
  "shift",
  "first_aid",
  "higher_duties",
  "qualification",
  "other",
]);
export const newZealandDeductionTypes = tuple([
  "union_fees",
  "payroll_donation",
  "attachment_order",
  "ir_arrears",
  "other_post_tax",
]);
const newZealandPlainEarningsTypes = tuple([
  "ordinary",
  "overtime",
  "penal_rate",
  "piece_work",
  "bonus_commission",
  "extra_pay",
  "schedular_payment",
  "directors_fees",
  "pay_as_you_go_holiday_pay",
  "leave_compensation_payment",
  "annual_holiday_cash_out",
  "alternative_holiday_cash_out",
  "holiday_pay_on_termination",
  // A pay code that fits no other type.
  "other",
]);
/** Known NZ2 earnings discriminators, including paid leave and allowances. The API may add codes later. */
export const newZealandEarningsTypes = tuple([
  "paid_leave",
  "allowance",
  ...newZealandPlainEarningsTypes,
]);

const newZealandEarningsFields = {
  amount: payslipDecimalSchema,
  units: payslipDecimalSchema.optional(),
  rate: payslipDecimalSchema.optional(),
  ytdAmount: payslipDecimalSchema.optional(),
};

const newZealandEarningsLineSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("paid_leave"),
      leaveType: z.enum(newZealandPaidLeaveTypes),
      ...newZealandEarningsFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("allowance"),
      allowanceType: z.enum(newZealandAllowanceTypes),
      ...newZealandEarningsFields,
    })
    .strict(),
  ...newZealandPlainEarningsTypes.map((type) =>
    z.object({ type: z.literal(type), ...newZealandEarningsFields }).strict(),
  ),
]);

const newZealandPayslipV2Fields = z
  .object({
    periodStart: z.iso.date().optional(),
    periodEnd: z.iso.date(),
    paymentDate: z.iso.date(),
    currency,
    gross: payslipDecimalSchema,
    paye: payslipDecimalSchema,
    net: payslipDecimalSchema,
    ytdGross: payslipDecimalSchema.optional(),
    ytdPaye: payslipDecimalSchema.optional(),
    payCycle: printedText.optional(),
    taxCode: printedText.optional(),
    employmentType: printedText.optional(),
    hoursPaid: payslipDecimalSchema.optional(),
    baseRate: baseRateSchema.optional(),
    earningsNotLiableForAcc: payslipDecimalSchema.optional(),
    earnings: z.array(newZealandEarningsLineSchema).optional(),
    employeeShareScheme: payslipDecimalSchema.optional(),
    priorPeriodGrossAdjustment: payslipDecimalSchema.optional(),
    priorPeriodPayeAdjustment: payslipDecimalSchema.optional(),
    payrollDonationTaxCredit: payslipDecimalSchema.optional(),
    studentLoan: payslipDecimalSchema.optional(),
    slcir: payslipDecimalSchema.optional(),
    slbor: payslipDecimalSchema.optional(),
    childSupport: payslipDecimalSchema.optional(),
    kiwisaverEmployeeDeduction: payslipDecimalSchema.optional(),
    kiwisaverEmployeeRate: payslipDecimalSchema.optional(),
    kiwisaverEmployerContribution: payslipDecimalSchema.optional(),
    esct: payslipDecimalSchema.optional(),
    deductions: z
      .array(
        z
          .object({
            type: z.enum(newZealandDeductionTypes),
            amount: payslipDecimalSchema,
            ytdAmount: payslipDecimalSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    // Tax-free allowances that do not repay an expense. Not part of gross, which is taxable.
    nonTaxableAllowances: z
      .array(
        z
          .object({
            allowanceType: z.enum(newZealandAllowanceTypes),
            amount: payslipDecimalSchema,
            ytdAmount: payslipDecimalSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    reimbursements: payslipDecimalSchema.optional(),
    leaveBalances: z
      .object({
        annual: leaveBalanceSchema.optional(),
        annualAccruedThisPeriod: leaveBalanceSchema.optional(),
        sick: leaveBalanceSchema.optional(),
        sickAccruedThisPeriod: leaveBalanceSchema.optional(),
        alternative: leaveBalanceSchema.optional(),
      })
      .strict()
      .optional(),
    ytd: z
      .object({
        studentLoan: payslipDecimalSchema.optional(),
        kiwisaverEmployee: payslipDecimalSchema.optional(),
        kiwisaverEmployer: payslipDecimalSchema.optional(),
        childSupport: payslipDecimalSchema.optional(),
        nonTaxable: payslipDecimalSchema.optional(),
        postTaxDeductions: payslipDecimalSchema.optional(),
        reimbursements: payslipDecimalSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface NewZealandPayslipV2 extends z.input<typeof newZealandPayslipV2Fields> {}
export interface NormalizedNewZealandPayslipV2 extends z.output<typeof newZealandPayslipV2Fields> {}

export const newZealandPayslipV2Schema: z.ZodType<
  NormalizedNewZealandPayslipV2,
  NewZealandPayslipV2
> = newZealandPayslipV2Fields.superRefine((value, ctx) => {
  if (value.periodStart !== undefined && value.periodEnd < value.periodStart) {
    ctx.addIssue({
      code: "custom",
      path: ["periodEnd"],
      message: "periodEnd must not be before periodStart",
    });
  }
});

function when<T>(value: T | undefined, key: string): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

function defined(values: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

export function australianPayslipV2ToWire(
  data: NormalizedAustralianPayslipV2,
): Record<string, unknown> {
  return {
    ...when(data.periodStart, "period_start"),
    period_end: data.periodEnd,
    payment_date: data.paymentDate,
    currency: data.currency,
    ...defined({
      gross: data.gross,
      paygw: data.paygw,
      net: data.net,
      ytd_gross: data.ytdGross,
      ytd_paygw: data.ytdPaygw,
      taxable_gross: data.taxableGross,
      stsl_withholding: data.stslWithholding,
      reimbursements: data.reimbursements,
    }),
    ...when(data.payFrequency, "pay_frequency"),
    ...when(data.employmentBasis, "employment_basis"),
    ...when(data.engagementType, "engagement_type"),
    ...when(data.award, "award"),
    ...when(data.baseRate, "base_rate"),
    ...(data.earnings === undefined
      ? {}
      : {
          earnings: data.earnings.map((line) => ({
            type: line.type,
            ...(line.type === "paid_leave" ? { leave_type: line.leaveType } : {}),
            ...(line.type === "allowance"
              ? {
                  allowance_type: line.allowanceType,
                  ...when(line.otherCategory, "other_category"),
                }
              : {}),
            ...(line.type === "lump_sum" ? { lump_sum_type: line.lumpSumType } : {}),
            ...(line.type === "etp"
              ? { etp_type: line.etpType, etp_component: line.etpComponent }
              : {}),
            amount: line.amount,
            ...defined({ units: line.units, rate: line.rate, ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.salarySacrifice === undefined
      ? {}
      : {
          salary_sacrifice: data.salarySacrifice.map((line) => ({
            type: line.type,
            amount: line.amount,
            ...defined({ ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.deductions === undefined
      ? {}
      : {
          deductions: data.deductions.map((line) => ({
            type: line.type,
            amount: line.amount,
            ...defined({ ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.superannuation === undefined
      ? {}
      : {
          superannuation: data.superannuation.map((line) => ({
            contribution_type: line.contributionType,
            amount: line.amount,
            ...defined({ rate: line.rate, ytd_amount: line.ytdAmount }),
            ...when(line.usi, "usi"),
          })),
        }),
    ...(data.leaveBalances === undefined
      ? {}
      : {
          leave_balances: {
            ...when(data.leaveBalances.annual, "annual"),
            ...when(data.leaveBalances.annualAccruedThisPeriod, "annual_accrued_this_period"),
            ...when(data.leaveBalances.personal, "personal"),
            ...when(data.leaveBalances.personalAccruedThisPeriod, "personal_accrued_this_period"),
            ...when(data.leaveBalances.longService, "long_service"),
            ...when(
              data.leaveBalances.longServiceAccruedThisPeriod,
              "long_service_accrued_this_period",
            ),
          },
        }),
    ...(data.ytd === undefined
      ? {}
      : {
          ytd: defined({
            taxable: data.ytd.taxable,
            super: data.ytd.super,
            non_taxable: data.ytd.nonTaxable,
            post_tax_deductions: data.ytd.postTaxDeductions,
            reimbursements: data.ytd.reimbursements,
          }),
        }),
  };
}

export function newZealandPayslipV2ToWire(
  data: NormalizedNewZealandPayslipV2,
): Record<string, unknown> {
  const balance = (value: { amount: string; unit: string }) => ({
    amount: value.amount,
    unit: value.unit,
  });
  return {
    ...when(data.periodStart, "period_start"),
    period_end: data.periodEnd,
    payment_date: data.paymentDate,
    currency: data.currency,
    ...defined({
      gross: data.gross,
      paye: data.paye,
      net: data.net,
      ytd_gross: data.ytdGross,
      ytd_paye: data.ytdPaye,
      hours_paid: data.hoursPaid,
      earnings_not_liable_for_acc: data.earningsNotLiableForAcc,
      employee_share_scheme: data.employeeShareScheme,
      prior_period_gross_adjustment: data.priorPeriodGrossAdjustment,
      prior_period_paye_adjustment: data.priorPeriodPayeAdjustment,
      payroll_donation_tax_credit: data.payrollDonationTaxCredit,
      student_loan: data.studentLoan,
      slcir: data.slcir,
      slbor: data.slbor,
      child_support: data.childSupport,
      kiwisaver_employee_deduction: data.kiwisaverEmployeeDeduction,
      kiwisaver_employee_rate: data.kiwisaverEmployeeRate,
      kiwisaver_employer_contribution: data.kiwisaverEmployerContribution,
      esct: data.esct,
      reimbursements: data.reimbursements,
    }),
    ...when(data.payCycle, "pay_cycle"),
    ...when(data.taxCode, "tax_code"),
    ...when(data.employmentType, "employment_type"),
    ...when(data.baseRate, "base_rate"),
    ...(data.earnings === undefined
      ? {}
      : {
          earnings: data.earnings.map((line) => ({
            type: line.type,
            ...(line.type === "paid_leave" ? { leave_type: line.leaveType } : {}),
            ...(line.type === "allowance" ? { allowance_type: line.allowanceType } : {}),
            amount: line.amount,
            ...defined({ units: line.units, rate: line.rate, ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.deductions === undefined
      ? {}
      : {
          deductions: data.deductions.map((line) => ({
            type: line.type,
            amount: line.amount,
            ...defined({ ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.nonTaxableAllowances === undefined
      ? {}
      : {
          non_taxable_allowances: data.nonTaxableAllowances.map((line) => ({
            allowance_type: line.allowanceType,
            amount: line.amount,
            ...defined({ ytd_amount: line.ytdAmount }),
          })),
        }),
    ...(data.leaveBalances === undefined
      ? {}
      : {
          leave_balances: {
            ...when(data.leaveBalances.annual && balance(data.leaveBalances.annual), "annual"),
            ...when(
              data.leaveBalances.annualAccruedThisPeriod &&
                balance(data.leaveBalances.annualAccruedThisPeriod),
              "annual_accrued_this_period",
            ),
            ...when(data.leaveBalances.sick && balance(data.leaveBalances.sick), "sick"),
            ...when(
              data.leaveBalances.sickAccruedThisPeriod &&
                balance(data.leaveBalances.sickAccruedThisPeriod),
              "sick_accrued_this_period",
            ),
            ...when(
              data.leaveBalances.alternative && balance(data.leaveBalances.alternative),
              "alternative",
            ),
          },
        }),
    ...(data.ytd === undefined
      ? {}
      : {
          ytd: defined({
            student_loan: data.ytd.studentLoan,
            kiwisaver_employee: data.ytd.kiwisaverEmployee,
            kiwisaver_employer: data.ytd.kiwisaverEmployer,
            child_support: data.ytd.childSupport,
            non_taxable: data.ytd.nonTaxable,
            post_tax_deductions: data.ytd.postTaxDeductions,
            reimbursements: data.ytd.reimbursements,
          }),
        }),
  };
}
