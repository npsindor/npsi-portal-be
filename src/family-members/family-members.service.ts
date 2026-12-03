import { Injectable } from "@nestjs/common";
import { type AdminScope, adminScopeOf, OUTSIDE_VILLAGES, SUPER_ADMIN_SCOPE, villageAllowed } from "../common/admin-access/admin-scope.js";
import { DEFAULT_LIMIT, toOrderBy } from "../common/dto/list-query.dto.js";
import { communityAccount } from "../common/eligibility/community-account.js";
import { LINKED_MEMBER, loginAccount, verifiedPhone } from "../common/eligibility/login-account.js";
import { ApiError } from "../common/filters/api-error.js";
import type { UserRow } from "../common/session/session.service.js";
import { randomId } from "../common/utils/crypto.js";
import { parseDate } from "../common/utils/dates.js";
import { assertNoMarkup } from "../common/utils/markup.js";
import { maskPersonal } from "../common/utils/mask.js";
import { isHeadRelationship, memberIdPrefix, nextMemberIds } from "../common/utils/member-ids.js";
import { pick } from "../common/utils/objects.js";
import { OWN_UPLOAD_URL } from "../common/utils/uploads.js";
import { PrismaService } from "../database/prisma.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { MembershipRepository } from "../membership/membership.repository.js";
import { isMarried } from "../sagun/sagun.eligibility.js";
import type { CreateFamilyMemberDto, FamilyMemberListQueryDto, UpdateFamilyMemberDto } from "./dto/family-members.dto.js";
import { FamilyMembersRepository } from "./family-members.repository.js";
import { EDUCATION_FROM_8TH, educationNotAllowed } from "./member-rules.js";
import { type FamilyMemberVo, toFamilyMemberVo } from "./vo/family-members.vo.js";

// The fields the member's "my family" screen edits; the rest (status above all) is admin-only.
const MEMBER_FIELDS = [
  "name",
  "relationship",
  "gender",
  "dob",
  "anniversaryDate",
  "mobile",
  "email",
  "education",
  "occupation",
  "schoolCollege",
  "companyName",
  "maritalStatus",
  "address",
  "photoUrl",
] as const;

// A member's photo (the family's own card and the home page birthday wishes) is an image uploaded to the portal
// (POST /uploads), never an outside link. "" removes it. A photo the record already has may be sent back unchanged.
export const PHOTO_NOT_UPLOADED = "The photo must be an image uploaded to the portal.";
const memberPhoto = (value: string | null | undefined, current: string | null = null): string | null | undefined => {
  if (value === undefined) return undefined;
  const url = (value || "").trim();
  if (!url) return null;
  if (url !== current && !OWN_UPLOAD_URL.test(url)) throw new ApiError(400, PHOTO_NOT_UPLOADED);
  return url;
};

// An anniversary can't be before the member's own date of birth.
export const ANNIVERSARY_BEFORE_BIRTH = "The anniversary date can't be before the date of birth.";
const toIsoDay = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : null);
const assertAnniversary = (anniversary: string | null | undefined, dob: string | null | undefined) => {
  if (anniversary && dob && anniversary < dob.slice(0, 10)) throw new ApiError(400, ANNIVERSARY_BEFORE_BIRTH);
};

export const MEMBER_ELSEWHERE =
  "This mobile number or email already belongs to an active member of another family. To move them into your family, send a transfer request instead.";
// The head's own record stays the head: removing it or changing its relationship left families without a head (and
// without the head's birthday) in November 2026. Only an administrator changes who the head is.
export const HEAD_NOT_REMOVABLE = "The head of the family can't be removed. Ask an administrator if the head needs to change.";
export const HEAD_STAYS_HEAD = "The head of the family's relationship can't be changed. Ask an administrator if the head needs to change.";
// How a stored login mobile may be written (older rows keep the +91 / 0 the person typed).
const phoneSpellings = (mobile: string): string[] => [mobile, `+91${mobile}`, `+91 ${mobile}`, `+91-${mobile}`, `91${mobile}`, `0${mobile}`];
export const ONE_HEAD = "A family has one head. Ask an administrator if the head needs to change.";
export const HEAD_ONLY = "Only the head of the family can add, edit or remove members. You can edit your own details.";
export const ADMIN_EMAIL_MEMBER = "This email belongs to an administrator account and can't be added as a family member.";

// A spouse, father or mother is married by the relationship itself (the rule Shagun Bandhan uses).
const impliesMarried = (relationship: string | null | undefined): boolean => isMarried({ maritalStatus: null, relationship });
const tenDigits = (value: string | null | undefined): string | null => {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
};
const sameText = (a: string | null | undefined, b: string | null | undefined) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
// Members of a family. Admins manage all of them; a member may add, edit and
// remove the members of their own family. Every change recounts the families'
// member counts in the same transaction.
// A registered family (approved, so its ₹500 fee was verified) adds and edits its own members without an admin: they
// are ACTIVE at once (events, the card; Shagun only when the family ticks it for an eligible member). A mobile / email
// typed in for someone outside the family (another person's login, or a person not registered yet) links no login
// until that person accepts in their own portal (linkPending; GET /me/family-invitations): a family can never pull
// someone else's account in, nor stop them registering their own family (security finding 1, December 2026).
// A Student account is only the student: it has no family, so it can't add family members.
export const STUDENT_NO_MEMBERS = "A student account can't add family members. Student registration is for the student only.";

@Injectable()
export class FamilyMembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: FamilyMembersRepository,
    private readonly membership: MembershipRepository,
  ) {}

  // A staff member lists one family's members at a time, and only for a family of their villages.
  async list(query: FamilyMemberListQueryDto, scope: AdminScope = SUPER_ADMIN_SCOPE): Promise<FamilyMemberVo[]> {
    if (!scope.allVillages) {
      const family = query.familyId
        ? await this.prisma.family.findFirst({ where: { familyId: query.familyId }, select: { village: true, nativePlace: true } })
        : null;
      if (!family || !villageAllowed(scope, family.village, family.nativePlace)) throw new ApiError(403, OUTSIDE_VILLAGES);
    }
    const where: Prisma.FamilyMemberWhereInput = { familyId: query.familyId };
    const rows = await this.repo.list(where, toOrderBy(query.order ?? "-createdAt"), query.limit ?? DEFAULT_LIMIT, query.offset);
    return rows.map(toFamilyMemberVo);
  }

  async create(dto: CreateFamilyMemberDto, user: UserRow): Promise<FamilyMemberVo> {
    let input = dto;
    let linkPending = false;
    if (user.role !== "admin") {
      const role = await this.membership.familyRole(user);
      const ownFamilyId = role?.familyId ?? null;
      if (!ownFamilyId && (await loginAccount(this.prisma, user)).type === "STUDENT") throw new ApiError(403, STUDENT_NO_MEMBERS);
      if (!ownFamilyId || dto.familyId !== ownFamilyId) throw new ApiError(403, "You can only add members to your own family.");
      if (!role?.head) throw new ApiError(403, HEAD_ONLY);
      // The head's own record may be added once (older families have none yet); never a second head.
      if (isHeadRelationship(dto.relationship) && (await this.hasHead(ownFamilyId))) throw new ApiError(403, ONE_HEAD);
      input = { ...pick(dto, MEMBER_FIELDS), familyId: ownFamilyId } as CreateFamilyMemberDto;
      assertNoMarkup(input);
      input.photoUrl = memberPhoto(input.photoUrl);
      if (educationNotAllowed(input.relationship, input.education)) throw new ApiError(400, EDUCATION_FROM_8TH);
      if (impliesMarried(input.relationship)) input.maritalStatus = "MARRIED";
      assertAnniversary(input.anniversaryDate, input.dob);
      await this.assertContactsFree(ownFamilyId, input, null);
      input.status = "ACTIVE";
      linkPending = await this.needsConsent(ownFamilyId, input, user);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const [membershipId] = nextMemberIds(input.familyId, await this.repo.latestDisplayIds(memberIdPrefix(input.familyId), tx));
      const created = await this.repo.create({ id: randomId(), membershipId, ...toCreateData(input), linkPending }, tx);
      await this.repo.recountFamilies([created.familyId], tx);
      return created;
    });
    return toFamilyMemberVo(row);
  }

  // Admins only: each family's next member ids in order, all or nothing.
  async createBatch(records: CreateFamilyMemberDto[] | undefined): Promise<{ status: 200 | 201; records: FamilyMemberVo[] }> {
    if (!records?.length) return { status: 200, records: [] };
    const rows = await this.prisma.$transaction(async (tx) => {
      const ids = new Map<string, string[]>();
      for (const familyId of new Set(records.map((dto) => dto.familyId))) {
        const count = records.filter((dto) => dto.familyId === familyId).length;
        ids.set(familyId, nextMemberIds(familyId, await this.repo.latestDisplayIds(memberIdPrefix(familyId), tx), count));
      }
      const created = await this.repo.createMany(
        records.map((dto) => ({ id: randomId(), membershipId: ids.get(dto.familyId)?.shift() as string, ...toCreateData(dto) })),
        tx,
      );
      await this.repo.recountFamilies(
        created.map((row) => row.familyId),
        tx,
      );
      return created;
    });
    return { status: 201, records: rows.map(toFamilyMemberVo) };
  }

  async update(id: string, dto: UpdateFamilyMemberDto, user: UserRow): Promise<FamilyMemberVo> {
    let input: UpdateFamilyMemberDto = dto;
    let linkPending: boolean | undefined;
    // A staff member with family access approves (or deactivates) members of their villages' families: status only.
    const staff = user.role !== "admin" ? await this.staffStatusChange(id, dto, user) : null;
    if (staff) input = { status: dto.status };
    else if (user.role !== "admin") {
      const role = await this.membership.familyRole(user);
      const ownFamilyId = role?.familyId ?? null;
      if (!ownFamilyId) throw new ApiError(403, "No family found for your account.");
      const member = await this.repo.findById(id);
      if (!member || member.familyId !== ownFamilyId) throw new ApiError(403, "You can only update members of your own family.");
      if (!role?.head && role?.memberId !== member.id) throw new ApiError(403, HEAD_ONLY);
      input = pick(dto, MEMBER_FIELDS);
      assertNoMarkup(input);
      input.photoUrl = memberPhoto(input.photoUrl, member.photoUrl);
      if (isHeadRelationship(member.relationship) && input.relationship !== undefined && !isHeadRelationship(input.relationship))
        throw new ApiError(403, HEAD_STAYS_HEAD);
      // Nobody makes themselves (or another member) the head: that would hand over the head's rights. Only the head's
      // login may mark a record as the head, and only while the family has none.
      if (!isHeadRelationship(member.relationship) && isHeadRelationship(input.relationship) && (!role?.head || (await this.hasHead(ownFamilyId))))
        throw new ApiError(403, ONE_HEAD);
      // Checked when the education or relationship changes (an older record keeps what it had until then).
      const relationship = input.relationship ?? member.relationship;
      const education = input.education !== undefined ? input.education : member.education;
      const educationTouched =
        (input.education !== undefined && !sameText(input.education, member.education)) ||
        (input.relationship !== undefined && !sameText(input.relationship, member.relationship));
      if (educationTouched && educationNotAllowed(relationship, education)) throw new ApiError(400, EDUCATION_FROM_8TH);
      if (impliesMarried(relationship)) input = { ...input, maritalStatus: "MARRIED" };
      if (input.anniversaryDate !== undefined) assertAnniversary(input.anniversaryDate, input.dob !== undefined ? input.dob : toIsoDay(member.dob));
      await this.assertContactsFree(ownFamilyId, input, member.id);
      // A changed mobile / email is checked again: someone outside the family has to accept it first.
      const emailChanged = input.email !== undefined && !sameText(input.email, member.email);
      const mobileChanged = input.mobile !== undefined && tenDigits(input.mobile) !== tenDigits(member.mobile);
      if (emailChanged || mobileChanged)
        linkPending = await this.needsConsent(
          ownFamilyId,
          { email: input.email !== undefined ? input.email : member.email, mobile: input.mobile !== undefined ? input.mobile : member.mobile },
          user,
        );
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const fromFamilyId = (await this.repo.findById(id, tx))?.familyId;
      const updated = await this.repo.update(id, { ...toUpdateData(input), linkPending }, tx);
      // An admin may move a member to another family: both counts change.
      if (updated && fromFamilyId !== updated.familyId) await this.repo.recountFamilies([fromFamilyId, updated.familyId], tx);
      return updated;
    });
    if (!row) throw new ApiError(404, "Record not found");
    // A sub-admin approving another family's member gets it back masked, like the list they work from.
    return staff ? maskPersonal(toFamilyMemberVo(row)) : toFamilyMemberVo(row);
  }

  // { status } alone, from a staff member whose FAMILIES access covers this member's family: allowed (true). Any other
  // change from them goes through the normal own-family rules.
  private async staffStatusChange(id: string, dto: UpdateFamilyMemberDto, user: UserRow): Promise<boolean> {
    const keys = Object.entries(dto)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    if (keys.length !== 1 || keys[0] !== "status") return false;
    const scope = await adminScopeOf(this.prisma, user);
    if (!scope?.areas.includes("FAMILIES")) return false;
    const member = await this.repo.findById(id);
    if (!member) throw new ApiError(404, "Record not found");
    const family = await this.prisma.family.findFirst({ where: { familyId: member.familyId }, select: { village: true, nativePlace: true } });
    if (!family || !villageAllowed(scope, family.village, family.nativePlace)) throw new ApiError(403, OUTSIDE_VILLAGES);
    return true;
  }

  private async hasHead(familyId: string): Promise<boolean> {
    const members = await this.prisma.familyMember.findMany({ where: { familyId }, select: { relationship: true } });
    return members.some((member) => isHeadRelationship(member.relationship));
  }

  // Whether this mobile / email has to be accepted by its owner before it links a login to the family: true unless each
  // given contact is the acting login's own or belongs to a login that is already part of this family. A contact nobody
  // has registered yet waits too (whoever registers with it later decides).
  private async needsConsent(familyId: string, input: { email?: string | null; mobile?: string | null }, user: UserRow): Promise<boolean> {
    const email = input.email?.trim().toLowerCase() || null;
    const mobile = tenDigits(input.mobile);
    const others: Prisma.UserWhereInput[] = [
      ...(email && !sameText(email, user.email) ? [{ email }] : []),
      ...(mobile && mobile !== verifiedPhone(user) ? [{ phone: { in: phoneSpellings(mobile) }, phoneVerified: true }] : []),
    ];
    for (const contact of others) {
      const logins = await this.prisma.user.findMany({ where: { ...contact, id: { not: user.id } }, take: 5 });
      if (!logins.length) return true;
      for (const login of logins) if ((await communityAccount(this.prisma, login))?.familyId !== familyId) return true;
    }
    return false;
  }

  // A head may not add a person who is already an active member of another family (that is a transfer), nor an
  // administrator's email.
  private async assertContactsFree(familyId: string, input: { mobile?: string | null; email?: string | null }, memberId: string | null): Promise<void> {
    const mobile = tenDigits(input.mobile);
    // Lower-cased like the stored values, so an upper-case copy of an address can't slip past these checks.
    const email = input.email?.trim().toLowerCase() || null;
    if (email && (await this.prisma.user.findFirst({ where: { email, role: "admin" }, select: { id: true } }))) throw new ApiError(409, ADMIN_EMAIL_MEMBER);
    const contact: Prisma.FamilyMemberWhereInput[] = [...(mobile ? [{ mobileDigits: mobile }] : []), ...(email ? [{ email }] : [])];
    if (!contact.length) return;
    const elsewhere = await this.prisma.familyMember.findFirst({
      where: { OR: contact, ...LINKED_MEMBER, familyId: { not: familyId }, ...(memberId ? { id: { not: memberId } } : {}) },
      select: { id: true },
    });
    if (elsewhere) throw new ApiError(409, MEMBER_ELSEWHERE);
  }

  async remove(id: string, user: UserRow): Promise<void> {
    if (user.role !== "admin") {
      const role = await this.membership.familyRole(user);
      const ownFamilyId = role?.familyId ?? null;
      const member = await this.repo.findById(id);
      if (!ownFamilyId || !member || member.familyId !== ownFamilyId) throw new ApiError(403, "You can only remove members of your own family.");
      if (!role?.head) throw new ApiError(403, HEAD_ONLY);
      if (isHeadRelationship(member.relationship)) throw new ApiError(403, HEAD_NOT_REMOVABLE);
    }
    await this.prisma.$transaction(async (tx) => {
      const member = await this.repo.findById(id, tx);
      await this.repo.delete(id, tx);
      await this.repo.recountFamilies([member?.familyId], tx);
      // A transfer request for a member who no longer exists can't be decided: it is closed (security finding 30).
      if (member?.membershipId) {
        await tx.transferRequest.updateMany({
          where: { sourceMembershipId: member.membershipId, status: { in: ["PENDING", "CORRECTION_REQUIRED"] } },
          data: { status: "REJECTED", openKey: null, adminRemarks: "Closed automatically: the member was removed from the family." },
        });
      }
    });
  }
}
// Free text: trimmed, single spaces, and empty means "not given" (null); not sent stays undefined (unchanged).
const freeText = (value: string | null | undefined) => (value == null ? value : value.replace(/\s+/g, " ").trim() || null);
// Request fields → Prisma data. Fields that weren't sent stay undefined, which Prisma skips.
const toCreateData = (input: CreateFamilyMemberDto): Omit<Prisma.FamilyMemberUncheckedCreateInput, "id" | "membershipId"> => ({
  familyId: input.familyId,
  name: input.name,
  relationship: input.relationship,
  gender: input.gender,
  dob: parseDate(input.dob),
  anniversaryDate: parseDate(input.anniversaryDate),
  mobile: input.mobile,
  email: input.email,
  education: input.education,
  occupation: input.occupation,
  schoolCollege: freeText(input.schoolCollege),
  companyName: freeText(input.companyName),
  maritalStatus: input.maritalStatus,
  address: input.address,
  photoUrl: input.photoUrl,
  status: input.status,
  linkedStudentId: input.linkedStudentId,
});

const toUpdateData = (input: UpdateFamilyMemberDto): Prisma.FamilyMemberUncheckedUpdateInput => ({
  familyId: input.familyId,
  name: input.name,
  relationship: input.relationship,
  gender: input.gender,
  dob: parseDate(input.dob),
  anniversaryDate: parseDate(input.anniversaryDate),
  mobile: input.mobile,
  email: input.email,
  education: input.education,
  occupation: input.occupation,
  schoolCollege: freeText(input.schoolCollege),
  companyName: freeText(input.companyName),
  maritalStatus: input.maritalStatus,
  address: input.address,
  photoUrl: input.photoUrl,
  status: input.status,
  linkedStudentId: input.linkedStudentId,
});
