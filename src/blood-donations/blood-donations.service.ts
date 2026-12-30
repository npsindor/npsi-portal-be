import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { mobile10 } from "../blood-help/blood-help.rules.js";
import { certificatePdf } from "../certificates/certificate.pdf.js";
import { CertificatesService, SANGATHAN_FULL, WEBSITE } from "../certificates/certificates.service.js";
import { communityAccount } from "../common/eligibility/community-account.js";
import { ApiError } from "../common/filters/api-error.js";
import { MailService } from "../common/mail/mail.service.js";
import { MessagingService } from "../common/messaging/messaging.service.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { isUniqueViolation } from "../common/utils/display-ids.js";
import { assertNoMarkup } from "../common/utils/markup.js";
import { indiaDate } from "../common/validation/fields.js";
import { AppConfigService } from "../config/app-config.service.js";
import { PrismaService } from "../database/prisma.service.js";
import type { BloodDonation } from "../generated/prisma/client.js";
import type { BloodDonationDto, CourierDto, DonationListDto, DonationReviewDto } from "./blood-donations.dto.js";
import {
  BLOOD_CERTIFICATE,
  bloodBodyLine,
  type CourierStatus,
  courierDates,
  DONATED_ON_ERROR,
  DUPLICATE_ERROR,
  donatedOnValid,
  NOT_CONFIRMED,
  NOT_FOUND,
  nextCertificateNo,
  REJECT_NEEDS_REMARKS,
} from "./blood-donations.rules.js";

export const MEMBERS_ONLY = "BLOOD_MEMBERS_ONLY";
const day = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : null);
const reference = () => `BD-${randomBytes(4).toString("hex").toUpperCase()}`;
const esc = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }) as Record<string, string>)[ch]);

// Blood donations (owner, 2026-12-30). A registered member reports "I donated blood" (date, hospital / camp, postal
// address); the admin confirms it in Admin → Blood Donations. A confirmed donation gets a numbered Blood Donation
// Certificate (BDC-<year>-<serial>, the Registration Certificate's design) emailed as a PDF and sent on WhatsApp when
// set up, as registration certificates are; the admin prints it and records the courier to the postal address. The
// donor's "last donation date" is moved forward on confirmation.
@Injectable()
export class BloodDonationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly certificates: CertificatesService,
    private readonly mail: MailService,
    private readonly messaging: MessagingService,
    private readonly config: AppConfigService,
  ) {}

  private async member(user: UserRow | null) {
    const account = await communityAccount(this.db, user);
    if (!account || !user) throw new ApiError(403, MEMBERS_ONLY);
    return { account, user };
  }

  // ---- Member ------------------------------------------------------------------------------------------------

  // The form's starting values (from the member's records) and their reported donations.
  async mine(viewer: UserRow) {
    const { account, user } = await this.member(viewer);
    const [donor, family, rows] = await Promise.all([
      this.db.bloodDonor.findUnique({ where: { userId: user.id } }),
      account.familyId ? this.db.family.findUnique({ where: { familyId: account.familyId }, select: { address: true, city: true, pincode: true } }) : null,
      this.db.bloodDonation.findMany({ where: { userId: user.id }, orderBy: [{ donatedOn: "desc" }, { id: "desc" }], take: 100 }),
    ]);
    const pincode = String(family?.pincode ?? "").replace(/\D/g, "");
    return {
      profile: {
        donorName: donor?.name || user.fullName || "",
        mobile: donor?.mobile || mobile10(user.phone) || account.mobiles[0] || "",
        email: user.email || "",
        bloodGroup: donor?.bloodGroup || "",
        city: donor?.city || family?.city || "",
        postalAddress: family?.address || "",
        pincode: /^[1-9]\d{5}$/.test(pincode) ? pincode : "",
      },
      donations: rows.map((row) => this.view(row, false)),
    };
  }

  async report(viewer: UserRow, dto: BloodDonationDto) {
    const { user } = await this.member(viewer);
    assertNoMarkup(dto);
    const mobile = mobile10(dto.mobile);
    if (!mobile) throw new ApiError(400, "Enter a valid 10-digit mobile number.");
    if (!donatedOnValid(dto.donatedOn, indiaDate())) throw new ApiError(400, DONATED_ON_ERROR);
    const donatedOn = new Date(`${dto.donatedOn}T00:00:00Z`);
    if (await this.db.bloodDonation.findFirst({ where: { userId: user.id, donatedOn, status: { not: "REJECTED" } }, select: { id: true } }))
      throw new ApiError(409, DUPLICATE_ERROR);
    const request = dto.bloodRequestId ? await this.db.bloodRequest.findUnique({ where: { id: dto.bloodRequestId }, select: { id: true } }) : null;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const row = await this.db.bloodDonation.create({
          data: {
            id: randomId(),
            reference: reference(),
            userId: user.id,
            donorName: dto.donorName.trim(),
            mobile,
            email: dto.email?.toLowerCase() || null,
            bloodGroup: dto.bloodGroup,
            donatedOn,
            place: dto.place.trim(),
            city: dto.city.trim(),
            units: dto.units ?? 1,
            bloodRequestId: request?.id ?? null,
            notes: dto.notes?.trim() || null,
            postalAddress: dto.postalAddress.trim(),
            pincode: dto.pincode,
          },
        });
        return this.view(row, false);
      } catch (error) {
        if (attempt >= 3 || !isUniqueViolation(error)) throw error;
      }
    }
  }

  // ---- Admin -------------------------------------------------------------------------------------------------

  async list(query: DonationListDto) {
    const rows = await this.db.bloodDonation.findMany({
      where: query.status ? { status: query.status } : {},
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2000,
    });
    const [pending, confirmed, rejected] = await Promise.all(
      ["PENDING", "CONFIRMED", "REJECTED"].map((status) => this.db.bloodDonation.count({ where: { status } })),
    );
    return {
      donations: rows.map((row) => this.view(row, true)),
      counts: { PENDING: pending, CONFIRMED: confirmed, REJECTED: rejected },
      emailConfigured: this.mail.isConfigured(),
      whatsappConfigured: this.messaging.certificateReady() && Boolean(this.config.publicApiUrl),
    };
  }

  private async find(id: string) {
    const row = await this.db.bloodDonation.findUnique({ where: { id } });
    if (!row) throw new ApiError(404, NOT_FOUND);
    return row;
  }

  // Confirm (gives the certificate number, moves the donor's last donation date, sends the certificate) or reject.
  async review(id: string, dto: DonationReviewDto, admin: UserRow) {
    const row = await this.find(id);
    if (dto.decision === "REJECTED") {
      if (!dto.remarks?.trim()) throw new ApiError(400, REJECT_NEEDS_REMARKS);
      if (row.status === "CONFIRMED") throw new ApiError(409, "A confirmed donation can't be rejected.");
      const updated = await this.db.bloodDonation.update({
        where: { id },
        data: { status: "REJECTED", adminRemarks: dto.remarks.trim(), reviewedById: admin.id, reviewedAt: new Date() },
      });
      return { donation: this.view(updated, true), email: null, whatsapp: null };
    }
    if (row.status === "CONFIRMED") return { donation: this.view(row, true), email: null, whatsapp: null };
    const year = Number(indiaDate().slice(0, 4));
    let updated: BloodDonation | null = null;
    for (let attempt = 1; !updated; attempt += 1) {
      const taken = await this.db.bloodDonation.findMany({ where: { certificateNo: { startsWith: `BDC-${year}-` } }, select: { certificateNo: true } });
      try {
        updated = await this.db.$transaction(async (tx) => {
          const saved = await tx.bloodDonation.update({
            where: { id },
            data: {
              status: "CONFIRMED",
              adminRemarks: dto.remarks?.trim() || null,
              reviewedById: admin.id,
              reviewedAt: new Date(),
              certificateNo: nextCertificateNo(
                year,
                taken.map((t) => t.certificateNo),
              ),
              certToken: randomBytes(24).toString("hex"),
            },
          });
          const donor = await tx.bloodDonor.findUnique({ where: { userId: row.userId } });
          if (donor && (!donor.lastDonationDate || donor.lastDonationDate < row.donatedOn))
            await tx.bloodDonor.update({ where: { userId: row.userId }, data: { lastDonationDate: row.donatedOn } });
          return saved;
        });
      } catch (error) {
        if (attempt >= 3 || !isUniqueViolation(error)) throw error;
      }
    }
    // Sent as registration certificates are: by email, and by WhatsApp when set up (never fails the confirmation).
    const auto = (await this.certificates.settings()).autoEmail;
    const email = auto ? await this.email(id).catch(() => null) : null;
    const whatsapp = auto ? await this.whatsapp(id).catch(() => null) : null;
    return { donation: this.view(await this.find(id), true), email, whatsapp };
  }

  async courier(id: string, dto: CourierDto) {
    const row = await this.find(id);
    if (row.status !== "CONFIRMED") throw new ApiError(409, NOT_CONFIRMED);
    assertNoMarkup(dto);
    const status = dto.courierStatus as CourierStatus;
    const updated = await this.db.bloodDonation.update({
      where: { id },
      data: {
        courierStatus: status,
        courierName: dto.courierName ?? row.courierName,
        trackingNumber: dto.trackingNumber ?? row.trackingNumber,
        postalAddress: dto.postalAddress ?? row.postalAddress,
        pincode: dto.pincode ?? row.pincode,
        ...courierDates(status, row),
      },
    });
    return this.view(updated, true);
  }

  // ---- Certificate -------------------------------------------------------------------------------------------

  private filename(row: BloodDonation) {
    return `NPSI-Blood-Donation-Certificate-${row.certificateNo}.pdf`;
  }

  private async render(row: BloodDonation): Promise<Buffer> {
    const settings = await this.certificates.settings();
    return certificatePdf({
      name: row.donorName,
      number: row.certificateNo as string,
      date: row.donatedOn,
      certifyLine: BLOOD_CERTIFICATE.certifyLine,
      bodyLine1: bloodBodyLine(row.place, row.city),
      bodyLine2: BLOOD_CERTIFICATE.bodyLine2,
      signatoryTitle: settings.signatoryTitle,
      signatoryName: settings.signatoryName,
      sangathan: SANGATHAN_FULL,
      website: WEBSITE,
      title: BLOOD_CERTIFICATE.title,
      dateLabel: BLOOD_CERTIFICATE.dateLabel,
      numberLabel: BLOOD_CERTIFICATE.numberLabel,
    });
  }

  // The admin, or the donor for their own confirmed donation.
  async pdf(id: string, viewer: UserRow): Promise<{ filename: string; content: Buffer }> {
    const row = await this.find(id);
    if (viewer.role !== "admin" && row.userId !== viewer.id) throw new ApiError(404, NOT_FOUND);
    if (row.status !== "CONFIRMED" || !row.certificateNo) throw new ApiError(409, NOT_CONFIRMED);
    return { filename: this.filename(row), content: await this.render(row) };
  }

  async pdfByToken(token: string): Promise<{ filename: string; content: Buffer }> {
    const row = /^[0-9a-f]{48}$/.test(token) ? await this.db.bloodDonation.findUnique({ where: { certToken: token } }) : null;
    if (!row || row.status !== "CONFIRMED") throw new ApiError(404, "Certificate not found.");
    return { filename: this.filename(row), content: await this.render(row) };
  }

  // The donor's email: the one on the report, else the account's.
  private async emailOf(row: BloodDonation) {
    if (row.email) return row.email;
    const user = await this.db.user.findUnique({ where: { id: row.userId }, select: { email: true } });
    const value = user?.email?.trim().toLowerCase() || "";
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
  }

  async email(id: string): Promise<{ sent: boolean; to: string | null; detail: string | null }> {
    const row = await this.find(id);
    if (row.status !== "CONFIRMED") throw new ApiError(409, NOT_CONFIRMED);
    const to = await this.emailOf(row);
    const finish = async (status: "SENT" | "FAILED" | "SKIPPED", detail: string | null) => {
      await this.db.bloodDonation.update({
        where: { id },
        data: { certEmailStatus: status, certEmailedTo: to, ...(status === "SENT" ? { certEmailedAt: new Date() } : {}) },
      });
      return { sent: status === "SENT", to, detail };
    };
    if (!to) return finish("SKIPPED", "No email address for this donor.");
    if (!this.mail.isConfigured()) return finish("SKIPPED", "Email (SMTP) is not set up on the server.");
    try {
      await this.mail.send({
        to,
        subject: `🩸 ${SANGATHAN_FULL} — रक्तदान प्रमाणपत्र / Blood Donation Certificate (${row.certificateNo})`,
        html: this.emailHtml(row),
        text: `प्रिय ${row.donorName} जी,\n\n${day(row.donatedOn)} को ${row.place}, ${row.city} में आपके रक्तदान के लिए हार्दिक धन्यवाद। आपका रक्तदान प्रमाणपत्र (${row.certificateNo}) इस ईमेल के साथ संलग्न है। मुद्रित प्रमाणपत्र आपके पते पर कूरियर से भेजा जाएगा।\n\nThank you for donating blood. Your Blood Donation Certificate is attached; a printed copy will be couriered to your address.\n\nसादर,\n${SANGATHAN_FULL}\n${WEBSITE}`,
        attachments: [{ filename: this.filename(row), content: await this.render(row), contentType: "application/pdf" }],
      });
      return finish("SENT", null);
    } catch (error) {
      return finish("FAILED", error instanceof Error ? error.message : "Send failed");
    }
  }

  async whatsapp(id: string, manual = false): Promise<{ sent: boolean; detail: string | null }> {
    const row = await this.find(id);
    if (row.status !== "CONFIRMED" || !row.certToken) throw new ApiError(409, NOT_CONFIRMED);
    if (manual) {
      await this.db.bloodDonation.update({ where: { id }, data: { certWhatsappAt: new Date() } });
      return { sent: true, detail: null };
    }
    const base = this.config.publicApiUrl;
    if (!this.messaging.certificateReady() || !base) return { sent: false, detail: "WhatsApp sending is not set up on the server." };
    const sent = await this.messaging.sendCertificate(row.mobile, row.donorName, `${base}/api/v1/blood-donation-files/${row.certToken}`, this.filename(row));
    if (sent) await this.db.bloodDonation.update({ where: { id }, data: { certWhatsappAt: new Date() } });
    return { sent, detail: sent ? null : "The WhatsApp provider did not accept the message." };
  }

  private emailHtml(row: BloodDonation) {
    return `<div style="background:#F7F3EA;padding:28px 12px;font-family:Arial,Helvetica,sans-serif;"><div style="max-width:560px;margin:auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #eadfc8">
<div style="background:#7a1f2b;color:#fff;padding:18px 22px;font-size:19px;font-weight:700">🩸 रक्तदान प्रमाणपत्र / Blood Donation Certificate</div>
<div style="padding:18px 22px;color:#222;line-height:1.6"><p>प्रिय <b>${esc(row.donorName)}</b> जी,</p>
<p>${esc(day(row.donatedOn))} को ${esc(row.place)}, ${esc(row.city)} में आपके स्वैच्छिक रक्तदान के लिए ${esc(SANGATHAN_FULL)} आपका हार्दिक आभार व्यक्त करता है।</p>
<p>Thank you for donating blood. Your certificate <b>${esc(row.certificateNo)}</b> is attached as a PDF; a printed copy will be couriered to your address.</p>
<p style="margin-top:18px">सादर,<br/>${esc(SANGATHAN_FULL)}<br/><a href="https://${WEBSITE}">${WEBSITE}</a></p></div></div></div>`;
  }

  // The admin sees everything; the donor sees their own report without the admin's internal fields.
  private view(row: BloodDonation, admin: boolean) {
    return {
      id: row.id,
      reference: row.reference,
      donorName: row.donorName,
      mobile: row.mobile,
      email: row.email,
      bloodGroup: row.bloodGroup,
      donatedOn: day(row.donatedOn),
      place: row.place,
      city: row.city,
      units: row.units,
      bloodRequestId: row.bloodRequestId,
      notes: row.notes,
      postalAddress: row.postalAddress,
      pincode: row.pincode,
      status: row.status,
      adminRemarks: row.adminRemarks,
      certificateNo: row.certificateNo,
      certEmailedAt: row.certEmailedAt,
      certEmailStatus: row.certEmailStatus,
      certWhatsappAt: row.certWhatsappAt,
      courierStatus: row.courierStatus,
      courierName: row.courierName,
      trackingNumber: row.trackingNumber,
      dispatchedAt: row.dispatchedAt,
      deliveredAt: row.deliveredAt,
      createdAt: row.createdAt,
      ...(admin ? { userId: row.userId, reviewedAt: row.reviewedAt, certEmailedTo: row.certEmailedTo } : {}),
    };
  }
}
