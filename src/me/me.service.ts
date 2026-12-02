import { Injectable } from "@nestjs/common";
import { verifiedPhone } from "../common/eligibility/login-account.js";
import { ApiError } from "../common/filters/api-error.js";
import type { UserRow } from "../common/session/session.service.js";
import { type EventRegistrationVo, toEventRegistrationVo } from "../event-registrations/vo/event-registrations.vo.js";
import { toFamilyVo } from "../families/vo/families.vo.js";
import { toFamilyMemberVo } from "../family-members/vo/family-members.vo.js";
import { type FeedbackVo, toFeedbackVo } from "../feedback/vo/feedback.vo.js";
import { MembershipRepository } from "../membership/membership.repository.js";
import { toStudentVo } from "../students/vo/students.vo.js";
import { MeRepository } from "./me.repository.js";
import type { FamilyInvitationVo, MyFamilyVo, MyHomeVisibilityVo, MyOpenTransferRequestVo } from "./vo/me.vo.js";

export const HOME_HEAD_ONLY = "Only the head of the family can change whether the family is shown on the home page.";

export const NO_INVITATION = "No family invitation found for your account.";
export const ALREADY_IN_OTHER_FAMILY = "Your account already belongs to another family. To move into this family, send a transfer request instead.";
export const ADMIN_NO_FAMILY = "An administrator account can't join a family through a member record.";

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
    if (family) family = await this.repo.withVerifyToken(family);
    const members = family?.familyId ? await this.repo.membersOfFamily(family.familyId) : [];
    const student = (await this.repo.studentOwnedBy(user.id)) ?? (user.email ? await this.repo.studentByEmail(user.email) : null);
    const role = family?.familyId ? await this.membership.familyRole(user) : null;
    const mine = role?.familyId === family?.familyId ? role : null;
    return {
      family: family ? toFamilyVo(family) : null,
      members: members.map(toFamilyMemberVo),
      student: student ? toStudentVo(student) : null,
      canManageMembers: Boolean(mine?.head),
      myMemberId: mine?.memberId ?? null,
    };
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

  // Invitations wait for the account's own verified email / mobile: nobody else can accept one for it.
  private contactsOf(user: UserRow) {
    return { email: user.isVerified && user.email ? user.email.trim().toLowerCase() : null, mobile: verifiedPhone(user) };
  }

  async familyInvitations(user: UserRow): Promise<FamilyInvitationVo[]> {
    if (user.role === "admin") return [];
    const { email, mobile } = this.contactsOf(user);
    const rows = await this.repo.invitationsFor(email, mobile);
    return rows.map((row) => ({
      memberId: row.id,
      memberName: row.name,
      relationship: row.relationship,
      familyId: row.familyId,
      familyName: row.family.familyName,
      headName: row.family.headName,
      village: row.family.village || row.family.nativePlace,
    }));
  }

  async acceptFamilyInvitation(user: UserRow, memberId: string): Promise<MyFamilyVo> {
    if (user.role === "admin") throw new ApiError(403, ADMIN_NO_FAMILY);
    const { email, mobile } = this.contactsOf(user);
    const [invitation] = await this.repo.invitationsFor(email, mobile, memberId);
    if (!invitation) throw new ApiError(404, NO_INVITATION);
    const account = await this.repo.loginAccountOf(user);
    if (account.type === "FAMILY" && account.status === "ACTIVE" && account.familyId && account.familyId !== invitation.familyId)
      throw new ApiError(409, ALREADY_IN_OTHER_FAMILY);
    await this.repo.acceptInvitation(invitation.id);
    return this.family(user);
  }

  async declineFamilyInvitation(user: UserRow, memberId: string): Promise<void> {
    const { email, mobile } = this.contactsOf(user);
    const [invitation] = await this.repo.invitationsFor(email, mobile, memberId);
    if (!invitation) throw new ApiError(404, NO_INVITATION);
    const clearEmail = Boolean(email && invitation.email?.trim().toLowerCase() === email);
    const clearMobile = Boolean(mobile && invitation.mobileDigits === mobile);
    const otherLeft = Boolean((invitation.email && !clearEmail) || (invitation.mobileDigits && !clearMobile));
    await this.repo.declineInvitation(invitation.id, clearEmail, clearMobile, otherLeft);
  }

  // The head decides whether the family appears on the home page (family heads, birthday wishes); on by default.
  async setHomeVisibility(user: UserRow, showOnHome: boolean): Promise<MyHomeVisibilityVo> {
    const role = await this.membership.familyRole(user);
    if (!role?.head) throw new ApiError(403, HOME_HEAD_ONLY);
    return this.repo.setShowOnHome(role.familyId, showOnHome);
  }
}
