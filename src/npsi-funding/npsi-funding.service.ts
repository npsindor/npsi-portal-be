import { Injectable } from "@nestjs/common";
import { communityAccount } from "../common/eligibility/community-account.js";
import { ApiError } from "../common/filters/api-error.js";
import { statusUpdateEmail } from "../common/mail/email-templates.js";
import { MailService } from "../common/mail/mail.service.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { isUniqueViolation } from "../common/utils/display-ids.js";
import { AppConfigService } from "../config/app-config.service.js";
import { type Db, PrismaService } from "../database/prisma.service.js";
import type { NpsiFundingPayment, Prisma } from "../generated/prisma/client.js";
import {
  ADJUSTMENT_REASON_REQUIRED,
  type AdjustmentDto,
  type AdminPaymentsQueryDto,
  type AuditQueryDto,
  type CreateOrderDto,
  type FundingSettingsDto,
  type PaymentFailureDto,
  PERIOD_ERROR,
  REASON_REQUIRED,
  type ReviewPaymentDto,
  type VerifyPaymentDto,
} from "./npsi-funding.dto.js";
import { FundingGateway, type GatewayPayment } from "./npsi-funding.gateway.js";
import { monthName, type ReceiptData, receiptPdf, reportPdf, rupees } from "./npsi-funding.pdf.js";
import {
  activeKeyOf,
  type Eligibility,
  FUNDING_AMOUNTS,
  indiaPeriod,
  monthState,
  newReference,
  ORDER_REUSE_MS,
  type Period,
  periodAllowed,
  refundStatus,
  webhookSignatureValid,
  yearTotals,
} from "./npsi-funding.rules.js";

export const NOT_ELIGIBLE = "NPSI Funding is for NPSI Core Team members. Log in with the account of an approved Core Team member.";
export const NOT_ELIGIBLE_MEMBERS = "NPSI Funding is for registered NPS family members. Log in with your family member account.";
export const FUNDING_CLOSED = "NPSI Funding contributions are paused right now. Please try again later.";
export const AMOUNT_NOT_OFFERED = "This amount is not offered right now. Choose another amount.";
export const ALREADY_PAID = "Your contribution for this month is already paid. You can pay again only if it is rejected or refunded.";
export const PAYMENT_NOT_FOUND = "Payment not found.";
export const PAYMENT_STATE = "This payment can't be changed in its current state.";
export const SIGNATURE_INVALID =
  "The payment could not be verified. If money was deducted, it will be checked automatically; contact the NPSI team if it is not.";
export const PAYMENT_MISMATCH = "The payment does not match this order. Contact the NPSI team.";
export const DUPLICATE_REASON = "Another contribution for this month is already paid; this duplicate payment will be refunded.";
export const WEBHOOK_SIGNATURE = "Invalid webhook signature.";
export const REFUND_TOO_MUCH = "The amount is more than what is left to refund.";
export const NOT_REFUNDABLE = "Only a paid payment can be refunded or reversed.";

const MEMBER_PAGE = "/portal/npsi-funding";
const DEFAULT_SETTINGS = {
  enabled: true,
  amounts: [...FUNDING_AMOUNTS] as number[],
  eligibility: "CORE_TEAM" as Eligibility,
  purpose: "NPSI monthly contribution",
  receiptNote: "Thank you for supporting NPS Indore.",
};
export type FundingSettings = typeof DEFAULT_SETTINGS;
type Actor = { type: "MEMBER" | "ADMIN" | "GATEWAY" | "SYSTEM"; id?: string | null; ip?: string | null };
interface Member {
  userId: string;
  memberId: string | null;
  membershipId: string | null;
  familyId: string | null;
  name: string;
  mobile: string | null;
  email: string | null;
}

const PAID_STATES = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];
const digits10 = (value: string | null | undefined) =>
  String(value || "")
    .replace(/\D/g, "")
    .slice(-10) || null;

// A payment as the member and admin pages see it (no internal keys).
export const paymentView = (row: NpsiFundingPayment) => ({
  id: row.id,
  reference: row.reference,
  kind: row.kind,
  adjustsPaymentId: row.adjustsPaymentId,
  memberName: row.memberName,
  memberId: row.memberId,
  membershipId: row.membershipId,
  familyId: row.familyId,
  memberMobile: row.memberMobile,
  memberEmail: row.memberEmail,
  amount: row.amount,
  currency: row.currency,
  periodYear: row.periodYear,
  periodMonth: row.periodMonth,
  gateway: row.gateway,
  gatewayOrderId: row.gatewayOrderId,
  gatewayPaymentId: row.gatewayPaymentId,
  gatewayRefundId: row.gatewayRefundId,
  paymentMethod: row.paymentMethod,
  paymentStatus: row.paymentStatus,
  approvalStatus: row.approvalStatus,
  refundedAmount: row.refundedAmount,
  failureReason: row.failureReason,
  rejectionReason: row.rejectionReason,
  adminRemarks: row.adminRemarks,
  reviewedAt: row.reviewedAt?.toISOString() ?? null,
  paidAt: row.paidAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  receiptAvailable: row.kind === "PAYMENT" && row.approvalStatus === "APPROVED" && PAID_STATES.includes(row.paymentStatus),
});
export type PaymentView = ReturnType<typeof paymentView>;

@Injectable()
export class NpsiFundingService {
  constructor(
    private readonly db: PrismaService,
    private readonly gateway: FundingGateway,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  // ---- Settings ----------------------------------------------------------------------------------------------

  async settings(db: Db = this.db): Promise<FundingSettings> {
    const rows = await db.npsiFundingSetting.findMany();
    const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const amounts = Array.isArray(stored.amounts)
      ? stored.amounts.filter((value): value is number => (FUNDING_AMOUNTS as readonly unknown[]).includes(value))
      : DEFAULT_SETTINGS.amounts;
    return {
      enabled: typeof stored.enabled === "boolean" ? stored.enabled : DEFAULT_SETTINGS.enabled,
      amounts: amounts.length ? [...amounts].sort((a, b) => a - b) : DEFAULT_SETTINGS.amounts,
      eligibility: stored.eligibility === "ALL_MEMBERS" ? "ALL_MEMBERS" : "CORE_TEAM",
      purpose: typeof stored.purpose === "string" && stored.purpose.trim() ? stored.purpose : DEFAULT_SETTINGS.purpose,
      receiptNote: typeof stored.receiptNote === "string" && stored.receiptNote.trim() ? stored.receiptNote : DEFAULT_SETTINGS.receiptNote,
    };
  }

  async updateSettings(dto: FundingSettingsDto, admin: UserRow) {
    const before = await this.settings();
    const changes = Object.entries(dto).filter(([key, value]) => value !== undefined && key in DEFAULT_SETTINGS) as [keyof FundingSettings, unknown][];
    await this.db.$transaction(async (tx) => {
      for (const [key, raw] of changes) {
        const value = key === "amounts" ? [...new Set(raw as number[])].sort((a, b) => a - b) : raw;
        await tx.npsiFundingSetting.upsert({
          where: { key },
          create: { key, value: value as Prisma.InputJsonValue, updatedById: admin.id },
          update: { value: value as Prisma.InputJsonValue, updatedById: admin.id },
        });
      }
      if (changes.length)
        await this.log(tx, null, "SETTINGS_UPDATED", { type: "ADMIN", id: admin.id }, null, null, null, {
          before: Object.fromEntries(changes.map(([key]) => [key, before[key]])),
          after: Object.fromEntries(changes),
        });
    });
    return this.adminSettings();
  }

  async adminSettings() {
    return { ...(await this.settings()), gateway: this.gatewayInfo() };
  }

  private gatewayInfo() {
    return { name: this.gateway.name, keyId: this.gateway.keyId, testMode: this.gateway.testMode, webhookConfigured: Boolean(this.gateway.webhookSecret) };
  }

  // ---- Who may pay ------------------------------------------------------------------------------------------

  // The member behind a login, from the registration records (never from what the client sends), and whether the
  // module's eligibility rule lets them pay.
  async memberOf(user: UserRow, settings: FundingSettings): Promise<{ member: Member | null; eligible: boolean; reason: string | null }> {
    if (user.role === "admin") return { member: null, eligible: false, reason: "Administrators don't pay NPSI Funding from the admin account." };
    const account = await communityAccount(this.db, user);
    const card = account?.memberId
      ? await this.db.familyMember.findUnique({ where: { id: account.memberId }, select: { id: true, membershipId: true, name: true, familyId: true } })
      : null;
    const member: Member | null =
      account && account.kind !== "STUDENT"
        ? {
            userId: user.id,
            memberId: card?.id ?? account.memberId,
            membershipId: card?.membershipId ?? null,
            familyId: account.familyId,
            name: user.fullName?.trim() || card?.name || "Member",
            mobile: digits10(user.phone) ?? account.mobiles[0] ?? null,
            email: user.email,
          }
        : null;
    if (settings.eligibility === "ALL_MEMBERS") return { member, eligible: Boolean(member), reason: member ? null : NOT_ELIGIBLE_MEMBERS };
    const mobiles = account?.mobiles ?? [];
    const core = await this.db.eventMemberApplication.findFirst({
      where: {
        status: "APPROVED",
        section: { isCoreTeam: true },
        OR: [
          { userId: user.id },
          ...(member?.memberId ? [{ memberId: member.memberId }] : []),
          ...(mobiles.length && user.phoneVerified ? [{ mobileDigits: { in: mobiles } }] : []),
        ],
      },
      select: { id: true, name: true },
    });
    const legacy =
      !core && member?.memberId ? await this.db.coreTeamMember.findFirst({ where: { memberId: member.memberId, status: "ACTIVE", deletedAt: null } }) : null;
    const isCore = Boolean(core || legacy);
    // A Core Team member without a family record still pays under their own login (member id and family id empty).
    const payer: Member | null =
      member ??
      (isCore
        ? {
            userId: user.id,
            memberId: null,
            membershipId: null,
            familyId: null,
            name: user.fullName?.trim() || core?.name || "Member",
            mobile: digits10(user.phone),
            email: user.email,
          }
        : null);
    return { member: payer, eligible: isCore, reason: isCore ? null : NOT_ELIGIBLE };
  }

  // ---- Member ------------------------------------------------------------------------------------------------

  async overview(user: UserRow, year?: number) {
    const settings = await this.settings();
    const { member, eligible, reason } = await this.memberOf(user, settings);
    const current = indiaPeriod();
    const shownYear = year ?? current.year;
    await this.expireOpenOrders(user.id);
    const rows = await this.db.npsiFundingPayment.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 500 });
    const months = Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const own = rows.filter((row) => row.periodYear === shownYear && row.periodMonth === month);
      const approved = own.find((row) => row.kind === "PAYMENT" && row.approvalStatus === "APPROVED" && PAID_STATES.includes(row.paymentStatus));
      return {
        month,
        state: monthState(own),
        amount: approved?.amount ?? own.find((row) => row.kind === "PAYMENT" && PAID_STATES.includes(row.paymentStatus))?.amount ?? null,
        payable:
          eligible && settings.enabled && periodAllowed({ year: shownYear, month }, current) && ["NOT_PAID", "REJECTED", "REFUNDED"].includes(monthState(own)),
      };
    });
    return {
      eligible,
      reason,
      enabled: settings.enabled,
      amounts: settings.amounts,
      purpose: settings.purpose,
      gateway: this.gatewayInfo(),
      member: member ? { name: member.name, membershipId: member.membershipId, familyId: member.familyId, mobile: member.mobile, email: member.email } : null,
      currentPeriod: current,
      year: shownYear,
      months,
      payments: rows.map(paymentView),
    };
  }

  // Step 1: an order for one month's contribution. Idempotent: the same idempotencyKey returns the same order, and an
  // unpaid order of the same amount for the month is reused for 30 minutes.
  async createOrder(user: UserRow, dto: CreateOrderDto, ip?: string | null) {
    const settings = await this.settings();
    if (!settings.enabled) throw new ApiError(409, FUNDING_CLOSED);
    if (!settings.amounts.includes(dto.amount)) throw new ApiError(400, AMOUNT_NOT_OFFERED);
    const { member, eligible, reason } = await this.memberOf(user, settings);
    if (!eligible || !member) throw new ApiError(403, reason ?? NOT_ELIGIBLE);
    const current = indiaPeriod();
    const period: Period = { year: dto.year ?? current.year, month: dto.month ?? current.month };
    if (!periodAllowed(period, current)) throw new ApiError(400, PERIOD_ERROR);
    if (dto.idempotencyKey) {
      const same = await this.db.npsiFundingPayment.findUnique({ where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: dto.idempotencyKey } } });
      if (same) return this.checkout(same, member);
    }
    const activeKey = activeKeyOf(user.id, period);
    const open = await this.db.npsiFundingPayment.findUnique({ where: { activeKey } });
    if (open) {
      if (open.paymentStatus !== "CREATED") throw new ApiError(409, ALREADY_PAID);
      if (open.amount === dto.amount && open.gatewayOrderId && Date.now() - open.createdAt.getTime() < ORDER_REUSE_MS) return this.checkout(open, member);
      await this.release(open, "ABANDONED", "A new payment was started for this month.", { type: "SYSTEM" });
    }
    let row: NpsiFundingPayment;
    try {
      row = await this.db.$transaction(async (tx) => {
        const created = await tx.npsiFundingPayment.create({
          data: {
            id: randomId(),
            reference: newReference(),
            userId: user.id,
            memberId: member.memberId,
            membershipId: member.membershipId,
            familyId: member.familyId,
            memberName: member.name.slice(0, 255),
            memberMobile: member.mobile,
            memberEmail: member.email,
            amount: dto.amount,
            periodYear: period.year,
            periodMonth: period.month,
            gateway: this.gateway.name ?? "NONE",
            paymentStatus: "CREATED",
            approvalStatus: "PENDING",
            activeKey,
            idempotencyKey: dto.idempotencyKey ?? null,
          },
        });
        await this.log(tx, created.id, "ORDER_CREATED", { type: "MEMBER", id: user.id, ip }, null, "CREATED/PENDING", null, {
          amount: dto.amount,
          period: `${period.year}-${period.month}`,
        });
        return created;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A second click (or tab) won the race: answer with its order.
      const winner =
        (dto.idempotencyKey
          ? await this.db.npsiFundingPayment.findUnique({ where: { userId_idempotencyKey: { userId: user.id, idempotencyKey: dto.idempotencyKey } } })
          : null) ?? (await this.db.npsiFundingPayment.findUnique({ where: { activeKey } }));
      if (winner?.paymentStatus === "CREATED" && winner.amount === dto.amount) return this.checkout(winner, member);
      throw new ApiError(409, ALREADY_PAID);
    }
    try {
      const order = await this.gateway.createOrder(row.reference, row.amount * 100, { paymentId: row.id, period: `${period.year}-${period.month}` });
      row = await this.db.npsiFundingPayment.update({ where: { id: row.id }, data: { gatewayOrderId: order.orderId } });
    } catch (error) {
      await this.release(row, "FAILED", "The payment gateway could not create the order.", { type: "SYSTEM" });
      throw error;
    }
    return this.checkout(row, member);
  }

  private checkout(row: NpsiFundingPayment, member: Member) {
    if (row.paymentStatus !== "CREATED" || !row.gatewayOrderId) throw new ApiError(409, row.paymentStatus === "CREATED" ? PAYMENT_STATE : ALREADY_PAID);
    return {
      payment: paymentView(row),
      checkout: {
        gateway: this.gateway.name,
        keyId: this.gateway.keyId,
        testMode: this.gateway.testMode,
        orderId: row.gatewayOrderId,
        amountPaise: row.amount * 100,
        currency: row.currency,
        name: "NPS Indore",
        description: `NPSI Funding — ${monthName(row.periodMonth)} ${row.periodYear}`,
        prefill: { name: member.name, email: member.email ?? "", contact: member.mobile ? `+91${member.mobile}` : "" },
        notes: { reference: row.reference },
      },
    };
  }

  private async own(user: UserRow, id: string): Promise<NpsiFundingPayment> {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row || row.userId !== user.id || row.kind !== "PAYMENT") throw new ApiError(404, PAYMENT_NOT_FOUND);
    return row;
  }

  // The simulated gateway's "successful payment" (development / test servers without Razorpay keys only).
  async simulatedPayment(user: UserRow, id: string) {
    const row = await this.own(user, id);
    if (this.gateway.name !== "SIMULATED" || row.gateway !== "SIMULATED") throw new ApiError(404, PAYMENT_NOT_FOUND);
    if (row.paymentStatus !== "CREATED" || !row.gatewayOrderId) throw new ApiError(409, PAYMENT_STATE);
    const { paymentId, signature } = this.gateway.simulatedCheckout(row.gatewayOrderId, row.amount * 100);
    return { gatewayPaymentId: paymentId, gatewaySignature: signature };
  }

  // Step 2: Checkout's answer. The signature proves it came from the gateway for this order; the gateway's own record
  // of the payment (fetched server-side) proves the amount was paid. Only then is it PAID (approval still PENDING).
  async verify(user: UserRow, id: string, dto: VerifyPaymentDto, ip?: string | null) {
    const row = await this.own(user, id);
    if (PAID_STATES.includes(row.paymentStatus) && row.gatewayPaymentId === dto.gatewayPaymentId) return paymentView(row);
    if (!row.gatewayOrderId || !this.gateway.verifyCheckoutSignature(row.gatewayOrderId, dto.gatewayPaymentId, dto.gatewaySignature)) {
      await this.log(this.db, row.id, "SIGNATURE_REJECTED", { type: "MEMBER", id: user.id, ip }, row.paymentStatus, row.paymentStatus, SIGNATURE_INVALID, {
        gatewayPaymentId: dto.gatewayPaymentId,
      });
      throw new ApiError(400, SIGNATURE_INVALID);
    }
    const payment = await this.gateway.capture(await this.gateway.fetchPayment(dto.gatewayPaymentId));
    return paymentView(await this.markPaid(row, payment, { type: "MEMBER", id: user.id, ip }));
  }

  // Checkout closed or failed in the browser: the order is closed so the month can be paid again. A payment the
  // gateway later reports as captured is still recorded (webhook).
  async reportFailure(user: UserRow, id: string, dto: PaymentFailureDto, ip?: string | null) {
    const row = await this.own(user, id);
    if (row.paymentStatus !== "CREATED") return paymentView(row);
    return paymentView(
      await this.release(row, "FAILED", (dto.reason || "Payment was not completed.").slice(0, 500), { type: "MEMBER", id: user.id, ip }, dto.gatewayPaymentId),
    );
  }

  async receipt(user: UserRow, id: string, asAdmin = false): Promise<{ file: Buffer; name: string }> {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row || row.kind !== "PAYMENT" || (!asAdmin && row.userId !== user.id)) throw new ApiError(404, PAYMENT_NOT_FOUND);
    if (!paymentView(row).receiptAvailable) throw new ApiError(409, "A receipt is available once the payment is approved.");
    const settings = await this.settings();
    const data: ReceiptData = {
      reference: row.reference,
      memberName: row.memberName,
      membershipId: row.membershipId,
      familyId: row.familyId,
      mobile: row.memberMobile,
      amount: row.amount,
      refundedAmount: row.refundedAmount,
      periodYear: row.periodYear,
      periodMonth: row.periodMonth,
      gatewayPaymentId: row.gatewayPaymentId,
      gatewayOrderId: row.gatewayOrderId,
      paymentMethod: row.paymentMethod,
      paidAt: row.paidAt,
      approvedAt: row.reviewedAt,
      purpose: settings.purpose,
      note: settings.receiptNote,
      testMode: row.gateway !== "RAZORPAY" || this.gateway.testMode,
    };
    return { file: await receiptPdf(data), name: `NPSI-Funding-Receipt-${row.reference}.pdf` };
  }

  // ---- Gateway ----------------------------------------------------------------------------------------------

  // Razorpay webhook (signed with the webhook secret over the raw body). Each event is acted on once (its id is
  // stored in the audit log); events for orders this module did not create are ignored.
  async webhook(rawBody: Buffer | undefined, signature: string | undefined, eventIdHeader: string | undefined, ip?: string | null) {
    if (!webhookSignatureValid(rawBody, signature, this.gateway.webhookSecret)) throw new ApiError(400, WEBHOOK_SIGNATURE);
    const event = JSON.parse(String(rawBody)) as {
      event?: string;
      payload?: {
        payment?: { entity?: { id: string; order_id?: string; amount: number; currency: string; status: string; method?: string; error_description?: string } };
        refund?: { entity?: { id: string; payment_id: string; amount: number; status: string } };
      };
    };
    const name = String(event.event || "");
    const eventId = String(eventIdHeader || "").slice(0, 80) || null;
    const entity = event.payload?.payment?.entity;
    const refund = event.payload?.refund?.entity;
    const row = entity?.order_id
      ? await this.db.npsiFundingPayment.findUnique({ where: { gatewayOrderId: entity.order_id } })
      : refund?.payment_id
        ? await this.db.npsiFundingPayment.findUnique({ where: { gatewayPaymentId: refund.payment_id } })
        : null;
    if (!row) return { ok: true, ignored: true };
    if (eventId) {
      try {
        await this.log(this.db, row.id, "WEBHOOK_RECEIVED", { type: "GATEWAY", ip }, row.paymentStatus, null, name, { event: name }, eventId);
      } catch (error) {
        if (isUniqueViolation(error)) return { ok: true, duplicate: true };
        throw error;
      }
    }
    if ((name === "payment.captured" || name === "order.paid") && entity) {
      const payment: GatewayPayment = {
        id: entity.id,
        orderId: entity.order_id ?? null,
        amountPaise: Number(entity.amount),
        currency: entity.currency,
        status: entity.status,
        method: entity.method ?? null,
        errorDescription: null,
      };
      await this.markPaid(row, payment, { type: "GATEWAY", ip });
    } else if (name === "payment.failed" && entity && row.paymentStatus === "CREATED") {
      await this.release(row, "FAILED", (entity.error_description || "The payment failed at the gateway.").slice(0, 500), { type: "GATEWAY", ip }, entity.id);
    } else if (name === "refund.processed" && refund) {
      await this.recordAdjustment(
        row,
        "REFUND",
        Math.round(Number(refund.amount) / 100),
        "Refund processed by the payment gateway.",
        { type: "GATEWAY", ip },
        refund.id,
      );
    }
    return { ok: true };
  }

  // PAID, once: checks the gateway's record against the order, then takes the month (or, if another payment already
  // holds it, rejects this one as a duplicate to be refunded).
  private async markPaid(row: NpsiFundingPayment, payment: GatewayPayment, actor: Actor): Promise<NpsiFundingPayment> {
    if (PAID_STATES.includes(row.paymentStatus)) return row;
    if (payment.orderId !== row.gatewayOrderId || payment.amountPaise !== row.amount * 100 || payment.currency !== row.currency) {
      await this.log(this.db, row.id, "PAYMENT_MISMATCH", actor, row.paymentStatus, row.paymentStatus, PAYMENT_MISMATCH, {
        gatewayPaymentId: payment.id,
        orderId: payment.orderId,
        amountPaise: payment.amountPaise,
      });
      throw new ApiError(400, PAYMENT_MISMATCH);
    }
    if (payment.status !== "captured") throw new ApiError(400, SIGNATURE_INVALID);
    const from = `${row.paymentStatus}/${row.approvalStatus}`;
    const paid = await this.db.$transaction(async (tx) => {
      const changed = await tx.npsiFundingPayment.updateMany({
        where: { id: row.id, paymentStatus: { in: ["CREATED", "FAILED", "ABANDONED"] } },
        data: { paymentStatus: "PAID", gatewayPaymentId: payment.id, paymentMethod: payment.method, paidAt: new Date(), failureReason: null },
      });
      if (changed.count)
        await this.log(tx, row.id, "PAYMENT_CAPTURED", actor, from, "PAID/PENDING", null, { gatewayPaymentId: payment.id, method: payment.method });
      return tx.npsiFundingPayment.findUniqueOrThrow({ where: { id: row.id } });
    });
    if (paid.activeKey) {
      await this.notify(paid, "received");
      return paid;
    }
    // A payment that arrived after its order was closed: it takes the month back if nobody else holds it.
    const key = activeKeyOf(paid.userId, { year: paid.periodYear, month: paid.periodMonth });
    try {
      const claimed = await this.db.npsiFundingPayment.update({ where: { id: paid.id }, data: { activeKey: key, approvalStatus: "PENDING" } });
      await this.notify(claimed, "received");
      return claimed;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const rejected = await this.db.$transaction(async (tx) => {
        const updated = await tx.npsiFundingPayment.update({
          where: { id: paid.id },
          data: { approvalStatus: "REJECTED", rejectionReason: DUPLICATE_REASON, reviewedAt: new Date() },
        });
        await this.log(tx, paid.id, "DUPLICATE_REJECTED", { type: "SYSTEM" }, "PAID/PENDING", "PAID/REJECTED", DUPLICATE_REASON);
        return updated;
      });
      await this.notify(rejected, "rejected");
      return rejected;
    }
  }

  // Closes an unpaid order (FAILED / ABANDONED) and frees its month.
  private async release(row: NpsiFundingPayment, status: "FAILED" | "ABANDONED", reason: string, actor: Actor, gatewayPaymentId?: string) {
    return this.db.$transaction(async (tx) => {
      const changed = await tx.npsiFundingPayment.updateMany({
        where: { id: row.id, paymentStatus: "CREATED" },
        data: { paymentStatus: status, activeKey: null, failureReason: reason },
      });
      if (changed.count)
        await this.log(
          tx,
          row.id,
          status === "FAILED" ? "PAYMENT_FAILED" : "ORDER_ABANDONED",
          actor,
          "CREATED",
          status,
          reason,
          gatewayPaymentId ? { gatewayPaymentId } : null,
        );
      return tx.npsiFundingPayment.findUniqueOrThrow({ where: { id: row.id } });
    });
  }

  // Unpaid orders older than the reuse window no longer hold their month.
  private async expireOpenOrders(userId?: string) {
    const stale = await this.db.npsiFundingPayment.findMany({
      where: { ...(userId ? { userId } : {}), paymentStatus: "CREATED", createdAt: { lt: new Date(Date.now() - ORDER_REUSE_MS * 4) } },
      take: 100,
    });
    for (const row of stale) await this.release(row, "ABANDONED", "The payment was not completed in time.", { type: "SYSTEM" });
  }

  // ---- Admin ------------------------------------------------------------------------------------------------

  async review(id: string, dto: ReviewPaymentDto, admin: UserRow, ip?: string | null) {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row || row.kind !== "PAYMENT") throw new ApiError(404, PAYMENT_NOT_FOUND);
    const reason = dto.reason?.trim();
    if (dto.decision === "REJECTED" && !reason) throw new ApiError(400, REASON_REQUIRED);
    // Only a verified (paid) payment is approved; a paid one may be rejected while pending, or after approval
    // (e.g. a mistake) — the month is then free again.
    const canApprove = row.paymentStatus === "PAID" && row.approvalStatus === "PENDING";
    const canReject = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(row.paymentStatus) && ["PENDING", "APPROVED"].includes(row.approvalStatus);
    if (dto.decision === "APPROVED" ? !canApprove : !canReject) throw new ApiError(409, PAYMENT_STATE);
    const updated = await this.db.$transaction(async (tx) => {
      const changed = await tx.npsiFundingPayment.updateMany({
        where: { id, approvalStatus: row.approvalStatus, paymentStatus: row.paymentStatus },
        data:
          dto.decision === "APPROVED"
            ? { approvalStatus: "APPROVED", reviewedById: admin.id, reviewedAt: new Date(), rejectionReason: null, adminRemarks: reason ?? null }
            : { approvalStatus: "REJECTED", reviewedById: admin.id, reviewedAt: new Date(), rejectionReason: reason, activeKey: null },
      });
      if (!changed.count) throw new ApiError(409, PAYMENT_STATE);
      await this.log(
        tx,
        id,
        dto.decision === "APPROVED" ? "APPROVED" : "REJECTED",
        { type: "ADMIN", id: admin.id, ip },
        `${row.paymentStatus}/${row.approvalStatus}`,
        `${row.paymentStatus}/${dto.decision}`,
        reason ?? null,
      );
      return tx.npsiFundingPayment.findUniqueOrThrow({ where: { id } });
    });
    await this.notify(updated, dto.decision === "APPROVED" ? "approved" : "rejected");
    return paymentView(updated);
  }

  // A refund (through the gateway) or a reversal (recorded only, e.g. a chargeback): an adjustment row with a negative
  // amount, linked to the payment; the payment's refunded total and status follow. A fully refunded payment frees the
  // month.
  async adjust(id: string, dto: AdjustmentDto, admin: UserRow, ip?: string | null) {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row || row.kind !== "PAYMENT") throw new ApiError(404, PAYMENT_NOT_FOUND);
    if (!["PAID", "PARTIALLY_REFUNDED"].includes(row.paymentStatus) || !row.gatewayPaymentId) throw new ApiError(409, NOT_REFUNDABLE);
    const reason = dto.reason?.trim();
    if (!reason) throw new ApiError(400, ADJUSTMENT_REASON_REQUIRED);
    const left = row.amount - row.refundedAmount;
    const amount = dto.amount ?? left;
    if (amount > left) throw new ApiError(400, REFUND_TOO_MUCH);
    let refundId: string | null = null;
    if (dto.type === "REFUND") {
      const refund = await this.gateway.refund(row.gatewayPaymentId, amount * 100, { reference: row.reference, reason: reason.slice(0, 200) });
      refundId = refund.id;
    }
    const adjustment = await this.recordAdjustment(row, dto.type, amount, reason, { type: "ADMIN", id: admin.id, ip }, refundId);
    return {
      payment: paymentView(await this.db.npsiFundingPayment.findUniqueOrThrow({ where: { id } })),
      adjustment: adjustment ? paymentView(adjustment) : null,
    };
  }

  private async recordAdjustment(row: NpsiFundingPayment, kind: "REFUND" | "REVERSAL", amount: number, reason: string, actor: Actor, refundId: string | null) {
    try {
      const adjustment = await this.db.$transaction(async (tx) => {
        const fresh = await tx.npsiFundingPayment.findUniqueOrThrow({ where: { id: row.id } });
        const total = Math.min(fresh.amount, fresh.refundedAmount + amount);
        const status = refundStatus(fresh.amount, total);
        const created = await tx.npsiFundingPayment.create({
          data: {
            id: randomId(),
            reference: newReference(kind === "REFUND" ? "NPSF-RF" : "NPSF-RV"),
            kind,
            adjustsPaymentId: fresh.id,
            userId: fresh.userId,
            memberId: fresh.memberId,
            membershipId: fresh.membershipId,
            familyId: fresh.familyId,
            memberName: fresh.memberName,
            memberMobile: fresh.memberMobile,
            memberEmail: fresh.memberEmail,
            amount: -amount,
            periodYear: fresh.periodYear,
            periodMonth: fresh.periodMonth,
            gateway: fresh.gateway,
            gatewayRefundId: refundId,
            paymentStatus: "PAID",
            approvalStatus: "NOT_REQUIRED",
            adminRemarks: reason.slice(0, 500),
            paidAt: new Date(),
          },
        });
        await tx.npsiFundingPayment.update({
          where: { id: fresh.id },
          data: { refundedAmount: total, paymentStatus: status, ...(status === "REFUNDED" ? { activeKey: null } : {}) },
        });
        await this.log(tx, fresh.id, kind === "REFUND" ? "REFUNDED" : "REVERSED", actor, fresh.paymentStatus, status, reason, {
          amount,
          adjustmentId: created.id,
          refundId,
        });
        return created;
      });
      return adjustment;
    } catch (error) {
      // The same gateway refund recorded twice (admin call, then its webhook): once is enough.
      if (refundId && isUniqueViolation(error)) return null;
      throw error;
    }
  }

  // Asks the gateway about an order still open (e.g. the browser closed before answering).
  async reconcile(id: string, admin: UserRow, gatewayPaymentId: string | undefined, ip?: string | null) {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row || row.kind !== "PAYMENT") throw new ApiError(404, PAYMENT_NOT_FOUND);
    if (PAID_STATES.includes(row.paymentStatus) || !gatewayPaymentId) return paymentView(row);
    const payment = await this.gateway.capture(await this.gateway.fetchPayment(gatewayPaymentId));
    return paymentView(await this.markPaid(row, payment, { type: "ADMIN", id: admin.id, ip }));
  }

  async list(query: AdminPaymentsQueryDto) {
    await this.expireOpenOrders();
    const where = this.listWhere(query);
    const direction = query.direction ?? "desc";
    const orderBy: Prisma.NpsiFundingPaymentOrderByWithRelationInput[] =
      query.sort === "period"
        ? [{ periodYear: direction }, { periodMonth: direction }]
        : [{ [query.sort ?? "createdAt"]: direction } as Prisma.NpsiFundingPaymentOrderByWithRelationInput];
    const pageSize = query.pageSize ?? 25;
    const page = query.page ?? 1;
    const [rows, total, sums] = await Promise.all([
      this.db.npsiFundingPayment.findMany({ where, orderBy: [...orderBy, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
      this.db.npsiFundingPayment.count({ where }),
      this.db.npsiFundingPayment.aggregate({ where, _sum: { amount: true, refundedAmount: true } }),
    ]);
    return { rows: rows.map(paymentView), total, page, pageSize, totalAmount: sums._sum.amount ?? 0, totalRefunded: sums._sum.refundedAmount ?? 0 };
  }

  private listWhere(query: AdminPaymentsQueryDto): Prisma.NpsiFundingPaymentWhereInput {
    const q = query.q?.trim();
    const kind = query.kind ?? "PAYMENT";
    return {
      ...(kind !== "ALL" ? { kind } : {}),
      ...(query.approval && query.approval !== "ALL" ? { approvalStatus: query.approval } : {}),
      // "Pending verification": paid and waiting for the admin.
      ...(query.payment && query.payment !== "ALL" ? { paymentStatus: query.payment } : {}),
      ...(query.year ? { periodYear: query.year } : {}),
      ...(query.month ? { periodMonth: query.month } : {}),
      ...(query.amount ? { amount: query.amount } : {}),
      ...(q
        ? {
            OR: [
              { memberName: { contains: q } },
              { memberMobile: { contains: q.replace(/\D/g, "") || q } },
              { memberEmail: { contains: q } },
              { membershipId: { contains: q } },
              { familyId: { contains: q } },
              { reference: { contains: q } },
              { gatewayOrderId: { contains: q } },
              { gatewayPaymentId: { contains: q } },
            ],
          }
        : {}),
    };
  }

  async detail(id: string) {
    const row = await this.db.npsiFundingPayment.findUnique({ where: { id } });
    if (!row) throw new ApiError(404, PAYMENT_NOT_FOUND);
    const [adjustments, logs, history] = await Promise.all([
      this.db.npsiFundingPayment.findMany({ where: { adjustsPaymentId: row.adjustsPaymentId ?? row.id }, orderBy: { createdAt: "asc" } }),
      this.db.npsiFundingAuditLog.findMany({
        where: { paymentId: { in: [row.id, ...(row.adjustsPaymentId ? [row.adjustsPaymentId] : [])] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      this.db.npsiFundingPayment.findMany({
        where: { userId: row.userId, kind: "PAYMENT" },
        orderBy: [{ periodYear: "desc" }, { periodMonth: "desc" }, { createdAt: "desc" }],
        take: 100,
      }),
    ]);
    return { payment: paymentView(row), adjustments: adjustments.map(paymentView), auditLogs: logs.map(logView), memberHistory: history.map(paymentView) };
  }

  async audit(query: AuditQueryDto) {
    const where = query.paymentId ? { paymentId: query.paymentId } : {};
    const page = query.page ?? 1;
    const [rows, total] = await Promise.all([
      this.db.npsiFundingAuditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * 100, take: 100 }),
      this.db.npsiFundingAuditLog.count({ where }),
    ]);
    return { rows: rows.map(logView), total, page, pageSize: 100 };
  }

  async dashboard(year?: number) {
    await this.expireOpenOrders();
    const current = indiaPeriod();
    const shown = year ?? current.year;
    const rows = await this.db.npsiFundingPayment.findMany({
      where: { periodYear: shown, kind: "PAYMENT" },
      select: { kind: true, amount: true, refundedAmount: true, periodYear: true, periodMonth: true, paymentStatus: true, approvalStatus: true },
    });
    const totals = yearTotals(rows);
    const [pendingAll, recent, settings] = await Promise.all([
      this.db.npsiFundingPayment.aggregate({
        where: { kind: "PAYMENT", paymentStatus: "PAID", approvalStatus: "PENDING" },
        _sum: { amount: true },
        _count: true,
      }),
      this.db.npsiFundingPayment.findMany({
        where: { kind: "PAYMENT", paymentStatus: { in: PAID_STATES } },
        orderBy: [{ paidAt: "desc" }, { id: "desc" }],
        take: 8,
      }),
      this.adminSettings(),
    ]);
    const thisMonth = shown === current.year ? totals.months[current.month - 1] : null;
    return {
      year: shown,
      currentPeriod: current,
      total: totals.year,
      months: totals.months,
      thisMonth,
      pendingVerification: { count: pendingAll._count, amount: pendingAll._sum.amount ?? 0 },
      recent: recent.map(paymentView),
      settings,
    };
  }

  // Monthly and yearly report, amount-wise totals and member-wise history for one year.
  async report(year: number) {
    const rows = await this.db.npsiFundingPayment.findMany({
      where: { periodYear: year },
      orderBy: [{ memberName: "asc" }, { periodMonth: "asc" }, { createdAt: "asc" }],
    });
    const totals = yearTotals(rows);
    const byUser = new Map<string, NpsiFundingPayment[]>();
    for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
    const members = [...byUser.values()]
      .map((own) => {
        const first = own[0];
        const months = Array.from({ length: 12 }, (_, index) => monthState(own.filter((row) => row.periodMonth === index + 1)));
        const net = own
          .filter((row) => row.kind === "PAYMENT" && row.approvalStatus === "APPROVED" && PAID_STATES.includes(row.paymentStatus))
          .reduce((sum, row) => sum + row.amount - row.refundedAmount, 0);
        return {
          userId: first.userId,
          name: first.memberName,
          membershipId: first.membershipId,
          familyId: first.familyId,
          mobile: first.memberMobile,
          months,
          approvedMonths: months.filter((state) => state === "APPROVED").length,
          total: net,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return { year, months: totals.months, total: totals.year, members };
  }

  async reportFile(year: number): Promise<{ file: Buffer; name: string }> {
    const data = await this.report(year);
    const file = await reportPdf({ ...data, generatedAt: new Date(), testMode: this.gateway.testMode });
    return { file, name: `NPSI-Funding-Report-${year}.pdf` };
  }

  // ---- Helpers ----------------------------------------------------------------------------------------------

  private async log(
    db: Db,
    paymentId: string | null,
    action: string,
    actor: Actor,
    fromStatus: string | null,
    toStatus: string | null,
    remarks: string | null,
    data?: Record<string, unknown> | null,
    gatewayEventId?: string | null,
  ) {
    await db.npsiFundingAuditLog.create({
      data: {
        id: randomId(),
        paymentId,
        action,
        actorType: actor.type,
        actorId: actor.id ?? null,
        fromStatus,
        toStatus,
        remarks: remarks?.slice(0, 500) ?? null,
        data: (data ?? undefined) as Prisma.InputJsonValue | undefined,
        gatewayEventId: gatewayEventId ?? null,
        ip: actor.ip?.slice(0, 64) ?? null,
      },
    });
  }

  // In-app notice always; an email when SMTP is set up and the member has an email. A failure never undoes the change.
  private async notify(row: NpsiFundingPayment, what: "received" | "approved" | "rejected") {
    const period = `${monthName(row.periodMonth)} ${row.periodYear}`;
    const texts = {
      received: {
        title: "NPSI Funding payment received / भुगतान प्राप्त हुआ",
        message: `We received your ${rupees(row.amount)} contribution for ${period} (${row.reference}). It will be approved after verification. / ${period} के लिए आपका ${rupees(row.amount)} योगदान प्राप्त हुआ; सत्यापन के बाद स्वीकृत होगा।`,
      },
      approved: {
        title: "NPSI Funding contribution approved / योगदान स्वीकृत",
        message: `Your ${rupees(row.amount)} contribution for ${period} (${row.reference}) is approved. Download the receipt from My NPSI Funding. / ${period} का आपका ${rupees(row.amount)} योगदान स्वीकृत हो गया है। रसीद My NPSI Funding से डाउनलोड करें।`,
      },
      rejected: {
        title: "NPSI Funding contribution rejected / योगदान अस्वीकृत",
        message: `Your ${rupees(row.amount)} contribution for ${period} (${row.reference}) was rejected. Reason: ${row.rejectionReason ?? "—"}. You can pay this month again. / ${period} का आपका योगदान अस्वीकृत हुआ। कारण: ${row.rejectionReason ?? "—"}। आप इस महीने का भुगतान फिर से कर सकते हैं।`,
      },
    }[what];
    try {
      await this.db.notification.create({
        data: {
          id: randomId(),
          title: texts.title,
          message: texts.message,
          type: "npsi_funding",
          recipientUserId: row.userId,
          date: new Date(),
          deepLink: MEMBER_PAGE,
        },
      });
      if (what === "received" || !this.mail.isConfigured() || !row.memberEmail) return;
      await this.mail.send({
        to: row.memberEmail,
        ...statusUpdateEmail({ name: row.memberName, title: texts.title, message: texts.message, loginUrl: `${this.config.frontendUrl}${MEMBER_PAGE}` }),
      });
    } catch (error) {
      console.warn(`[npsi-funding] notice for ${row.reference} failed: ${error instanceof Error ? error.message : error}`);
    }
  }
}

const logView = (row: {
  id: string;
  paymentId: string | null;
  action: string;
  actorType: string;
  actorId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  remarks: string | null;
  data: unknown;
  createdAt: Date;
}) => ({
  id: row.id,
  paymentId: row.paymentId,
  action: row.action,
  actorType: row.actorType,
  actorId: row.actorId,
  fromStatus: row.fromStatus,
  toStatus: row.toStatus,
  remarks: row.remarks,
  data: row.data ?? null,
  createdAt: row.createdAt.toISOString(),
});
