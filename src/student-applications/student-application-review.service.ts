import { Injectable, Optional } from "@nestjs/common";
import { AuthService } from "../auth/auth.service.js";
import { addRegistrationDonor } from "../blood-help/registration-donor.js";
import { CertificatesService } from "../certificates/certificates.service.js";
import { type AdminScope, OUTSIDE_VILLAGES, SUPER_ADMIN_SCOPE } from "../common/admin-access/admin-scope.js";
import { type ReviewDto, reviewRemarks } from "../common/dto/review.dto.js";
import { APPROVAL_EMAIL_IS_FAMILY_LOGIN, bindsToFamily, loginAccount, loginAccountForEmail } from "../common/eligibility/login-account.js";
import { ApiError } from "../common/filters/api-error.js";
import { ApplicantNotifier, type Outbound } from "../common/messaging/applicant-notifier.service.js";
import { randomId } from "../common/utils/crypto.js";
import { createWithDisplayId } from "../common/utils/display-ids.js";
import { type Db, PrismaService } from "../database/prisma.service.js";
import type { Student, StudentApplication } from "../generated/prisma/client.js";
import { asLang, type NotificationKey, userNotification, workflowNotification } from "../notifications/notification-texts.js";
import { NotificationsRepository } from "../notifications/notifications.repository.js";
import { assertFeeSettled } from "../registrations/registration.rules.js";
import { StudentsRepository } from "../students/students.repository.js";
import { toStudentVo } from "../students/vo/students.vo.js";
import { TransactionsRepository } from "../transactions/transactions.repository.js";
import { StudentApplicationsRepository } from "./student-applications.repository.js";
import type { StudentApplicationReviewVo } from "./vo/student-application-review.vo.js";
import { toStudentApplicationVo } from "./vo/student-applications.vo.js";

// An admin's decision on a student registration application, in one
// transaction. Approving creates the ACTIVE student record, marks the
// application APPROVED and notifies the student, who is then invited to the
// portal (best effort, after the commit). Rejecting or asking for a correction
// records the remarks and notifies the applicant.
@Injectable()
export class StudentApplicationReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly applications: StudentApplicationsRepository,
    private readonly students: StudentsRepository,
    private readonly notifications: NotificationsRepository,
    private readonly auth: AuthService,
    private readonly transactions: TransactionsRepository,
    private readonly notifier: ApplicantNotifier,
    @Optional() private readonly certificates?: CertificatesService,
  ) {}

  // Student applications carry no village, so only an admin with access to all villages may decide them.
  async review(id: string, dto: ReviewDto, scope: AdminScope = SUPER_ADMIN_SCOPE): Promise<StudentApplicationReviewVo> {
    if (!scope.allVillages) throw new ApiError(403, OUTSIDE_VILLAGES);
    const remarks = reviewRemarks(dto, (message) => new ApiError(400, message));
    let outbound: Outbound | null = null;
    const result = await this.prisma.$transaction(async (tx): Promise<{ application: StudentApplication; student: Student | null }> => {
      const application = await this.applications.findById(id, tx);
      if (!application) throw new ApiError(404, "Application not found.");
      if (application.status === "APPROVED") throw new ApiError(409, "This application has already been approved.");
      const lang = application.lang ? asLang(application.lang) : (dto.lang ?? "en");
      const notify = (key: NotificationKey, vars: Record<string, string | null | undefined>) => {
        outbound = { key, vars, lang, name: application.studentName, email: application.email, mobile: application.mobile };
        return application.userId ? this.notifications.create(userNotification(key, application.userId, vars, lang), tx) : null;
      };
      if (dto.decision !== "APPROVED") {
        const updated = await this.applications.update(id, { status: dto.decision, adminRemarks: remarks, reviewedDate: new Date() }, tx);
        const key = dto.decision === "REJECTED" ? "studentRejected" : "studentCorrection";
        if (!application.userId) await this.notifications.create(workflowNotification(key, application.applicationId, { remarks }, lang), tx);
        await notify(key, { remarks });
        return { application: updated as StudentApplication, student: null };
      }
      const fee = await this.transactions.feeFor(application.applicationId, tx);
      if (fee) assertFeeSettled(fee.paymentStatus);
      if (await this.attachesToFamilyLogin(application, tx)) throw new ApiError(409, APPROVAL_EMAIL_IS_FAMILY_LOGIN);
      let linkedMembershipId = application.linkedMembershipId;
      if (application.linkedMemberId) {
        const linkedMember = await tx.familyMember.findFirst({
          where: { id: application.linkedMemberId, familyId: application.linkedFamilyId ?? undefined, status: "ACTIVE" },
          select: { membershipId: true },
        });
        if (!linkedMember) throw new ApiError(409, "The linked family membership is no longer active. Verify the family link before approving.");
        linkedMembershipId = linkedMember.membershipId;
      }
      const student = await createWithDisplayId(
        "NPSI-STU-",
        (prefix) => this.students.latestDisplayIds(prefix, tx),
        (studentId) =>
          this.students.create(
            {
              id: randomId(),
              studentId,
              studentName: application.studentName,
              fatherName: application.fatherName,
              motherName: application.motherName,
              educationLevel: application.educationLevel,
              status: "ACTIVE",
              mobile: application.mobile,
              email: application.email,
              dob: application.dob,
              gender: application.gender,
              course: application.course,
              institution: application.institution,
              academicYear: application.academicYear,
              guardianName: application.guardianName,
              guardianMobile: application.guardianMobile,
              address: application.address,
              city: application.city,
              district: application.district,
              state: application.state,
              pincode: application.pincode,
              photoUrl: application.photoUrl,
              registrationDate: new Date(),
              applicationId: application.applicationId,
              linkedFamilyId: application.linkedFamilyId,
              linkedMembershipId,
              userId: application.userId,
            },
            tx,
          ),
      );
      const updated = await this.applications.update(
        id,
        { status: "APPROVED", adminRemarks: remarks ?? undefined, reviewedDate: new Date(), resultingStudentId: student.studentId },
        tx,
      );
      // Ticked "I want to become a blood donor": the student joins the Blood Donor list (name and mobile only).
      if (application.becomeDonor)
        await addRegistrationDonor(tx, {
          userId: application.userId,
          bloodGroup: application.bloodGroup,
          name: application.studentName,
          mobile: application.mobile,
        });
      await this.notifications.create(workflowNotification("studentApproved", student.studentId as string, { studentId: student.studentId }, lang), tx);
      await notify("studentApproved", { studentId: student.studentId });
      return { application: updated as StudentApplication, student };
    });
    const { application, student } = result;
    const viaAccount = Boolean(application.userId);
    if (outbound && (viaAccount || !student)) await this.notifier.deliver([outbound]);
    if (student && !viaAccount && application.email) {
      const email = application.email;
      await this.auth
        .invite({ email, role: "user", fullName: application.studentName, phone: application.mobile || application.guardianMobile || undefined }, "student")
        .then(() => this.applications.linkToAccount(application.id, email))
        .catch((error: unknown) => console.error("[approval] invite failed:", error instanceof Error ? error.message : error));
    }
    // The new student's Registration Certificate by email (and WhatsApp when set up), in the background.
    if (student?.studentId) void this.certificates?.issueForApproval("STUDENT", student.studentId);
    return { application: toStudentApplicationVo(application), student: student ? toStudentVo(student) : null };
  }

  // Approving links the new student to a login: the applicant's own account, or the account the invitation finds by
  // email. If that login is a Family Member account the student would be attached to it (role crossover), so the admin
  // must ask for the student's own email instead. A student linked to a family member may use that member's own email.
  private async attachesToFamilyLogin(application: StudentApplication, tx: Db): Promise<boolean> {
    if (application.userId) {
      const owner = await tx.user.findUnique({ where: { id: application.userId } });
      return owner ? bindsToFamily(await loginAccount(tx, owner)) : false;
    }
    const email = application.email?.trim().toLowerCase();
    if (!email) return false;
    if (application.linkedMemberId) {
      const member = await tx.familyMember.findFirst({ where: { id: application.linkedMemberId }, select: { email: true } });
      if (member?.email?.trim().toLowerCase() === email) return false;
    }
    return bindsToFamily(await loginAccountForEmail(tx, email));
  }
}
