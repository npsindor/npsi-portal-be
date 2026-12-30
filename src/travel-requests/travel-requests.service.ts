import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { communityAccount } from "../common/eligibility/community-account.js";
import { ApiError } from "../common/filters/api-error.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { isUniqueViolation } from "../common/utils/display-ids.js";
import { assertNoMarkup } from "../common/utils/markup.js";
import { normalizeMobile } from "../common/utils/text.js";
import { indiaDate } from "../common/validation/fields.js";
import { ALERTS_PER_DAY, ALERTS_PER_DAY_ERROR, alertEmail } from "../community-alerts/community-alerts.rules.js";
import { CommunityAlertsService } from "../community-alerts/community-alerts.service.js";
import { AppConfigService } from "../config/app-config.service.js";
import { PrismaService } from "../database/prisma.service.js";
import type { TravelRequest } from "../generated/prisma/client.js";
import type { TravelListDto, TravelRequestDto, TravelStatusDto } from "./travel-requests.dto.js";
import { MAX_OPEN_TRAVEL, NOT_FOUND, SAME_PLACES_ERROR, TRAVEL_DATE_ERROR, travelDateValid, travelDay } from "./travel-requests.rules.js";

export const MEMBERS_ONLY = "TRAVEL_MEMBERS_ONLY";
const reference = () => `TR-${randomBytes(4).toString("hex").toUpperCase()}`;
const day = (value: Date) => value.toISOString().slice(0, 10);

// Travel Help (owner, 2026-12-30). A registered member (family or student) who needs to travel ("I need to go to
// Khargone") fills a short form: name, date, from / to village or city, contact number, pickup area in Indore. Every
// family head gets it by email and SMS / WhatsApp and calls the member directly; the member closes it once they
// have a ride. Simple on purpose: Safar Saathi stays the matching system for regular trips.
@Injectable()
export class TravelRequestsService {
  constructor(
    private readonly db: PrismaService,
    private readonly alerts: CommunityAlertsService,
    private readonly config: AppConfigService,
  ) {}

  private async member(user: UserRow | null) {
    const account = await communityAccount(this.db, user);
    if (!account || !user) throw new ApiError(403, MEMBERS_ONLY);
    return { account, user };
  }

  async mine(viewer: UserRow) {
    const { account, user } = await this.member(viewer);
    const rows = await this.db.travelRequest.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100 });
    const phone = normalizeMobile(user.phone);
    return {
      profile: { name: user.fullName || "", phone: /^[6-9]\d{9}$/.test(phone) ? phone : account.mobiles[0] || "" },
      requests: rows.map((row) => this.view(row)),
    };
  }

  async create(viewer: UserRow, dto: TravelRequestDto) {
    const { user } = await this.member(viewer);
    assertNoMarkup(dto);
    const phone = normalizeMobile(dto.phone);
    if (!/^[6-9]\d{9}$/.test(phone)) throw new ApiError(400, "Enter a valid 10-digit mobile number.");
    if (!travelDateValid(dto.travelDate, indiaDate())) throw new ApiError(400, TRAVEL_DATE_ERROR);
    if (dto.fromPlace.trim().toLowerCase() === dto.toPlace.trim().toLowerCase()) throw new ApiError(400, SAME_PLACES_ERROR);
    const open = await this.db.travelRequest.count({ where: { userId: user.id, status: "OPEN" } });
    if (open >= MAX_OPEN_TRAVEL) throw new ApiError(409, `You already have ${MAX_OPEN_TRAVEL} open travel requests. Close one before adding another.`);
    if ((await this.alerts.countRecent("TRAVEL_REQUEST", user.id)) >= ALERTS_PER_DAY) throw new ApiError(429, ALERTS_PER_DAY_ERROR);
    for (let attempt = 1; ; attempt += 1) {
      try {
        const row = await this.db.travelRequest.create({
          data: {
            id: randomId(),
            reference: reference(),
            userId: user.id,
            name: dto.name.trim(),
            phone,
            travelDate: new Date(`${dto.travelDate}T00:00:00Z`),
            travelTime: dto.travelTime ?? null,
            fromPlace: dto.fromPlace.trim(),
            toPlace: dto.toPlace.trim(),
            pickupArea: dto.pickupArea.trim(),
            persons: dto.persons ?? 1,
            notes: dto.notes?.trim() || null,
          },
        });
        const alert = await this.alerts.send({
          kind: "TRAVEL_REQUEST",
          sourceId: row.id,
          sourceRef: row.reference,
          createdById: user.id,
          audience: { familyHeads: true, donors: false },
          message: this.alertMessage(row),
          exclude: { emails: [user.email], mobiles: [user.phone] },
        });
        return { request: this.view(row), alert: { recipients: alert.recipients, mode: alert.mode } };
      } catch (error) {
        if (attempt >= 3 || !isUniqueViolation(error)) throw error;
      }
    }
  }

  async setStatus(viewer: UserRow, id: string, dto: TravelStatusDto) {
    const row = await this.db.travelRequest.findUnique({ where: { id } });
    if (!row || row.userId !== viewer.id) throw new ApiError(404, NOT_FOUND);
    if (row.status !== "OPEN") throw new ApiError(409, "This travel request is already closed.");
    return this.view(await this.db.travelRequest.update({ where: { id }, data: { status: dto.status } }));
  }

  async list(query: TravelListDto) {
    const rows = await this.db.travelRequest.findMany({
      where: query.status ? { status: query.status } : {},
      orderBy: [{ travelDate: "desc" }, { id: "desc" }],
      take: 2000,
    });
    return { requests: rows.map((row) => ({ ...this.view(row), userId: row.userId })) };
  }

  private alertMessage(row: TravelRequest) {
    const when = `${travelDay(row.travelDate)}${row.travelTime ? `, ${row.travelTime}` : ""}`;
    const link = `${this.config.frontendUrl.replace(/\/$/, "")}/travel-help`;
    const { html, text } = alertEmail({
      title: `🚗 Travel help needed: ${row.fromPlace} → ${row.toPlace} / यात्रा सहायता`,
      intro: `${row.name} needs to travel from ${row.fromPlace} to ${row.toPlace} on ${when}. If you are going that way, please call them. / यदि आप इस ओर जा रहे हैं तो कृपया संपर्क करें।`,
      rows: [
        ["Name / नाम", row.name],
        ["Date / दिनांक", when],
        ["From / कहाँ से", row.fromPlace],
        ["To / कहाँ तक", row.toPlace],
        ["Pickup / पिकअप स्थान", row.pickupArea],
        ["Persons / व्यक्ति", String(row.persons)],
        ["Contact / संपर्क", `+91 ${row.phone}`],
        ["Notes / टिप्पणी", row.notes ?? ""],
        ["Request no. / अनुरोध संख्या", row.reference],
      ],
      action: `Call ${row.name} on +91 ${row.phone}. / ${row.name} को +91 ${row.phone} पर कॉल करें।`,
      link,
      linkLabel: "Open Travel Help / यात्रा सहायता खोलें",
    });
    return {
      subject: `Travel help: ${row.name}, ${row.fromPlace} → ${row.toPlace} on ${when} — NPS Indore (${row.reference})`,
      html,
      text,
      whatsapp: `🚗 ${row.name} needs to travel ${row.fromPlace} → ${row.toPlace} on ${when}, pickup ${row.pickupArea} (${row.persons} person${row.persons > 1 ? "s" : ""}). Call +91 ${row.phone}. Ref ${row.reference} — NPS Indore`,
      smsTemplateId: this.config.msg91.smsTravelTemplateId,
      smsVars: { name: row.name, to: row.toPlace, date: travelDay(row.travelDate), pickup: row.pickupArea, phone: row.phone },
    };
  }

  private view(row: TravelRequest) {
    return {
      id: row.id,
      reference: row.reference,
      name: row.name,
      phone: row.phone,
      travelDate: day(row.travelDate),
      travelTime: row.travelTime,
      fromPlace: row.fromPlace,
      toPlace: row.toPlace,
      pickupArea: row.pickupArea,
      persons: row.persons,
      notes: row.notes,
      status: row.status,
      createdAt: row.createdAt,
    };
  }
}
