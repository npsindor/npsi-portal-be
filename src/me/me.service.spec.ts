import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import type { Family, Student } from "../generated/prisma/client.js";
import type { MembershipRepository } from "../membership/membership.repository.js";
import { fakeMembership } from "../testing/fake-repo.js";
import { as, rejectsWith, user } from "../testing/fakes.js";
import { eventRegistrationRow, familyMemberRow, familyRow, feedbackRow, studentRow } from "../testing/rows.js";
import type { MeRepository } from "./me.repository.js";
import { ADMIN_NO_FAMILY, ALREADY_IN_OTHER_FAMILY, HOME_HEAD_ONLY, MeService, NO_INVITATION } from "./me.service.js";

const fakeRepo = (activeFamily = true) => ({
  activeFamilyOwnedBy: mock.fn(async (): Promise<Family | null> => null),
  studentOwnedBy: mock.fn(async (): Promise<Student | null> => null),
  activeFamilyByEmail: mock.fn(async (): Promise<Family | null> => (activeFamily ? familyRow({ id: "f1", familyId: "FAM-1" }) : null)),
  memberFamilyId: mock.fn(async (_email: string | null, _mobile: string | null): Promise<string | null> => "FAM-2"),
  familyByFamilyId: mock.fn(async (familyId: string) => familyRow({ id: "f2", familyId })),
  withVerifyToken: mock.fn(async (family: Family) => ({ ...family, verifyToken: family.verifyToken ?? "token-1" })),
  membersOfFamily: mock.fn(async (_familyId: string) => [familyMemberRow({ id: "m1", dob: new Date("2000-05-06T00:00:00Z") })]),
  studentByEmail: mock.fn(async (): Promise<Student | null> => studentRow({ id: "s1" })),
  feedbackByEmail: mock.fn(async () => [feedbackRow({ id: "fb1", questions: ["q"] })]),
  eventRegistrationsOfFamily: mock.fn(async (_familyId: string) => [eventRegistrationRow({ id: "r1", status: "CANCELLED" })]),
});
const meService = (repo: ReturnType<typeof fakeRepo>) => new MeService(as<MeRepository>(repo), as<MembershipRepository>(fakeMembership()));

describe("MeService.family", () => {
  test("uses the member's ACTIVE family and maps every record to the camelCase API shape", async () => {
    const repo = fakeRepo();
    const result = await meService(repo).family(user());
    assert.deepEqual([result.family?.id, result.family?.familyId], ["f1", "FAM-1"]);
    assert.deepEqual([result.members[0].id, result.members[0].dob], ["m1", "2000-05-06"]);
    assert.equal(result.student?.id, "s1");
    assert.equal(repo.membersOfFamily.mock.calls[0].arguments[0], "FAM-1");
  });
  test("falls back to the family the member is listed in", async () => {
    const result = await meService(fakeRepo(false)).family(user());
    assert.equal(result.family?.familyId, "FAM-2");
  });
  test("nothing found: nulls and empty members", async () => {
    const repo = fakeRepo(false);
    repo.memberFamilyId.mock.mockImplementation(async () => null);
    repo.studentByEmail.mock.mockImplementation(async () => null);
    assert.deepEqual(await meService(repo).family(user()), { family: null, members: [], student: null, canManageMembers: false, myMemberId: null });
  });
  test("users without an email get nothing by email; a verified mobile still finds their member record", async () => {
    const repo = fakeRepo(false);
    repo.memberFamilyId.mock.mockImplementation(async (email: string | null, mobile: string | null) => (email || mobile ? "FAM-2" : null));
    assert.deepEqual(await meService(repo).family(user({ email: null, phoneVerified: false })), {
      family: null,
      members: [],
      student: null,
      canManageMembers: false,
      myMemberId: null,
    });
    assert.equal(repo.activeFamilyByEmail.mock.callCount(), 0);
    assert.deepEqual(repo.memberFamilyId.mock.calls[0].arguments, [null, null], "an unverified mobile is not used");
    const byMobile = await meService(repo).family(user({ email: null, phone: "+91 91000 00007", phoneVerified: true }));
    assert.equal(byMobile.family?.familyId, "FAM-2");
    assert.deepEqual(repo.memberFamilyId.mock.calls[1].arguments, [null, "9100000007"]);
  });
});

describe("MeService.feedback", () => {
  test("own feedback, mapped", async () => {
    const service = meService(fakeRepo());
    const [feedback] = await service.feedback(user());
    assert.deepEqual([feedback.id, feedback.questions, feedback.archived], ["fb1", ["q"], false]);
    assert.deepEqual(await service.feedback(user({ email: null })), []);
  });
});

describe("MeService.eventRegistrations", () => {
  test("the member's family's registrations, cancelled ones included; nothing without a family", async () => {
    const repo = fakeRepo();
    const [registration] = await meService(repo).eventRegistrations(user({ id: "u-m" }));
    assert.deepEqual([registration.id, registration.status], ["r1", "CANCELLED"]);
    assert.equal(repo.eventRegistrationsOfFamily.mock.calls[0].arguments[0], "NPSI-FAM-000001");
    assert.deepEqual(await meService(repo).eventRegistrations(user()), []);
  });
});

describe("MeService family invitations", () => {
  const invitation = (extra: object = {}) => ({
    id: "m-9",
    name: "Sunita",
    relationship: "Wife",
    email: "member@example.com",
    mobileDigits: "9876543210",
    familyId: "FAM-9",
    family: { familyName: "Patidar", headName: "Ramesh", village: null, nativePlace: "Ghughri" },
    ...extra,
  });
  const inviteRepo = (rows = [invitation()], account: object = { type: "NONE", status: "NONE", familyId: null }) => ({
    ...fakeRepo(false),
    invitationsFor: mock.fn(async (_email: string | null, _mobile: string | null, memberId?: string) => rows.filter((row) => !memberId || row.id === memberId)),
    loginAccountOf: mock.fn(async () => account),
    acceptInvitation: mock.fn(async (_id: string) => ({})),
    declineInvitation: mock.fn(async (..._args: unknown[]) => ({})),
  });
  const service = (repo: ReturnType<typeof inviteRepo>) => new MeService(as<MeRepository>(repo), as<MembershipRepository>(fakeMembership()));

  test("lists invitations for the account's verified email and mobile only", async () => {
    const repo = inviteRepo();
    const [row] = await service(repo).familyInvitations(user());
    assert.deepEqual([row.memberId, row.familyId, row.village], ["m-9", "FAM-9", "Ghughri"]);
    assert.deepEqual(repo.invitationsFor.mock.calls[0].arguments.slice(0, 2), ["member@example.com", "9876543210"]);
    await service(repo).familyInvitations(user({ isVerified: false, phoneVerified: false }));
    assert.deepEqual(repo.invitationsFor.mock.calls[1].arguments.slice(0, 2), [null, null], "unverified contacts find nothing");
    assert.deepEqual(await service(repo).familyInvitations(user({ role: "admin" })), []);
  });
  test("accepting links the member; another active family or an admin account is refused; no invitation is a 404", async () => {
    const repo = inviteRepo();
    await service(repo).acceptFamilyInvitation(user(), "m-9");
    assert.equal(repo.acceptInvitation.mock.calls[0].arguments[0], "m-9");
    await rejectsWith(service(repo).acceptFamilyInvitation(user(), "m-x"), 404, NO_INVITATION);
    await rejectsWith(service(repo).acceptFamilyInvitation(user({ role: "admin" }), "m-9"), 403, ADMIN_NO_FAMILY);
    const taken = inviteRepo([invitation()], { type: "FAMILY", status: "ACTIVE", familyId: "FAM-1" });
    await rejectsWith(service(taken).acceptFamilyInvitation(user(), "m-9"), 409, ALREADY_IN_OTHER_FAMILY);
    assert.equal(taken.acceptInvitation.mock.callCount(), 0);
  });
  test("declining takes this account's contacts off the member; it stays pending only for someone else's contact", async () => {
    const repo = inviteRepo([invitation(), invitation({ id: "m-10", mobileDigits: "9111111111" })]);
    await service(repo).declineFamilyInvitation(user(), "m-9");
    assert.deepEqual(repo.declineInvitation.mock.calls[0].arguments, ["m-9", true, true, false]);
    await service(repo).declineFamilyInvitation(user(), "m-10");
    assert.deepEqual(repo.declineInvitation.mock.calls[1].arguments, ["m-10", true, false, true], "the other mobile still waits for its owner");
    await rejectsWith(service(repo).declineFamilyInvitation(user(), "m-x"), 404, NO_INVITATION);
  });
});

describe("MeService.setHomeVisibility", () => {
  test("the head's login switches the family's home-page visibility; anyone else is refused", async () => {
    const repo = { ...fakeRepo(), setShowOnHome: mock.fn(async (_familyId: string, showOnHome: boolean) => ({ showOnHome })) };
    const service = new MeService(as<MeRepository>(repo), as<MembershipRepository>(fakeMembership()));
    assert.deepEqual(await service.setHomeVisibility(user({ id: "u-m" }), false), { showOnHome: false });
    assert.deepEqual(repo.setShowOnHome.mock.calls[0].arguments, ["NPSI-FAM-000001", false]);
    await rejectsWith(service.setHomeVisibility(user({ id: "u-kid" }), false), 403, HOME_HEAD_ONLY);
    await rejectsWith(service.setHomeVisibility(user({ id: "u-new" }), true), 403, HOME_HEAD_ONLY);
  });
});
