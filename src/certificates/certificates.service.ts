import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ApiError } from "../common/filters/api-error.js";
import { MailService } from "../common/mail/mail.service.js";
import { MessagingService } from "../common/messaging/messaging.service.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { AppConfigService } from "../config/app-config.service.js";
import { PrismaService } from "../database/prisma.service.js";
import { isHead } from "../home-members/home-members.rules.js";
import { type CertificateData, certificatePdf } from "./certificate.pdf.js";
import type { CertificateSettingsDto, CertificateTextsDto } from "./certificates.dto.js";

export type CertificateKind = "FAMILY" | "STUDENT";
export const SANGATHAN_FULL = "निमाड़ पाटीदार संगठन, इंदौर (NPSI)";
export const WEBSITE = "www.npsindore.org";
export const DEFAULT_CERTIFICATE = {
  certifyLine: "यह प्रमाणित किया जाता है कि श्री / श्रीमती",
  bodyLine1: "को निमाड़ पाटीदार संगठन, इंदौर (NPSI) की सदस्यता हेतु पंजीकृत किया गया है।",
  bodyLine2: "आपके सहयोग और सहभागिता के लिए हार्दिक स्वागत एवं शुभकामनाएँ।",
  signatoryTitle: "संयोजक",
  signatoryName: "",
};
export const CERTIFICATE_NOT_FOUND = "No approved registration with this number.";
const LOGO_URL = "https://npsindore.org/assets/logo-BlIkw541.png";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tidy = (value: string | null | undefined) => (value || "").replace(/\s+/g, " ").trim();
const email = (value: string | null | undefined) => {
  const text = (value || "").trim().toLowerCase();
  return EMAIL.test(text) ? text : null;
};
const mobile = (value: string | null | undefined) => {
  const digits = (value || "").replace(/\D/g, "").slice(-10);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
};
const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }) as Record<string, string>)[ch]);

export interface CertificateHolder {
  kind: CertificateKind;
  number: string;
  name: string;
  date: Date;
  email: string | null;
  mobile: string | null;
  village: string | null;
}

// Membership Registration Certificates (Admin → Registration Certificates, super admin). Every approved family (in
// the head's name) and student has one, numbered with the family / student id and dated with the registration. On
// approval it is emailed as a PDF (if the admin keeps that on); the admin downloads it (PDF, JPG in the browser),
// emails it again or shares it by WhatsApp. A random token gives the PDF a link for WhatsApp document messages.
@Injectable()
export class CertificatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly messaging: MessagingService,
    private readonly config: AppConfigService,
  ) {}

  async settings() {
    const row = await this.prisma.certificateSettings.findUnique({ where: { id: "default" } });
    return {
      autoEmail: row?.autoEmail ?? true,
      certifyLine: row?.certifyLine ?? DEFAULT_CERTIFICATE.certifyLine,
      bodyLine1: row?.bodyLine1 ?? DEFAULT_CERTIFICATE.bodyLine1,
      bodyLine2: row?.bodyLine2 ?? DEFAULT_CERTIFICATE.bodyLine2,
      signatoryTitle: row?.signatoryTitle ?? DEFAULT_CERTIFICATE.signatoryTitle,
      signatoryName: row?.signatoryName ?? DEFAULT_CERTIFICATE.signatoryName,
      defaults: DEFAULT_CERTIFICATE,
      emailConfigured: this.mail.isConfigured(),
      whatsappConfigured: this.messaging.certificateReady() && Boolean(this.config.publicApiUrl),
      whatsappSender: this.messaging.certificateSender(),
    };
  }

  async saveSettings(dto: CertificateSettingsDto, admin: UserRow) {
    const data = {
      autoEmail: dto.autoEmail,
      certifyLine: tidy(dto.certifyLine),
      bodyLine1: tidy(dto.bodyLine1),
      bodyLine2: tidy(dto.bodyLine2),
      signatoryTitle: tidy(dto.signatoryTitle),
      signatoryName: tidy(dto.signatoryName) || null,
      updatedById: admin.id,
    };
    await this.prisma.certificateSettings.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
    return this.settings();
  }

  // Every approved family (the head) and student, newest first, with the certificate's email / WhatsApp status.
  async list() {
    const [families, students, certificates] = await Promise.all([
      this.prisma.family.findMany({
        where: { status: "ACTIVE" },
        select: {
          familyId: true,
          headName: true,
          registrationDate: true,
          createdAt: true,
          email: true,
          contactNumber: true,
          village: true,
          nativePlace: true,
          ownerUserId: true,
          members: { select: { name: true, relationship: true, email: true, mobile: true } },
        },
        take: 20000,
      }),
      this.prisma.student.findMany({
        where: { status: { in: ["ACTIVE", "Active", "APPROVED"] }, studentId: { not: null } },
        select: { studentId: true, studentName: true, registrationDate: true, createdAt: true, email: true, mobile: true },
        take: 20000,
      }),
      this.prisma.registrationCertificate.findMany(),
    ]);
    const holders: CertificateHolder[] = [
      ...families.filter((f) => f.familyId).map((f) => this.familyHolder(f)),
      ...students.map((s) => this.studentHolder(s)),
    ];
    return holders
      .map((holder) => {
        const cert = certificates.find((c) => c.kind === holder.kind && c.recordId === holder.number);
        return {
          ...holder,
          emailedAt: cert?.emailedAt ?? null,
          emailedTo: cert?.emailedTo ?? null,
          emailStatus: cert?.emailStatus ?? null,
          emailDetail: cert?.emailDetail ?? null,
          whatsappAt: cert?.whatsappAt ?? null,
        };
      })
      .sort((a, b) => b.date.getTime() - a.date.getTime());
  }

  private familyHolder(f: {
    familyId: string | null;
    headName: string | null;
    registrationDate: Date | null;
    createdAt: Date;
    email: string | null;
    contactNumber: string | null;
    village: string | null;
    nativePlace: string | null;
    members: { name: string; relationship: string; email: string | null; mobile: string | null }[];
  }): CertificateHolder {
    const head = f.members.find((m) => isHead(m.relationship));
    return {
      kind: "FAMILY",
      number: f.familyId as string,
      name: tidy(head?.name || f.headName) || (f.familyId as string),
      date: f.registrationDate ?? f.createdAt,
      email: email(f.email) || email(head?.email),
      mobile: mobile(f.contactNumber) || mobile(head?.mobile),
      village: tidy(f.village || f.nativePlace) || null,
    };
  }

  private studentHolder(s: {
    studentId: string | null;
    studentName: string;
    registrationDate: Date | null;
    createdAt: Date;
    email: string | null;
    mobile: string | null;
  }): CertificateHolder {
    return {
      kind: "STUDENT",
      number: s.studentId as string,
      name: tidy(s.studentName),
      date: s.registrationDate ?? s.createdAt,
      email: email(s.email),
      mobile: mobile(s.mobile),
      village: null,
    };
  }

  async holder(kind: CertificateKind, number: string): Promise<CertificateHolder> {
    if (kind === "FAMILY") {
      const f = await this.prisma.family.findFirst({
        where: { familyId: number, status: "ACTIVE" },
        select: {
          familyId: true,
          headName: true,
          registrationDate: true,
          createdAt: true,
          email: true,
          contactNumber: true,
          village: true,
          nativePlace: true,
          ownerUserId: true,
          members: { select: { name: true, relationship: true, email: true, mobile: true } },
        },
      });
      if (!f) throw new ApiError(404, CERTIFICATE_NOT_FOUND);
      const holder = this.familyHolder(f);
      if (!holder.email && f.ownerUserId) {
        const owner = await this.prisma.user.findUnique({ where: { id: f.ownerUserId }, select: { email: true, phone: true } });
        holder.email = email(owner?.email);
        holder.mobile = holder.mobile || mobile(owner?.phone);
      }
      return holder;
    }
    const s = await this.prisma.student.findFirst({
      where: { studentId: number },
      select: { studentId: true, studentName: true, registrationDate: true, createdAt: true, email: true, mobile: true },
    });
    if (!s) throw new ApiError(404, CERTIFICATE_NOT_FOUND);
    return this.studentHolder(s);
  }

  // The certificate's row (made the first time), for its token and status.
  private async record(kind: CertificateKind, number: string) {
    const existing = await this.prisma.registrationCertificate.findUnique({ where: { kind_recordId: { kind, recordId: number } } });
    if (existing) return existing;
    try {
      return await this.prisma.registrationCertificate.create({
        data: { id: randomId(), kind, recordId: number, token: randomBytes(24).toString("hex") },
      });
    } catch {
      return this.prisma.registrationCertificate.findUniqueOrThrow({ where: { kind_recordId: { kind, recordId: number } } });
    }
  }

  async pdf(kind: CertificateKind, number: string, texts?: CertificateTextsDto & { name?: string }): Promise<{ filename: string; content: Buffer }> {
    const holder = await this.holder(kind, number);
    return { filename: this.filename(holder), content: await this.render(holder, texts) };
  }

  // A sample certificate with these (unsaved) texts, for the admin's preview.
  async preview(texts: CertificateTextsDto & { name?: string }): Promise<Buffer> {
    return this.render(
      { kind: "FAMILY", number: "NPSI-FAM-000123", name: tidy(texts.name) || "राम पाटीदार", date: new Date(), email: null, mobile: null, village: null },
      texts,
    );
  }

  // The PDF behind a certificate's link (WhatsApp document messages): only with its unguessable token.
  async pdfByToken(token: string): Promise<{ filename: string; content: Buffer }> {
    const cert = /^[0-9a-f]{48}$/.test(token) ? await this.prisma.registrationCertificate.findUnique({ where: { token } }) : null;
    if (!cert) throw new ApiError(404, "Certificate not found.");
    return this.pdf(cert.kind as CertificateKind, cert.recordId);
  }

  private filename(holder: CertificateHolder) {
    return `NPSI-Registration-Certificate-${holder.number}.pdf`;
  }

  private async render(holder: CertificateHolder, texts?: Partial<CertificateTextsDto>): Promise<Buffer> {
    const saved = await this.settings();
    const pick = (key: keyof CertificateTextsDto) => tidy(texts?.[key] ?? "") || saved[key] || "";
    const data: CertificateData = {
      name: holder.name,
      number: holder.number,
      date: holder.date,
      certifyLine: pick("certifyLine"),
      bodyLine1: pick("bodyLine1"),
      bodyLine2: pick("bodyLine2"),
      signatoryTitle: pick("signatoryTitle"),
      signatoryName: texts ? tidy(texts.signatoryName) : saved.signatoryName,
      sangathan: SANGATHAN_FULL,
      website: WEBSITE,
    };
    return certificatePdf(data);
  }

  // Emails the certificate (PDF attached) to the member. Records the result; returns it.
  async email(kind: CertificateKind, number: string): Promise<{ sent: boolean; to: string | null; detail: string | null }> {
    const holder = await this.holder(kind, number);
    const cert = await this.record(kind, number);
    const finish = async (status: "SENT" | "FAILED" | "SKIPPED", to: string | null, detail: string | null) => {
      await this.prisma.registrationCertificate.update({
        where: { id: cert.id },
        data: { emailStatus: status, emailedTo: to, emailDetail: detail?.slice(0, 255) ?? null, ...(status === "SENT" ? { emailedAt: new Date() } : {}) },
      });
      return { sent: status === "SENT", to, detail };
    };
    if (!holder.email) return finish("SKIPPED", null, "No email address for this member.");
    if (!this.mail.isConfigured()) return finish("SKIPPED", holder.email, "Email (SMTP) is not set up on the server.");
    try {
      const content = await this.render(holder);
      await this.mail.send({
        to: holder.email,
        subject: `🎉 ${SANGATHAN_FULL} — पंजीकरण प्रमाणपत्र / Registration Certificate (${holder.number})`,
        html: this.emailHtml(holder),
        text: `प्रिय ${holder.name} जी,\n\n${SANGATHAN_FULL} की सदस्यता हेतु आपका पंजीकरण हो गया है (पंजीकरण संख्या: ${holder.number})। आपका पंजीकरण प्रमाणपत्र इस ईमेल के साथ संलग्न है।\n\nसादर,\n${SANGATHAN_FULL}\n${WEBSITE}`,
        attachments: [{ filename: this.filename(holder), content, contentType: "application/pdf" }],
      });
      return finish("SENT", holder.email, null);
    } catch (error) {
      return finish("FAILED", holder.email, error instanceof Error ? error.message : "Send failed");
    }
  }

  // After an approval (best effort, never blocks the approval): the new member gets their certificate by email, and
  // by WhatsApp when that is set up, unless the admin switched automatic emails off.
  async issueForApproval(kind: CertificateKind, number: string): Promise<void> {
    try {
      await this.record(kind, number);
      if (!(await this.settings()).autoEmail) return;
      await this.email(kind, number);
      await this.whatsapp(kind, number).catch(() => undefined);
    } catch (error) {
      console.error("[certificates] issue failed:", error instanceof Error ? error.message : error);
    }
  }

  // A member added the email or mobile their account was missing: their family / student certificate goes out now if
  // it never reached them that way (unless the super admin turned automatic sending off). Never fails the caller.
  async deliverToAccount(userId: string): Promise<void> {
    try {
      if (!(await this.settings()).autoEmail) return;
      const [family, student] = await Promise.all([
        this.prisma.family.findFirst({ where: { ownerUserId: userId, status: "ACTIVE", familyId: { not: null } }, select: { familyId: true } }),
        this.prisma.student.findFirst({
          where: { userId, status: { in: ["ACTIVE", "Active", "APPROVED"] }, studentId: { not: null } },
          select: { studentId: true },
        }),
      ]);
      const records: [CertificateKind, string | null | undefined][] = [
        ["FAMILY", family?.familyId],
        ["STUDENT", student?.studentId],
      ];
      for (const [kind, number] of records) {
        if (!number) continue;
        const cert = await this.record(kind, number);
        if (cert.emailStatus !== "SENT") await this.email(kind, number);
        if (!cert.whatsappAt) await this.whatsapp(kind, number).catch(() => undefined);
      }
    } catch (error) {
      console.error("[certificates] delivery after a contact change failed:", error instanceof Error ? error.message : error);
    }
  }

  // WhatsApp: through the API when set up (document message with the PDF link); otherwise the admin page shares it by
  // hand and calls this with manual=true just to record when.
  async whatsapp(kind: CertificateKind, number: string, manual = false): Promise<{ sent: boolean; detail: string | null }> {
    const holder = await this.holder(kind, number);
    const cert = await this.record(kind, number);
    if (manual) {
      await this.prisma.registrationCertificate.update({ where: { id: cert.id }, data: { whatsappAt: new Date() } });
      return { sent: true, detail: null };
    }
    const base = this.config.publicApiUrl;
    if (!this.messaging.certificateReady() || !base) return { sent: false, detail: "WhatsApp sending is not set up on the server." };
    if (!holder.mobile) return { sent: false, detail: "No mobile number for this member." };
    const sent = await this.messaging.sendCertificate(holder.mobile, holder.name, `${base}/api/v1/certificate-files/${cert.token}`, this.filename(holder));
    if (sent) await this.prisma.registrationCertificate.update({ where: { id: cert.id }, data: { whatsappAt: new Date() } });
    return { sent, detail: sent ? null : "The WhatsApp provider did not accept the message." };
  }

  private emailHtml(holder: CertificateHolder) {
    return `
<div style="background:#F7F3EA;padding:28px 12px;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E6C86E;">
    <div style="background:#1d2f78;padding:22px 20px 18px;text-align:center;">
      <img src="${LOGO_URL}" width="120" alt="${esc(SANGATHAN_FULL)}" style="display:block;margin:0 auto 10px;width:120px;max-width:40%;height:auto;border-radius:10px;" />
      <div style="color:#f1d48a;font-size:19px;font-weight:bold;">${esc(SANGATHAN_FULL)}</div>
      <div style="color:#ffffff;font-size:13px;margin-top:4px;">${WEBSITE}</div>
    </div>
    <div style="padding:26px 24px;color:#1d2f78;font-size:15px;line-height:1.8;">
      <p style="margin:0 0 14px;">प्रिय <strong>${esc(holder.name)}</strong> जी,</p>
      <p style="margin:0 0 14px;">${esc(SANGATHAN_FULL)} की सदस्यता हेतु आपका पंजीकरण सफलतापूर्वक हो गया है। 🎉</p>
      <div style="margin:18px 0;padding:14px 16px;border:1px solid #c9962b;border-radius:12px;background:#fff6dc;">
        <div><strong>पंजीकरण संख्या:</strong> ${esc(holder.number)}</div>
        <div><strong>पंजीकरण दिनांक:</strong> ${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).format(holder.date)}</div>
      </div>
      <p style="margin:0 0 14px;">आपका <strong>पंजीकरण प्रमाणपत्र (Registration Certificate)</strong> इस ईमेल के साथ PDF में संलग्न है। आप इसे डाउनलोड करके प्रिंट भी कर सकते हैं।</p>
      <p style="margin:0 0 14px;">आपके सहयोग और सहभागिता के लिए हार्दिक स्वागत एवं शुभकामनाएँ।</p>
      <p style="margin:0;">सादर,<br/>${esc(SANGATHAN_FULL)}</p>
    </div>
  </div>
</div>`;
  }
}
