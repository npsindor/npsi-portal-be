import { Injectable } from "@nestjs/common";
import { verifiedPhone } from "../common/eligibility/login-account.js";
import type { UserRow } from "../common/session/session.service.js";
import { type EventRegistrationVo, toEventRegistrationVo } from "../event-registrations/vo/event-registrations.vo.js";
import { toFamilyVo } from "../families/vo/families.vo.js";
import { toFamilyMemberVo } from "../family-members/vo/family-members.vo.js";
import { type FeedbackVo, toFeedbackVo } from "../feedback/vo/feedback.vo.js";
import { MembershipRepository } from "../membership/membership.repository.js";
import { toStudentVo } from "../students/vo/students.vo.js";
import { MeRepository } from "./me.repository.js";
import type { MyFamilyVo, MyOpenTransferRequestVo } from "./vo/me.vo.js";

// Narrow, purpose-built reads for the logged-in member, so the UI never has to
// fetch whole sensitive tables and filter them client-side.
@Injectable()
export class MeService {
  constructor(
    private readonly repo: MeRepository,
    private readonly membership: MembershipRepository,
  ) {}

  async family(user: UserRow): Promise<MyFamilyVo> {
    // Account-first registrations own their family / student record; older ones are found by email.
    let family = await this.repo.activeFamilyOwnedBy(user.id);
    if (!family && user.email) family = await this.repo.activeFamilyByEmail(user.email);
    // Administrators are never linked to a family through a member record.
    if (!family && user.role !== "admin") {
      const familyId = await this.repo.memberFamilyId(user.email, verifiedPhone(user));
      if (familyId) family = await this.repo.familyByFamilyId(familyId);
    }
    const members = family?.familyId ? await this.repo.membersOfFamily(family.familyId) : [];
    const student = (await this.repo.studentOwnedBy(user.id)) ?? (user.email ? await this.repo.studentByEmail(user.email) : null);
    return { family: family ? toFamilyVo(family) : null, members: members.map(toFamilyMemberVo), student: student ? toStudentVo(student) : null };
  }

  async feedback(user: UserRow): Promise<FeedbackVo[]> {
    return user.email ? (await this.repo.feedbackByEmail(user.email)).map(toFeedbackVo) : [];
  }

  // Every registration of the member's family (cancelled ones included), newest first; the
  // family is the one event registration checks against.
  async openTransferRequests(user: UserRow): Promise<MyOpenTransferRequestVo[]> {
    return (await this.repo.openTransferRequestsBy(user.id)).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
  }

  async eventRegistrations(user: UserRow): Promise<EventRegistrationVo[]> {
    const familyId = await this.membership.ownFamilyId(user);
    return familyId ? (await this.repo.eventRegistrationsOfFamily(familyId)).map(toEventRegistrationVo) : [];
  }
}
