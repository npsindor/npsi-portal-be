import { Injectable } from "@nestjs/common";
import { LINKED_MEMBER, verifiedPhone } from "../common/eligibility/login-account.js";
import type { UserRow } from "../common/session/session.service.js";
import { isHeadRelationship } from "../common/utils/member-ids.js";
import { PrismaService } from "../database/prisma.service.js";

// Which family a user belongs to, and who its members are: the questions several
// modules ask before letting a member act on a record.
@Injectable()
export class MembershipRepository {
  constructor(private readonly prisma: PrismaService) {}

  // The family (display id) a user belongs to: an ACTIVE family registered
  // with their email, else the family of an ACTIVE member with their email or verified mobile. An administrator is
  // never linked through a member record.
  async ownFamilyId(user: UserRow | null): Promise<string | null> {
    if (!user) return null;
    // Families approved from an account-first registration are owned by that account.
    const owned = await this.prisma.family.findFirst({ where: { ownerUserId: user.id, status: "ACTIVE" }, select: { familyId: true } });
    if (owned?.familyId) return owned.familyId;
    if (user.email) {
      const family = await this.prisma.family.findFirst({ where: { email: user.email, status: "ACTIVE" }, select: { familyId: true } });
      if (family?.familyId) return family.familyId;
    }
    const phone = verifiedPhone(user);
    if (user.role === "admin" || (!user.email && !phone)) return null;
    const contact = [...(user.email ? [{ email: user.email }] : []), ...(phone ? [{ mobileDigits: phone }] : [])];
    const member = await this.prisma.familyMember.findFirst({
      where: { OR: contact, ...LINKED_MEMBER, family: { status: "ACTIVE" } },
      select: { familyId: true },
      orderBy: { id: "asc" },
    });
    return member ? member.familyId : null;
  }

  // The account's place in its family: which family, whether it is the head's login (the account that owns the family,
  // the family's registered email or verified mobile, or the login of the member recorded as head) and its own member
  // record. Only the head adds, edits and removes members; anyone else edits only their own record (finding 2).
  async familyRole(user: UserRow | null): Promise<{ familyId: string; head: boolean; memberId: string | null } | null> {
    const familyId = await this.ownFamilyId(user);
    if (!user || !familyId) return null;
    const family = await this.prisma.family.findFirst({ where: { familyId }, select: { ownerUserId: true, email: true, contactDigits: true } });
    const email = user.email?.trim().toLowerCase() || null;
    const phone = verifiedPhone(user);
    const contact = [...(email ? [{ email }] : []), ...(phone ? [{ mobileDigits: phone }] : [])];
    // A number / email can sit on several cards (a child using the head's phone): the head's own card wins.
    const cards = contact.length
      ? await this.prisma.familyMember.findMany({
          where: { familyId, OR: contact, ...LINKED_MEMBER },
          select: { id: true, relationship: true },
          orderBy: { id: "asc" },
          take: 20,
        })
      : [];
    const own = cards.find((card) => isHeadRelationship(card.relationship)) ?? cards[0] ?? null;
    const head =
      family?.ownerUserId === user.id ||
      Boolean(email && family?.email?.trim().toLowerCase() === email) ||
      Boolean(phone && family?.contactDigits === phone) ||
      isHeadRelationship(own?.relationship);
    return { familyId, head, memberId: own?.id ?? null };
  }

  // The family a membership id (NPSI-MEB-…) belongs to.
  async familyIdOfMembership(membershipId: string): Promise<string | null> {
    const member = await this.prisma.familyMember.findFirst({ where: { membershipId }, select: { familyId: true } });
    return member?.familyId ?? null;
  }

  async memberIdsOfFamily(familyId: string): Promise<string[]> {
    return (await this.prisma.familyMember.findMany({ where: { familyId }, select: { id: true } })).map((member) => member.id);
  }

  // Who a student record (NPSI-STU-…) belongs to: its email and linked family.
  studentOwner(studentId: string): Promise<{ email: string | null; linkedFamilyId: string | null } | null> {
    return this.prisma.student.findFirst({ where: { studentId }, select: { email: true, linkedFamilyId: true } });
  }
}
