import { Injectable } from "@nestjs/common";
import { MailService } from "../common/mail/mail.service.js";
import { MessagingService } from "../common/messaging/messaging.service.js";
import { randomId } from "../common/utils/crypto.js";
import { AppConfigService } from "../config/app-config.service.js";
import { PrismaService } from "../database/prisma.service.js";
import { isHead } from "../home-members/home-members.rules.js";
import { type AlertKind, type AlertMessage, type AlertRecipient, uniqueRecipients } from "./community-alerts.rules.js";

const ACTIVE_FAMILY = ["ACTIVE", "Active", "active"];
// Messages go out a few at a time so the mail server and MSG91 aren't flooded.
const CONCURRENCY = 5;

export type AlertAudience = { familyHeads: boolean; donors: boolean };
export type AlertInput = {
  kind: AlertKind;
  sourceId: string;
  sourceRef: string;
  createdById: string;
  audience: AlertAudience;
  message: AlertMessage;
  // The person who asked: not sent their own alert.
  exclude?: { emails?: (string | null)[]; mobiles?: (string | null)[] };
};

// Community alerts (owner, 2026-12-30): one blood requirement or travel request reaches every family head of an
// active family (the family's registration email / mobile, else the head member's) and, for blood, every available
// donor — by email and by SMS (DLT flow) or WhatsApp. Sending runs in the background after the request is saved and is
// recorded in community_alerts. With COMMUNITY_ALERTS_ENABLED off (local and test servers) nothing is sent: the alert
// is recorded as DRY_RUN with the number of people it would have reached.
@Injectable()
export class CommunityAlertsService {
  constructor(
    private readonly db: PrismaService,
    private readonly config: AppConfigService,
    private readonly mail: MailService,
    private readonly messaging: MessagingService,
  ) {}

  async recipients(audience: AlertAudience, exclude: AlertInput["exclude"] = {}): Promise<AlertRecipient[]> {
    const rows: AlertRecipient[] = [];
    if (audience.familyHeads) {
      const families = await this.db.family.findMany({
        where: { status: { in: ACTIVE_FAMILY } },
        select: {
          headName: true,
          email: true,
          contactDigits: true,
          contactNumber: true,
          members: { select: { relationship: true, name: true, email: true, mobileDigits: true } },
        },
        orderBy: { id: "asc" },
      });
      for (const family of families) {
        const head = family.members.find((member) => isHead(member.relationship));
        rows.push({
          name: head?.name || family.headName,
          email: family.email || head?.email || null,
          mobile: family.contactDigits || family.contactNumber || head?.mobileDigits || null,
        });
      }
    }
    if (audience.donors) {
      const donors = await this.db.bloodDonor.findMany({
        where: { available: true },
        select: { userId: true, name: true, mobile: true },
        orderBy: { id: "asc" },
      });
      const users = await this.db.user.findMany({
        where: { id: { in: donors.map((donor) => donor.userId) } },
        select: { id: true, email: true, phone: true, fullName: true },
      });
      const byId = new Map(users.map((user) => [user.id, user]));
      for (const donor of donors) {
        const user = byId.get(donor.userId);
        rows.push({ name: donor.name || user?.fullName || null, email: user?.email || null, mobile: donor.mobile || user?.phone || null });
      }
    }
    return uniqueRecipients(rows, exclude);
  }

  // Records the alert and starts sending; returns at once with how many people it goes to.
  async send(input: AlertInput): Promise<{ id: string; recipients: number; mode: "SENT" | "DRY_RUN" }> {
    const people = await this.recipients(input.audience, input.exclude);
    const enabled = this.config.communityAlertsEnabled;
    const channel = this.messaging.alertChannel(input.message.smsTemplateId);
    const alert = await this.db.communityAlert.create({
      data: {
        id: randomId(),
        kind: input.kind,
        sourceId: input.sourceId,
        sourceRef: input.sourceRef,
        createdById: input.createdById,
        mode: enabled ? "SENT" : "DRY_RUN",
        status: enabled ? "RUNNING" : "DONE",
        recipients: people.length,
        mobileChannel: enabled ? (channel ?? "NONE") : "NONE",
        finishedAt: enabled ? null : new Date(),
      },
    });
    if (enabled)
      void this.deliver(alert.id, people, input.message).catch((error) =>
        console.error("[alerts] delivery failed:", error instanceof Error ? error.message : error),
      );
    return { id: alert.id, recipients: people.length, mode: enabled ? "SENT" : "DRY_RUN" };
  }

  // Sends to everyone, a few at a time, and records the counts. Never logs contacts (PII).
  async deliver(alertId: string, people: AlertRecipient[], message: AlertMessage): Promise<void> {
    const counts = { emailsSent: 0, emailsFailed: 0, mobilesSent: 0, mobilesFailed: 0 };
    const mailOn = this.mail.isConfigured();
    const mobileOn = this.messaging.alertChannel(message.smsTemplateId) !== null;
    let next = 0;
    const worker = async () => {
      while (next < people.length) {
        const person = people[next];
        next += 1;
        if (person.email && mailOn) {
          try {
            await this.mail.send({ to: person.email, subject: message.subject, html: message.html, text: message.text });
            counts.emailsSent += 1;
          } catch {
            counts.emailsFailed += 1;
          }
        }
        if (person.mobile && mobileOn) {
          const ok = await this.messaging.sendAlert(person.mobile, message.smsTemplateId, message.smsVars, message.whatsapp).catch(() => false);
          if (ok) counts.mobilesSent += 1;
          else counts.mobilesFailed += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, people.length) }, worker));
    await this.db.communityAlert.update({ where: { id: alertId }, data: { ...counts, status: "DONE", finishedAt: new Date() } });
  }

  // Admin: the latest alerts, optionally for one kind or one request.
  async list(query: { kind?: string; sourceId?: string; limit?: number }) {
    const rows = await this.db.communityAlert.findMany({
      where: { ...(query.kind ? { kind: query.kind } : {}), ...(query.sourceId ? { sourceId: query.sourceId } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: Math.min(Math.max(query.limit ?? 100, 1), 500),
    });
    return { enabled: this.config.communityAlertsEnabled, alerts: rows };
  }

  // How many requests of this kind the member sent in the last 24 hours (each one reaches every family head).
  countRecent(kind: AlertKind, userId: string): Promise<number> {
    return this.db.communityAlert.count({ where: { kind, createdById: userId, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
  }
}
