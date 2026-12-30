import crypto from "node:crypto";

// NPSI Funding: pure rules shared by the service, the controller and the tests (no database, no network).

export const FUNDING_AMOUNTS = [500, 1000] as const;
export type PaymentStatus = "CREATED" | "PAID" | "FAILED" | "ABANDONED" | "REFUNDED" | "PARTIALLY_REFUNDED";
export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED" | "NOT_REQUIRED";
export type PaymentKind = "PAYMENT" | "REFUND" | "REVERSAL";
export type Eligibility = "CORE_TEAM" | "ALL_MEMBERS";

// An unpaid order is kept for this long: opening the checkout again within it reuses the order (same amount).
export const ORDER_REUSE_MS = 30 * 60 * 1000;
// How far back a member may pay a missed month (the current and the previous calendar year).
export const ARREARS_YEARS = 1;

export interface Period {
  year: number;
  month: number;
}

// The month in India (IST, UTC+5:30), whatever the server's time zone.
export const indiaPeriod = (now: Date = new Date()): Period => {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth() + 1 };
};

export const periodKey = ({ year, month }: Period): string => `${year}-${String(month).padStart(2, "0")}`;
export const periodIndex = ({ year, month }: Period): number => year * 12 + (month - 1);

// The month a member may pay for: not in the future, and not before January of the previous year.
export const periodAllowed = (period: Period, now: Period): boolean =>
  Number.isInteger(period.year) &&
  Number.isInteger(period.month) &&
  period.month >= 1 &&
  period.month <= 12 &&
  periodIndex(period) <= periodIndex(now) &&
  period.year >= now.year - ARREARS_YEARS;

// One open / paid-and-pending / approved contribution per member per month.
export const activeKeyOf = (userId: string, period: Period): string => `${userId}:${periodKey(period)}`;

// A payment counts for its month (holds the month's slot) while open, paid and pending, or approved; a failed,
// abandoned, rejected or fully refunded one frees the month for a new payment.
export const holdsMonth = (paymentStatus: string, approvalStatus: string): boolean =>
  ["CREATED", "PAID", "PARTIALLY_REFUNDED"].includes(paymentStatus) && ["PENDING", "APPROVED"].includes(approvalStatus);

export const newReference = (prefix = "NPSF"): string => `${prefix}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

const hmacHex = (secret: string, payload: string | Buffer): string => crypto.createHmac("sha256", secret).update(payload).digest("hex");
const sameHex = (a: string, b: string): boolean => {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};

// Razorpay Checkout's answer: signature = HMAC-SHA256(order_id + "|" + payment_id, key secret).
export const checkoutSignature = (orderId: string, paymentId: string, secret: string): string => hmacHex(secret, `${orderId}|${paymentId}`);
export const checkoutSignatureValid = (orderId: string, paymentId: string, signature: string, secret: string): boolean =>
  sameHex(checkoutSignature(orderId, paymentId, secret), signature);

// Razorpay webhooks: X-Razorpay-Signature = HMAC-SHA256(raw request body, webhook secret).
export const webhookSignature = (rawBody: Buffer | string, secret: string): string => hmacHex(secret, rawBody);
export const webhookSignatureValid = (rawBody: Buffer | string | undefined, signature: string | undefined, secret: string | undefined): boolean =>
  Boolean(rawBody && signature && secret) && sameHex(webhookSignature(rawBody as Buffer, secret as string), signature as string);

// The payment status after refunds totalling `refunded` of `amount`.
export const refundStatus = (amount: number, refunded: number): PaymentStatus =>
  refunded >= amount ? "REFUNDED" : refunded > 0 ? "PARTIALLY_REFUNDED" : "PAID";

// ---- Reports ------------------------------------------------------------------------------------------------------

export interface ReportRow {
  kind: string;
  amount: number;
  refundedAmount: number;
  periodYear: number;
  periodMonth: number;
  paymentStatus: string;
  approvalStatus: string;
}

export interface MonthTotals {
  month: number;
  approvedCount: number;
  approvedAmount: number;
  pendingCount: number;
  pendingAmount: number;
  rejectedCount: number;
  rejectedAmount: number;
  failedCount: number;
  refundedAmount: number;
  netAmount: number;
  byAmount: Record<string, { count: number; amount: number }>;
}

const emptyMonth = (month: number): MonthTotals => ({
  month,
  approvedCount: 0,
  approvedAmount: 0,
  pendingCount: 0,
  pendingAmount: 0,
  rejectedCount: 0,
  rejectedAmount: 0,
  failedCount: 0,
  refundedAmount: 0,
  netAmount: 0,
  byAmount: Object.fromEntries(FUNDING_AMOUNTS.map((amount) => [String(amount), { count: 0, amount: 0 }])),
});

// Month-by-month totals of one year's payments (adjustments counted through each payment's refundedAmount, so a
// refund is never counted twice). Approved = approved payments; net = approved minus their refunds / reversals.
export const yearTotals = (rows: ReportRow[]): { months: MonthTotals[]; year: Omit<MonthTotals, "month"> } => {
  const months = Array.from({ length: 12 }, (_, index) => emptyMonth(index + 1));
  for (const row of rows) {
    if (row.kind !== "PAYMENT") continue;
    const month = months[row.periodMonth - 1];
    if (!month) continue;
    const paid = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(row.paymentStatus);
    if (["FAILED", "ABANDONED"].includes(row.paymentStatus)) month.failedCount += 1;
    if (paid && row.approvalStatus === "APPROVED") {
      month.approvedCount += 1;
      month.approvedAmount += row.amount;
      month.refundedAmount += row.refundedAmount;
      month.netAmount += row.amount - row.refundedAmount;
      const bucket = month.byAmount[String(row.amount)] ?? { count: 0, amount: 0 };
      bucket.count += 1;
      bucket.amount += row.amount;
      month.byAmount[String(row.amount)] = bucket;
    } else if (paid && row.approvalStatus === "PENDING") {
      month.pendingCount += 1;
      month.pendingAmount += row.amount;
    } else if (row.approvalStatus === "REJECTED" && paid) {
      month.rejectedCount += 1;
      month.rejectedAmount += row.amount;
      month.refundedAmount += row.refundedAmount;
    }
  }
  const year = emptyMonth(0) as MonthTotals;
  for (const month of months) {
    for (const key of [
      "approvedCount",
      "approvedAmount",
      "pendingCount",
      "pendingAmount",
      "rejectedCount",
      "rejectedAmount",
      "failedCount",
      "refundedAmount",
      "netAmount",
    ] as const)
      year[key] += month[key];
    for (const [amount, bucket] of Object.entries(month.byAmount)) {
      const total = year.byAmount[amount] ?? { count: 0, amount: 0 };
      total.count += bucket.count;
      total.amount += bucket.amount;
      year.byAmount[amount] = total;
    }
  }
  const { month: _month, ...summary } = year;
  return { months, year: summary };
};

// A member's month as the member page and the member-wise report show it.
export type MonthState = "APPROVED" | "PENDING" | "REJECTED" | "REFUNDED" | "NOT_PAID";
export const monthState = (payments: { kind: string; paymentStatus: string; approvalStatus: string }[]): MonthState => {
  const own = payments.filter((payment) => payment.kind === "PAYMENT");
  const paid = (status: string) => ["PAID", "PARTIALLY_REFUNDED"].includes(status);
  if (own.some((payment) => paid(payment.paymentStatus) && payment.approvalStatus === "APPROVED")) return "APPROVED";
  if (own.some((payment) => paid(payment.paymentStatus) && payment.approvalStatus === "PENDING")) return "PENDING";
  if (own.some((payment) => payment.paymentStatus === "REFUNDED")) return "REFUNDED";
  if (own.some((payment) => payment.approvalStatus === "REJECTED")) return "REJECTED";
  return "NOT_PAID";
};
