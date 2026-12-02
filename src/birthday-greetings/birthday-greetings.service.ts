import { Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { MailService } from "../common/mail/mail.service.js";
import { MessagingService } from "../common/messaging/messaging.service.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { indiaDate } from "../common/validation/fields.js";
import { AppConfigService } from "../config/app-config.service.js";
import { PrismaService } from "../database/prisma.service.js";
import { isBirthdayOn, isHead } from "../home-members/home-members.rules.js";
import { DEFAULT_GREETING, type GreetingTexts, PLACEHOLDERS, renderGreetingEmail, renderGreetingSms } from "./birthday-greeting.template.js";
import type { GreetingSettingsDto, PreviewDto } from "./dto/birthday-greetings.dto.js";

export type Channel = "EMAIL" | "SMS";
const HIDDEN_MEMBER = ["INACTIVE", "Inactive", "REJECTED"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// The Sangathan's logo in the greeting email, from the live website (mail clients load images from the open web, so
// it is always the live address, whichever server sends). If the logo file on the website changes, update this.
export const SANGATHAN_LOGO_URL = "https://npsindore.org/assets/logo-BlIkw541.png";
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 30 * 60 * 1000;
const TICK_MS = 10 * 60 * 1000;
export const NOT_SET_UP = { EMAIL: "Email (SMTP) is not set up on the server.", SMS: "SMS / WhatsApp is not set up on the server." };
export const NO_ADDRESS = { EMAIL: "No email for the member or the family head.", SMS: "No mobile number for the member or the family head." };
export const CHANNEL_OFF = { EMAIL: "Email greetings are switched off.", SMS: "SMS greetings are switched off." };

const tidy = (value: string | null | undefined) => (value || "").replace(/\s+/g, " ").trim();
const email = (value: string | null | undefined) => {
  const text = (value || "").trim().toLowerCase();
  return EMAIL.test(text) ? text : null;
};
const mobile = (value: string | null | undefined) => {
  const digits = (value || "").replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};
// The India-time hour now (0–23).
const indiaHour = (now = new Date()) => new Date(now.getTime() + 5.5 * 3600e3).getUTCHours();

export interface BirthdayPerson {
  memberId: string;
  familyId: string;
  name: string;
  email: string | null;
  emailToHead: boolean;
  mobile: string | null;
  mobileToHead: boolean;
}

// The Sangathan's automatic birthday greeting: every member whose birthday is today (India time, any age, also a
// member still PENDING; not one made INACTIVE) of an ACTIVE family gets an email and an SMS / WhatsApp in their own
// name. When the member has no email or mobile, it goes to the family head's, still addressed to the member. Sent once
// per member, birthday and channel (a unique key), from the hour the admin chose; a failure is retried a few times.
@Injectable()
export class BirthdayGreetingsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly messaging: MessagingService,
    private readonly config: AppConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.birthdayGreetingsJob) return;
    this.timer = setInterval(() => void this.runToday().catch((error) => console.error("[birthday-greetings]", error)), TICK_MS);
    this.timer.unref();
    // A first run shortly after start-up (a deploy in the morning still sends the day's greetings).
    setTimeout(() => void this.runToday().catch((error) => console.error("[birthday-greetings]", error)), 60_000).unref();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private get logoUrl(): string {
    return SANGATHAN_LOGO_URL;
  }

  async settings() {
    const row = await this.prisma.birthdayGreetingSettings.findUnique({ where: { id: "default" } });
    return {
      emailEnabled: row?.emailEnabled ?? true,
      smsEnabled: row?.smsEnabled ?? true,
      sendHour: row?.sendHour ?? 8,
      emailSubject: row?.emailSubject ?? DEFAULT_GREETING.emailSubject,
      emailBody: row?.emailBody ?? DEFAULT_GREETING.emailBody,
      smsText: row?.smsText ?? DEFAULT_GREETING.smsText,
      updatedAt: row?.updatedAt ?? null,
      defaults: DEFAULT_GREETING,
      placeholders: [...PLACEHOLDERS],
      emailConfigured: this.mail.isConfigured(),
      smsChannel: this.messaging.birthdayChannel(),
      // Whether this server sends the day's greetings by itself (live server only, unless BIRTHDAY_GREETINGS_JOB says otherwise).
      automatic: this.config.birthdayGreetingsJob,
      logoUrl: this.logoUrl,
    };
  }

  async saveSettings(dto: GreetingSettingsDto, admin: UserRow) {
    const data = {
      emailEnabled: dto.emailEnabled,
      smsEnabled: dto.smsEnabled,
      sendHour: dto.sendHour,
      emailSubject: dto.emailSubject.trim(),
      emailBody: dto.emailBody.replace(/\r\n/g, "\n").trim(),
      smsText: dto.smsText.trim(),
      updatedById: admin.id,
    };
    await this.prisma.birthdayGreetingSettings.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
    return this.settings();
  }

  // What a greeting looks like with these texts (unsaved edits too), for a sample name.
  preview(dto: PreviewDto) {
    const texts: GreetingTexts = { emailSubject: dto.emailSubject, emailBody: dto.emailBody, smsText: dto.smsText };
    const name = tidy(dto.name) || "राम पाटीदार";
    return { ...renderGreetingEmail(texts, name, this.logoUrl), sms: renderGreetingSms(texts, name) };
  }

  // A test email of the current (unsaved) texts to the admin's own address.
  async sendTest(dto: PreviewDto, admin: UserRow): Promise<{ to: string; sent: boolean; detail: string | null }> {
    const to = email(admin.email);
    if (!to) return { to: "", sent: false, detail: "Your account has no email address." };
    if (!this.mail.isConfigured()) return { to, sent: false, detail: NOT_SET_UP.EMAIL };
    const message = renderGreetingEmail(dto, tidy(dto.name) || tidy(admin.fullName) || "राम पाटीदार", this.logoUrl);
    try {
      await this.mail.send({ to, ...message, subject: `[TEST] ${message.subject}` });
      return { to, sent: true, detail: null };
    } catch (error) {
      return { to, sent: false, detail: error instanceof Error ? error.message.slice(0, 200) : "Send failed" };
    }
  }

  // Today's birthdays (or another day's) and where each greeting goes: the member's own email / mobile, else the head's.
  async birthdayPeople(day = indiaDate()): Promise<BirthdayPerson[]> {
    const members = await this.prisma.familyMember.findMany({
      where: { dob: { not: null }, OR: [{ status: null }, { status: { notIn: HIDDEN_MEMBER } }], family: { status: "ACTIVE" } },
      select: {
        id: true,
        name: true,
        dob: true,
        email: true,
        mobile: true,
        status: true,
        familyId: true,
        family: {
          select: {
            email: true,
            contactNumber: true,
            ownerUserId: true,
            members: { select: { relationship: true, email: true, mobile: true } },
          },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 20000,
    });
    const todays = members.filter((member) => member.dob && isBirthdayOn(member.dob, day));
    const owners = [...new Set(todays.map((member) => member.family.ownerUserId).filter((id): id is string => Boolean(id)))];
    const accounts = owners.length ? await this.prisma.user.findMany({ where: { id: { in: owners } }, select: { id: true, email: true, phone: true } }) : [];
    // The same person saved twice (same name and birth date, even in two families) is greeted once, the ACTIVE copy.
    const seen = new Map<string, (typeof todays)[number]>();
    for (const member of todays) {
      const key = `${tidy(member.name).toLowerCase()}|${member.dob?.toISOString().slice(0, 10)}`;
      const kept = seen.get(key);
      if (!kept || (kept.status !== "ACTIVE" && member.status === "ACTIVE")) seen.set(key, member);
    }
    return [...seen.values()].map((member) => {
      const head = member.family.members.find((row) => isHead(row.relationship));
      const owner = accounts.find((account) => account.id === member.family.ownerUserId);
      const ownEmail = email(member.email);
      const headEmail = email(member.family.email) || email(head?.email) || email(owner?.email);
      const ownMobile = mobile(member.mobile);
      const headMobile = mobile(member.family.contactNumber) || mobile(head?.mobile) || mobile(owner?.phone);
      return {
        memberId: member.id,
        familyId: member.familyId,
        name: tidy(member.name),
        email: ownEmail || headEmail,
        emailToHead: !ownEmail && Boolean(headEmail),
        mobile: ownMobile || headMobile,
        mobileToHead: !ownMobile && Boolean(headMobile),
      };
    });
  }

  // Sends the day's greetings that are due: from the admin's hour (India time), or at once when forced (admin
  // "Send now"). Safe to call any number of times and on several servers: each greeting is claimed by a unique key.
  async runToday(force = false): Promise<{ date: string; due: boolean; sent: number; failed: number; skipped: number }> {
    const date = indiaDate();
    const settings = await this.settings();
    if (!force && indiaHour() < settings.sendHour) return { date, due: false, sent: 0, failed: 0, skipped: 0 };
    if (this.running) return { date, due: true, sent: 0, failed: 0, skipped: 0 };
    this.running = true;
    const tally = { sent: 0, failed: 0, skipped: 0 };
    try {
      const people = await this.birthdayPeople(date);
      for (const person of people) {
        for (const channel of ["EMAIL", "SMS"] as Channel[]) {
          const result = await this.deliver(person, channel, date, settings);
          if (result) tally[result] += 1;
        }
      }
    } finally {
      this.running = false;
    }
    return { date, due: true, ...tally };
  }

  // One greeting on one channel, at most once. Returns what happened, or null when it was already done.
  private async deliver(
    person: BirthdayPerson,
    channel: Channel,
    date: string,
    settings: Awaited<ReturnType<BirthdayGreetingsService["settings"]>>,
  ): Promise<"sent" | "failed" | "skipped" | null> {
    const birthdayDate = new Date(`${date}T00:00:00Z`);
    const key = { memberId_birthdayDate_channel: { memberId: person.memberId, birthdayDate, channel } };
    const recipient = channel === "EMAIL" ? person.email : person.mobile;
    const toHead = channel === "EMAIL" ? person.emailToHead : person.mobileToHead;
    const existing = await this.prisma.birthdayGreeting.findUnique({ where: key });
    if (existing) {
      const retry = existing.status === "FAILED" && existing.attempts < MAX_ATTEMPTS && Date.now() - existing.updatedAt.getTime() > RETRY_AFTER_MS;
      if (!retry) return null;
      const claimed = await this.prisma.birthdayGreeting.updateMany({
        where: { id: existing.id, status: "FAILED", attempts: existing.attempts },
        data: { status: "PENDING", attempts: existing.attempts + 1, recipient, sentToHead: toHead },
      });
      if (!claimed.count) return null;
    } else {
      try {
        await this.prisma.birthdayGreeting.create({
          data: {
            id: randomId(),
            memberId: person.memberId,
            familyId: person.familyId,
            birthdayDate,
            channel,
            recipient,
            sentToHead: toHead,
            status: "PENDING",
            attempts: 1,
          },
        });
      } catch {
        return null; // another run claimed it at the same moment
      }
    }
    const finish = (status: "SENT" | "FAILED" | "SKIPPED", detail: string | null) =>
      this.prisma.birthdayGreeting.update({ where: key, data: { status, detail: detail?.slice(0, 255) ?? null } });

    const enabled = channel === "EMAIL" ? settings.emailEnabled : settings.smsEnabled;
    if (!enabled) return finish("SKIPPED", CHANNEL_OFF[channel]).then(() => "skipped");
    if (!recipient) return finish("SKIPPED", NO_ADDRESS[channel]).then(() => "skipped");
    try {
      if (channel === "EMAIL") {
        if (!this.mail.isConfigured()) return finish("SKIPPED", NOT_SET_UP.EMAIL).then(() => "skipped");
        await this.mail.send({ to: recipient, ...renderGreetingEmail(settings, person.name, this.logoUrl) });
        await finish("SENT", toHead ? "Sent to the family head's email" : null);
        return "sent";
      }
      if (!this.messaging.birthdayChannel()) return finish("SKIPPED", NOT_SET_UP.SMS).then(() => "skipped");
      const via = await this.messaging.sendBirthday(recipient, person.name, renderGreetingSms(settings, person.name));
      if (!via) {
        await finish("FAILED", "The SMS provider did not accept the message.");
        return "failed";
      }
      await finish("SENT", `${via === "SMS" ? "SMS" : "WhatsApp"}${toHead ? " · to the family head's mobile" : ""}`);
      return "sent";
    } catch (error) {
      await finish("FAILED", error instanceof Error ? error.message : "Send failed");
      return "failed";
    }
  }

  // Admin → Birthday Greetings: the day's birthdays with where each greeting goes and what happened.
  async day(date = indiaDate()) {
    const [people, log, settings] = await Promise.all([
      this.birthdayPeople(date),
      this.prisma.birthdayGreeting.findMany({ where: { birthdayDate: new Date(`${date}T00:00:00Z`) } }),
      this.settings(),
    ]);
    const status = (memberId: string, channel: Channel) => {
      const row = log.find((entry) => entry.memberId === memberId && entry.channel === channel);
      return row
        ? { status: row.status, detail: row.detail, at: row.updatedAt, attempts: row.attempts }
        : { status: "WAITING", detail: null, at: null, attempts: 0 };
    };
    return {
      date,
      sendHour: settings.sendHour,
      people: people.map((person) => ({
        ...person,
        emailStatus: status(person.memberId, "EMAIL"),
        smsStatus: status(person.memberId, "SMS"),
      })),
    };
  }
}
