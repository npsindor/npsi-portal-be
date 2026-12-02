import { Injectable } from "@nestjs/common";
import { communityAccount } from "../common/eligibility/community-account.js";
import type { UserRow } from "../common/session/session.service.js";
import { PrismaService } from "../database/prisma.service.js";
import type { Application, StudentApplication } from "../generated/prisma/client.js";

// Rejected applications don't hold on to their mobile/email (a NULL status still does).
const NOT_REJECTED = { OR: [{ status: null }, { status: { not: "REJECTED" } }] };
const notId = (id?: string) => (id === undefined ? {} : { id: { not: id } });

export interface PublicFamily {
  familyId: string | null;
  familyName: string | null;
  headName: string | null;
  status: string | null;
  registrationDate: Date | null;
}

// Reads behind the public lookups and the duplicate-contact checks.
@Injectable()
export class LookupsRepository {
  constructor(private readonly prisma: PrismaService) {}

  publicFamily(familyId: string): Promise<PublicFamily | null> {
    return this.prisma.family.findFirst({
      where: { familyId },
      select: { familyId: true, familyName: true, headName: true, status: true, registrationDate: true },
    });
  }

  familyByCardToken(token: string): Promise<PublicFamily | null> {
    return this.prisma.family.findFirst({
      where: { verifyToken: token },
      select: { familyId: true, familyName: true, headName: true, status: true, registrationDate: true },
    });
  }

  // Whether a login belongs to an approved family or student (or is an administrator).
  async isRegistered(user: UserRow): Promise<boolean> {
    return (await communityAccount(this.prisma, user)) !== null;
  }

  memberCount(familyId: string): Promise<number> {
    return this.prisma.familyMember.count({ where: { familyId } });
  }

  // Matched on the stored last 10 digits, so "+91 98765 43210" finds "9876543210".
  application(applicationId: string, mobileDigits: string): Promise<Application | null> {
    return this.prisma.application.findFirst({ where: { applicationId, mobileDigits } });
  }

  studentApplication(applicationId: string, mobileDigits: string): Promise<StudentApplication | null> {
    return this.prisma.studentApplication.findFirst({ where: { applicationId, mobileDigits } });
  }

  // Student registrations: a mobile already used by another student application or student record.
  async studentMobileTaken(target: string, excludeApplicationId?: string): Promise<boolean> {
    return this.any([
      this.prisma.studentApplication.count({ where: { mobileDigits: target, ...NOT_REJECTED, ...notId(excludeApplicationId) } }),
      this.prisma.student.count({ where: { mobileDigits: target } }),
    ]);
  }

  async studentEmailTaken(target: string, excludeApplicationId?: string): Promise<boolean> {
    return this.any([
      this.prisma.studentApplication.count({ where: { email: target, ...NOT_REJECTED, ...notId(excludeApplicationId) } }),
      this.prisma.student.count({ where: { email: target } }),
    ]);
  }

  // Only what an admin has approved: approving an application makes the family / student ACTIVE and
  // approving a Sagun Bandhan profile makes it APPROVED, so each count rises at that moment (and falls
  // when a record is deactivated, rejected or deleted).
  async activeCounts(): Promise<{ families: number; members: number; students: number; sagunProfiles: number }> {
    const [families, members, students, sagunProfiles] = await Promise.all([
      this.prisma.family.count({ where: { status: "ACTIVE" } }),
      this.prisma.familyMember.count({ where: { status: "ACTIVE" } }),
      this.prisma.student.count({ where: { status: "ACTIVE" } }),
      this.prisma.sagunProfile.count({ where: { status: "APPROVED" } }),
    ]);
    return { families, members, students, sagunProfiles };
  }

  // Duplicate-contact checks on the stored digits (last 10 of the mobile, kept
  // by the repositories) and trimmed emails (matched case-insensitively by the
  // column collation). Rejected applications never count; a NULL status does.

  // Public "is this mobile free?" check (all five contact sources).
  async mobileUsedAnywhere(target: string): Promise<boolean> {
    return this.any([
      this.prisma.application.count({ where: { mobileDigits: target, ...NOT_REJECTED } }),
      this.prisma.family.count({ where: { contactDigits: target } }),
      this.prisma.familyMember.count({ where: { mobileDigits: target, linkPending: false } }),
      this.prisma.studentApplication.count({ where: { mobileDigits: target, ...NOT_REJECTED } }),
      this.prisma.student.count({ where: { mobileDigits: target } }),
    ]);
  }

  // Mobile already claimed, checked when an application is submitted.
  async mobileTaken(target: string, excludeApplicationId?: string): Promise<boolean> {
    return this.any([
      this.prisma.application.count({ where: { mobileDigits: target, ...NOT_REJECTED, ...notId(excludeApplicationId) } }),
      this.prisma.family.count({ where: { contactDigits: target } }),
      this.prisma.familyMember.count({ where: { mobileDigits: target, linkPending: false } }),
    ]);
  }

  async emailTaken(target: string, excludeApplicationId?: string): Promise<boolean> {
    return this.any([
      this.prisma.application.count({ where: { email: target, ...NOT_REJECTED, ...notId(excludeApplicationId) } }),
      this.prisma.family.count({ where: { email: target } }),
      this.prisma.familyMember.count({ where: { email: target, linkPending: false } }),
      this.prisma.studentApplication.count({ where: { email: target, ...NOT_REJECTED, ...notId(excludeApplicationId) } }),
      this.prisma.student.count({ where: { email: target } }),
    ]);
  }

  private async any(counts: Promise<number>[]): Promise<boolean> {
    return (await Promise.all(counts)).some((count) => count > 0);
  }
}
