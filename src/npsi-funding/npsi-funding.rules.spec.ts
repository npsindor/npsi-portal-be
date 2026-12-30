import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, test } from "node:test";
import {
  activeKeyOf,
  checkoutSignature,
  checkoutSignatureValid,
  holdsMonth,
  indiaPeriod,
  monthState,
  newReference,
  periodAllowed,
  refundStatus,
  webhookSignature,
  webhookSignatureValid,
  yearTotals,
} from "./npsi-funding.rules.js";

describe("NPSI Funding rules", () => {
  test("the month is India's: 31 Dec 19:00 UTC is already January in India", () => {
    assert.deepEqual(indiaPeriod(new Date("2026-12-31T19:00:00Z")), { year: 2027, month: 1 });
    assert.deepEqual(indiaPeriod(new Date("2026-12-31T18:00:00Z")), { year: 2026, month: 12 });
  });

  test("a member pays for this month or a missed one (this year or last), never a future month", () => {
    const now = { year: 2026, month: 12 };
    assert.equal(periodAllowed({ year: 2026, month: 12 }, now), true);
    assert.equal(periodAllowed({ year: 2025, month: 1 }, now), true);
    assert.equal(periodAllowed({ year: 2024, month: 12 }, now), false);
    assert.equal(periodAllowed({ year: 2027, month: 1 }, now), false);
    assert.equal(periodAllowed({ year: 2026, month: 13 }, now), false);
    assert.equal(periodAllowed({ year: 2026, month: 0 }, now), false);
  });

  test("one slot per member per month; only open, pending or approved payments hold it", () => {
    assert.equal(activeKeyOf("u-1", { year: 2026, month: 3 }), "u-1:2026-03");
    assert.equal(holdsMonth("CREATED", "PENDING"), true);
    assert.equal(holdsMonth("PAID", "APPROVED"), true);
    assert.equal(holdsMonth("PAID", "REJECTED"), false);
    assert.equal(holdsMonth("FAILED", "PENDING"), false);
    assert.equal(holdsMonth("REFUNDED", "APPROVED"), false);
    assert.match(newReference(), /^NPSF-[0-9A-F]{10}$/);
  });

  test("Razorpay Checkout signature: HMAC-SHA256 of order_id|payment_id with the key secret", () => {
    const expected = crypto.createHmac("sha256", "secret").update("order_1|pay_1").digest("hex");
    assert.equal(checkoutSignature("order_1", "pay_1", "secret"), expected);
    assert.equal(checkoutSignatureValid("order_1", "pay_1", expected, "secret"), true);
    assert.equal(checkoutSignatureValid("order_2", "pay_1", expected, "secret"), false, "another order");
    assert.equal(checkoutSignatureValid("order_1", "pay_1", expected, "other"), false, "another secret");
    assert.equal(checkoutSignatureValid("order_1", "pay_1", "", "secret"), false);
  });

  test("webhook signature: HMAC-SHA256 of the exact raw body; missing secret or body never passes", () => {
    const body = Buffer.from('{"event":"payment.captured"}');
    const signature = webhookSignature(body, "whsec");
    assert.equal(webhookSignatureValid(body, signature, "whsec"), true);
    assert.equal(webhookSignatureValid(Buffer.from('{"event":"payment.captured" }'), signature, "whsec"), false, "one byte changed");
    assert.equal(webhookSignatureValid(body, signature, undefined), false);
    assert.equal(webhookSignatureValid(undefined, signature, "whsec"), false);
  });

  test("refund status follows the refunded total", () => {
    assert.equal(refundStatus(1000, 0), "PAID");
    assert.equal(refundStatus(1000, 400), "PARTIALLY_REFUNDED");
    assert.equal(refundStatus(1000, 1000), "REFUNDED");
  });

  test("year totals: approved, pending, rejected, failed, refunds and amount-wise; adjustments are not counted twice", () => {
    const row = (periodMonth: number, amount: number, paymentStatus: string, approvalStatus: string, refundedAmount = 0, kind = "PAYMENT") => ({
      kind,
      amount,
      refundedAmount,
      periodYear: 2026,
      periodMonth,
      paymentStatus,
      approvalStatus,
    });
    const { months, year } = yearTotals([
      row(1, 500, "PAID", "APPROVED"),
      row(1, 1000, "PAID", "APPROVED"),
      row(1, 1000, "PARTIALLY_REFUNDED", "APPROVED", 300),
      row(1, -300, "PAID", "NOT_REQUIRED", 0, "REFUND"),
      row(2, 500, "PAID", "PENDING"),
      row(2, 500, "FAILED", "PENDING"),
      row(2, 1000, "PAID", "REJECTED"),
    ]);
    assert.deepEqual([months[0].approvedCount, months[0].approvedAmount, months[0].refundedAmount, months[0].netAmount], [3, 2500, 300, 2200]);
    assert.deepEqual(months[0].byAmount, { 500: { count: 1, amount: 500 }, 1000: { count: 2, amount: 2000 } });
    assert.deepEqual([months[1].pendingCount, months[1].pendingAmount, months[1].failedCount, months[1].rejectedCount], [1, 500, 1, 1]);
    assert.deepEqual([year.approvedAmount, year.netAmount, year.pendingAmount, year.rejectedAmount], [2500, 2200, 500, 1000]);
  });

  test("a member's month: approved wins, then pending, refunded, rejected, else not paid", () => {
    const p = (paymentStatus: string, approvalStatus: string) => ({ kind: "PAYMENT", paymentStatus, approvalStatus });
    assert.equal(monthState([p("PAID", "REJECTED"), p("PAID", "APPROVED")]), "APPROVED");
    assert.equal(monthState([p("PAID", "PENDING")]), "PENDING");
    assert.equal(monthState([p("REFUNDED", "APPROVED")]), "REFUNDED");
    assert.equal(monthState([p("PAID", "REJECTED")]), "REJECTED");
    assert.equal(monthState([p("FAILED", "PENDING")]), "NOT_PAID");
    assert.equal(monthState([]), "NOT_PAID");
  });
});
