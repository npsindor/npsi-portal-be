import { Injectable } from "@nestjs/common";
import { DEFAULT_LIMIT, toOrderBy } from "../common/dto/list-query.dto.js";
import { verifiedPhone } from "../common/eligibility/login-account.js";
import { ApiError } from "../common/filters/api-error.js";
import { RECAPTCHA_FAILED, RecaptchaService } from "../common/recaptcha/recaptcha.service.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { assertNoMarkup } from "../common/utils/markup.js";
import { indiaDate } from "../common/validation/fields.js";
import { PrismaService } from "../database/prisma.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { HomeMembersService } from "../home-members/home-members.service.js";
import { MembershipRepository } from "../membership/membership.repository.js";
import { BirthdayWishesRepository } from "./birthday-wishes.repository.js";
import type { BirthdayWishListQueryDto, CreateBirthdayWishDto, ModerateBirthdayWishDto } from "./dto/birthday-wishes.dto.js";
import {
  type AdminBirthdayWishVo,
  type FamilyBirthdayWishesVo,
  type SentBirthdayWishVo,
  toAdminWishVo,
  toFamilyWishVo,
  toSentWishVo,
} from "./vo/birthday-wishes.vo.js";

export const WISH_NOT_TODAY = "Birthday wishes can be sent only on the day of the birthday shown on the home page.";
export const WISH_NOT_ANNIVERSARY = "Anniversary wishes can be sent only on the day of the anniversary shown on the home page.";
export const WISH_NAME_REQUIRED = "Please enter your name.";
export const WISH_TOO_MANY = "You have already sent wishes to this person today. Thank you!";
export const WISH_REQUEST_REUSED = "This request was already used for another wish. Please try again.";
export const WISH_NOT_FOUND = "Birthday wish not found.";
// One sender (account, else IP address) may wish one person this many times on the birthday.
export const WISHES_PER_SENDER = 3;

const tidy = (value: string | null | undefined) => (value || "").replace(/\s+/g, " ").trim();
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Birthday wishes from the home page "Today Birthday" cards. Anyone may wish a member whose birthday is on today's
// list (the same list the home page shows, so no other member id can be targeted): a logged-in account under its own
// name, a public visitor with the name they type and reCAPTCHA (their IP address is kept for spam checks, shown only
// to the super admin). The birthday family reads its VISIBLE wishes (names and messages only); the super admin
// hides, shows again or deletes them, each step in the audit log.
@Injectable()
export class BirthdayWishesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: BirthdayWishesRepository,
    private readonly home: HomeMembersService,
    private readonly membership: MembershipRepository,
    private readonly recaptcha: RecaptchaService,
  ) {}

  async create(dto: CreateBirthdayWishDto, user: UserRow | null, ip: string | null): Promise<{ status: 200 | 201; wish: SentBirthdayWishVo }> {
    // The same press of Submit (double click, retry after a timeout) returns the wish already saved.
    const earlier = await this.repo.byClientRequestId(dto.clientRequestId);
    if (earlier) {
      if (earlier.recipientMemberId !== dto.recipientMemberId || earlier.occasion !== (dto.occasion ?? "BIRTHDAY"))
        throw new ApiError(409, WISH_REQUEST_REUSED);
      return { status: 200, wish: toSentWishVo(earlier, await this.recipientName(earlier.recipientMemberId)) };
    }

    const today = indiaDate();
    const occasion = dto.occasion ?? "BIRTHDAY";
    const todays = occasion === "ANNIVERSARY" ? await this.home.anniversariesToday(today) : await this.home.birthdaysToday(today);
    const birthday = todays.find((person) => person.id === dto.recipientMemberId);
    if (!birthday) throw new ApiError(400, occasion === "ANNIVERSARY" ? WISH_NOT_ANNIVERSARY : WISH_NOT_TODAY);

    const senderName = user ? await this.accountName(user) : tidy(dto.senderName);
    if (!user) {
      if (senderName.length < 2) throw new ApiError(400, WISH_NAME_REQUIRED);
      if (!(await this.recaptcha.verify(dto.recaptchaToken))) throw new ApiError(400, RECAPTCHA_FAILED);
    }
    assertNoMarkup({ senderName, message: dto.message });

    const birthdayDate = new Date(`${today}T00:00:00Z`);
    const sent = await this.repo.fromSender(dto.recipientMemberId, birthdayDate, occasion, { userId: user?.id ?? null, ip });
    // The same message sent again (a second tab, the back button) is the same wish.
    const same = sent.find((wish) => sameText(wish.message, dto.message));
    if (same) return { status: 200, wish: toSentWishVo(same, birthday.name) };
    if (sent.length >= WISHES_PER_SENDER) throw new ApiError(429, WISH_TOO_MANY);

    const recipient = await this.prisma.familyMember.findUnique({ where: { id: dto.recipientMemberId }, select: { familyId: true } });
    if (!recipient) throw new ApiError(400, occasion === "ANNIVERSARY" ? WISH_NOT_ANNIVERSARY : WISH_NOT_TODAY);
    const sender = user ? await this.senderMember(user) : null;
    try {
      const row = await this.repo.create({
        id: randomId(),
        recipientMemberId: dto.recipientMemberId,
        recipientFamilyId: recipient.familyId,
        birthdayDate,
        occasion,
        senderType: user ? "MEMBER" : "PUBLIC",
        senderName: senderName.slice(0, 120),
        senderUserId: user?.id ?? null,
        senderMemberId: sender?.memberId || null,
        senderFamilyId: sender?.familyId ?? null,
        message: dto.message,
        // Public visitors only: an account is already known by its id.
        ipAddress: user ? null : ip,
        clientRequestId: dto.clientRequestId,
      });
      return { status: 201, wish: toSentWishVo(row, birthday.name) };
    } catch (error) {
      // Two submits with the same request id at the same moment: the unique key kept one.
      const kept = await this.repo.byClientRequestId(dto.clientRequestId);
      if (kept && kept.recipientMemberId === dto.recipientMemberId && kept.occasion === occasion)
        return { status: 200, wish: toSentWishVo(kept, birthday.name) };
      throw error;
    }
  }

  // Birthday Wishes in the member portal: the VISIBLE wishes of everyone in the account's own family, newest first,
  // with a count per member. Names and messages only (no sender ids or IP addresses).
  async forMyFamily(user: UserRow): Promise<FamilyBirthdayWishesVo> {
    const familyId = await this.membership.ownFamilyId(user);
    if (!familyId) return { total: 0, members: [], wishes: [] };
    const wishes = (await this.repo.forFamily(familyId)).map(toFamilyWishVo);
    const members = new Map<string, { memberId: string; name: string; membershipId: string | null; total: number }>();
    for (const wish of wishes) {
      const entry = members.get(wish.recipientMemberId) ?? {
        memberId: wish.recipientMemberId,
        name: wish.recipientName,
        membershipId: wish.recipientMembershipId,
        total: 0,
      };
      entry.total += 1;
      members.set(wish.recipientMemberId, entry);
    }
    return { total: wishes.length, members: [...members.values()].sort((a, b) => a.name.localeCompare(b.name)), wishes };
  }

  async list(query: BirthdayWishListQueryDto): Promise<AdminBirthdayWishVo[]> {
    const where: Prisma.BirthdayWishWhereInput = {
      ...(query.recipientMemberId ? { recipientMemberId: query.recipientMemberId } : {}),
      ...(query.occasion ? { occasion: query.occasion } : {}),
      ...(query.senderType ? { senderType: query.senderType } : {}),
      ...(query.status ? { moderationStatus: query.status } : {}),
    };
    const rows = await this.repo.list(where, toOrderBy(query.order ?? "-createdAt"), query.limit ?? DEFAULT_LIMIT, query.offset);
    return rows.map(toAdminWishVo);
  }

  // Hide (spam, abuse) or show again; who did it, when and why stay on the wish and go to the audit log.
  async moderate(id: string, dto: ModerateBirthdayWishDto, admin: UserRow): Promise<AdminBirthdayWishVo> {
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await this.repo.findById(id, tx);
      if (!current) throw new ApiError(404, WISH_NOT_FOUND);
      const updated = await this.repo.update(
        id,
        { moderationStatus: dto.moderationStatus, moderatedById: admin.id, moderatedAt: new Date(), moderationNote: dto.moderationNote?.trim() || null },
        tx,
      );
      await tx.auditLog.create({
        data: {
          id: randomId(),
          action: dto.moderationStatus === "HIDDEN" ? "HIDE" : "SHOW",
          resource: "birthday-wishes",
          recordId: id,
          label: `${current.senderName} → ${tidy(current.recipient?.name) || current.recipientMemberId}`.slice(0, 255),
          path: `/api/v1/birthday-wishes/${id}`,
          actorUserId: admin.id,
          actorName: admin.fullName ?? null,
          actorEmail: admin.email ?? null,
          actorRole: "SUPER_ADMIN",
          snapshot: { message: current.message, senderType: current.senderType, from: current.moderationStatus, note: dto.moderationNote ?? null },
        },
      });
      return updated;
    });
    return toAdminWishVo(row);
  }

  remove(id: string): Promise<void> {
    return this.repo.delete(id);
  }

  private async recipientName(memberId: string): Promise<string> {
    const member = await this.prisma.familyMember.findUnique({ where: { id: memberId }, select: { name: true } });
    return tidy(member?.name);
  }

  // The name a logged-in sender is shown under: their account name, else their own member record's.
  private async accountName(user: UserRow): Promise<string> {
    const name = tidy(user.fullName);
    if (name) return name;
    const member = await this.senderMember(user);
    return member?.name || "Member";
  }

  // The sender's own member record (by their email or verified mobile) in their family, if they have one.
  private async senderMember(user: UserRow): Promise<{ memberId: string; familyId: string; name: string } | null> {
    const familyId = await this.membership.ownFamilyId(user);
    if (!familyId) return null;
    const phone = verifiedPhone(user);
    const contact = [...(user.email ? [{ email: user.email }] : []), ...(phone ? [{ mobileDigits: phone }] : [])];
    const own = contact.length
      ? await this.prisma.familyMember.findFirst({ where: { familyId, OR: contact }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } })
      : null;
    // The account that owns the family is its head.
    const head = own
      ? null
      : await this.prisma.familyMember.findFirst({
          where: { familyId, relationship: { in: ["Head", "Self", "head", "self"] }, family: { ownerUserId: user.id } },
          select: { id: true, name: true },
        });
    const member = own ?? head;
    return member ? { memberId: member.id, familyId, name: tidy(member.name) } : { memberId: "", familyId, name: "" };
  }
}
