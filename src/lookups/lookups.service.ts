import { Injectable } from "@nestjs/common";
import { ApiError } from "../common/filters/api-error.js";
import type { UserRow } from "../common/session/session.service.js";
import { normalizeMobile } from "../common/utils/text.js";
import { AvailabilityService } from "./availability.service.js";
import type { ApplicationStatusQueryDto, EmailQueryDto, MobileQueryDto } from "./dto/lookups.dto.js";
import { LookupsRepository } from "./lookups.repository.js";
import type { ApplicationStatusVo, AvailabilityVo, FamilyVerificationVo, StatsVo } from "./vo/lookups.vo.js";

export const REGISTERED_ONLY = "Only approved members can look up a family by its ID.";

// "Ramesh Patidar" → "R***** P******": enough to match a pass holder, not to collect names.
export const maskName = (name: string | null): string | null =>
  name
    ? name
        .trim()
        .split(/\s+/)
        .map((word) => (word.length <= 1 ? word : `${[...word][0]}${"*".repeat(Math.min([...word].length - 1, 6))}`))
        .join(" ")
    : null;

// Public, unauthenticated lookups (membership-card QR checks, "track my
// application", duplicate checks for registration forms, homepage stats).
@Injectable()
export class LookupsService {
  constructor(
    private readonly repo: LookupsRepository,
    private readonly availability: AvailabilityService,
  ) {}

  // Lookup by family id (the transfer form): only for approved members, and only the name to confirm. Family ids are
  // sequential, so the card's QR code uses a random token instead (verifyCard). Security finding 3, December 2026.
  async verifyFamily(familyId: string, user: UserRow): Promise<FamilyVerificationVo> {
    if (!(await this.repo.isRegistered(user))) throw new ApiError(403, REGISTERED_ONLY);
    const family = await this.repo.publicFamily(String(familyId || "").trim());
    if (!family) throw new ApiError(404, "No family found for this ID.");
    return { family: { ...family, headName: maskName(family.headName), registrationDate: null, memberCount: null } };
  }

  // Public check of a membership card by the random token in its QR code.
  async verifyCard(token: string): Promise<FamilyVerificationVo> {
    const value = String(token || "").trim();
    const family = /^[A-Za-z0-9-]{20,64}$/.test(value) ? await this.repo.familyByCardToken(value) : null;
    if (!family?.familyId) throw new ApiError(404, "No family found for this card.");
    return { family: { ...family, headName: maskName(family.headName), memberCount: await this.repo.memberCount(family.familyId) } };
  }

  async applicationStatus(query: ApplicationStatusQueryDto): Promise<ApplicationStatusVo> {
    const applicationId = String(query.applicationId || "").trim();
    const mobile = String(query.mobile || "").trim();
    if (!applicationId || !mobile) throw new ApiError(400, "Application ID and mobile number are required.");
    const digits = normalizeMobile(mobile);
    const application = digits ? await this.repo.application(applicationId, digits) : null;
    if (application)
      return {
        applicationId: application.applicationId,
        familyHeadName: application.familyHeadName,
        familyName: application.familyName,
        status: application.status,
        submittedDate: application.submittedDate,
        reviewedDate: application.reviewedDate,
        resultingFamilyId: application.resultingFamilyId,
        adminRemarks: application.adminRemarks,
      };
    // Student applications use the same status page; shown in the same shape (the student as the "head").
    const student = digits ? await this.repo.studentApplication(applicationId, digits) : null;
    if (!student) throw new ApiError(404, "No application found for this ID and mobile number.");
    return {
      applicationId: student.applicationId,
      familyHeadName: student.studentName,
      familyName: student.studentName,
      status: student.status,
      submittedDate: student.submittedDate,
      reviewedDate: student.reviewedDate,
      resultingFamilyId: student.resultingStudentId,
      adminRemarks: student.adminRemarks,
    };
  }

  async mobileAvailability(query: MobileQueryDto): Promise<AvailabilityVo> {
    return { taken: await this.availability.isMobileUsedAnywhere(query.mobile) };
  }

  async emailAvailability(query: EmailQueryDto): Promise<AvailabilityVo> {
    return { taken: await this.availability.isEmailTaken(String(query.email || "")) };
  }

  stats(): Promise<StatsVo> {
    return this.repo.activeCounts();
  }
}
