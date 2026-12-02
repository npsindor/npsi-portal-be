import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { LINKED_MEMBER, type LoginAccount, loginAccount } from "../common/eligibility/login-account.js";
import type { UserRow } from "../common/session/session.service.js";
import { PrismaService } from "../database/prisma.service.js";
import type { EventRegistration, Family, FamilyMember, Feedback, Student } from "../generated/prisma/client.js";

// Reads behind "my family", "my feedback" and "my event registrations". Email matches are
// case-insensitive through the column collation.
@Injectable()
export class MeRepository {
  constructor(private readonly prisma: PrismaService) {}

  activeFamilyOwnedBy(userId: string): Promise<Family | null> {
    return this.prisma.family.findFirst({ where: { ownerUserId: userId, status: "ACTIVE" } });
  }

  studentOwnedBy(userId: string): Promise<Student | null> {
    return this.prisma.student.findFirst({ where: { userId, AND: [{ status: { not: "TRANSFERRED" } }, { status: { not: null } }] } });
  }

  activeFamilyByEmail(email: string): Promise<Family | null> {
    return this.prisma.family.findFirst({ where: { email, status: "ACTIVE" } });
  }

  // An ACTIVE member with the account's email or verified mobile links the account to that family.
  async memberFamilyId(email: string | null, mobileDigits: string | null): Promise<string | null> {
    const contact = [...(email ? [{ email }] : []), ...(mobileDigits ? [{ mobileDigits }] : [])];
    if (!contact.length) return null;
    const member = await this.prisma.familyMember.findFirst({
      where: { OR: contact, ...LINKED_MEMBER },
      select: { familyId: true },
      orderBy: { id: "asc" },
    });
    return member?.familyId ?? null;
  }

  // Members whose mobile / email is this account's and still waits for it to accept (a family added it).
  invitationsFor(email: string | null, mobileDigits: string | null, memberId?: string) {
    const contact = [...(email ? [{ email }] : []), ...(mobileDigits ? [{ mobileDigits }] : [])];
    if (!contact.length) return Promise.resolve([]);
    return this.prisma.familyMember.findMany({
      where: {
        OR: contact,
        linkPending: true,
        status: { in: ["ACTIVE", "Active", "APPROVED"] },
        family: { status: "ACTIVE" },
        ...(memberId ? { id: memberId } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 20,
      select: {
        id: true,
        name: true,
        relationship: true,
        email: true,
        mobileDigits: true,
        familyId: true,
        family: { select: { familyName: true, headName: true, village: true, nativePlace: true } },
      },
    });
  }

  // What the account already is (its family, if an ACTIVE one), from the registration records.
  loginAccountOf(user: UserRow): Promise<LoginAccount> {
    return loginAccount(this.prisma, user);
  }

  acceptInvitation(memberId: string): Promise<unknown> {
    return this.prisma.familyMember.update({ where: { id: memberId }, data: { linkPending: false } });
  }

  // "This isn't me": the contacts that are this account's are taken off the member; the member stays in the family.
  // linkPending stays only while another contact (someone else's) is still waiting.
  declineInvitation(memberId: string, clearEmail: boolean, clearMobile: boolean, stillPending: boolean): Promise<unknown> {
    return this.prisma.familyMember.update({
      where: { id: memberId },
      data: { ...(clearEmail ? { email: null } : {}), ...(clearMobile ? { mobile: null, mobileDigits: null } : {}), linkPending: stillPending },
    });
  }

  // A family inserted outside Prisma (imports, raw SQL) has no card token yet: it gets one the first time it is shown.
  async withVerifyToken(family: Family): Promise<Family> {
    if (family.verifyToken) return family;
    return this.prisma.family.update({ where: { id: family.id }, data: { verifyToken: randomUUID() } });
  }

  setShowOnHome(familyId: string, showOnHome: boolean): Promise<{ showOnHome: boolean }> {
    return this.prisma.family.update({ where: { familyId }, data: { showOnHome }, select: { showOnHome: true } });
  }

  familyByFamilyId(familyId: string): Promise<Family | null> {
    return this.prisma.family.findFirst({ where: { familyId } });
  }

  membersOfFamily(familyId: string): Promise<FamilyMember[]> {
    return this.prisma.familyMember.findMany({ where: { familyId }, orderBy: { createdAt: "asc" } });
  }

  // A student record that hasn't been transferred away (a NULL status doesn't count either).
  studentByEmail(email: string): Promise<Student | null> {
    return this.prisma.student.findFirst({ where: { email, AND: [{ status: { not: "TRANSFERRED" } }, { status: { not: null } }] } });
  }

  openTransferRequestsBy(requesterId: string) {
    return this.prisma.transferRequest.findMany({
      where: { requesterId, status: { in: ["PENDING", "CORRECTION_REQUIRED"] } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { requestId: true, requestType: true, status: true, sourceMembershipId: true, sourceStudentId: true, targetFamilyId: true, createdAt: true },
    });
  }

  feedbackByEmail(email: string): Promise<Feedback[]> {
    return this.prisma.feedback.findMany({ where: { email }, orderBy: { createdAt: "desc" }, take: 100 });
  }

  eventRegistrationsOfFamily(familyId: string): Promise<EventRegistration[]> {
    return this.prisma.eventRegistration.findMany({ where: { familyId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  }
}
