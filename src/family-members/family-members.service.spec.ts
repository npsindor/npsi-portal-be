import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { PrismaService } from "../database/prisma.service.js";
import type { MembershipRepository } from "../membership/membership.repository.js";
import { FAM, type FakeAccountRecords, fakeMembership, fakeModelRepo, fakePrisma, TX } from "../testing/fake-repo.js";
import { admin, as, rejectsWith, user } from "../testing/fakes.js";
import { familyMemberRow } from "../testing/rows.js";
import type { FamilyMembersRepository } from "./family-members.repository.js";
import { FamilyMembersService, HEAD_ONLY, ONE_HEAD } from "./family-members.service.js";

const member = () => user({ id: "u-m" });
const build = (accounts?: FakeAccountRecords) => {
  const repo = fakeModelRepo(familyMemberRow, [
    familyMemberRow({ id: "m-own", familyId: FAM, status: "ACTIVE", email: "son@example.com", mobile: "9000000001" }),
    familyMemberRow({ id: "m-other", familyId: "OTHER" }),
  ]);
  repo.latestDisplayIds.mock.mockImplementation(async (prefix: string) =>
    prefix === "NPSI-MEB-000001" ? ["NPSI-MEB-00000103", "NPSI-MEB-00000101"] : ["NPSI-MEM-000051"],
  );
  return {
    service: new FamilyMembersService(as<PrismaService>(fakePrisma(accounts)), as<FamilyMembersRepository>(repo), as<MembershipRepository>(fakeMembership())),
    repo,
  };
};

describe("FamilyMembersService", () => {
  test("members add to their own family only, with the form's fields", async () => {
    const { service } = build();
    const created = await service.create({ familyId: FAM, name: "Kid", relationship: "Son", dob: "2015-03-04", status: "INACTIVE" }, member());
    assert.deepEqual([created.membershipId, created.familyId, created.dob, created.status], ["NPSI-MEB-00000104", FAM, "2015-03-04", "ACTIVE"]);
    await rejectsWith(service.create({ familyId: "OTHER", name: "X", relationship: "Son" }, member()), 403, "You can only add members to your own family.");
    await rejectsWith(service.create({ familyId: FAM, name: "<b>", relationship: "Son" }, member()), 400, 'The "name" field cannot contain < or > characters.');
  });
  test("members give a family member a photo uploaded to the portal (shown on the card and the birthday wishes); never an outside link", async () => {
    const { service } = build();
    const photo = "https://api.npsindore.org/uploads/8a36a244-c5f8-4068-91ea-127a7857679f.jpg";
    const created = await service.create({ familyId: FAM, name: "Neha", relationship: "Daughter", photoUrl: ` ${photo} ` }, member());
    assert.equal(created.photoUrl, photo);
    for (const photoUrl of ["/x.png", "https://evil.example/a.jpg", "javascript:alert(1)", "https://api.npsindore.org/uploads/../secret.jpg"])
      await rejectsWith(
        service.create({ familyId: FAM, name: "X", relationship: "Son", photoUrl }, member()),
        400,
        "The photo must be an image uploaded to the portal.",
      );
    // Change it, remove it ("" clears), and an older photo sent back unchanged is kept.
    const other = "http://localhost:4001/uploads/1f0e4b0a-2c3d-4e5f-8a9b-0c1d2e3f4a5b.png";
    assert.equal((await service.update(created.id, { photoUrl: other }, member())).photoUrl, other);
    await rejectsWith(
      service.update(created.id, { photoUrl: "https://evil.example/a.jpg" }, member()),
      400,
      "The photo must be an image uploaded to the portal.",
    );
    assert.equal((await service.update(created.id, { photoUrl: "" }, member())).photoUrl, null);
    const { service: legacy, repo } = build();
    repo.stored.push(familyMemberRow({ id: "m-old", familyId: FAM, photoUrl: "/legacy/photo.jpg" }));
    assert.equal((await legacy.update("m-old", { name: "Renamed", photoUrl: "/legacy/photo.jpg" }, member())).photoUrl, "/legacy/photo.jpg");
    // A form that doesn't send the photo leaves it as it is.
    assert.equal((await legacy.update("m-old", { name: "Again" }, member())).photoUrl, "/legacy/photo.jpg");
  });
  test("marital status: Single is kept like Unmarried; a spouse, father or mother is always Married", async () => {
    const { service } = build();
    const single = await service.create({ familyId: FAM, name: "Mohan", relationship: "Brother", dob: "1995-01-01", maritalStatus: "SINGLE" }, member());
    assert.equal(single.maritalStatus, "SINGLE");
    assert.equal((await service.update(single.id, { maritalStatus: "UNMARRIED" }, member())).maritalStatus, "UNMARRIED");
    assert.equal((await service.update(single.id, { maritalStatus: "SINGLE" }, member())).maritalStatus, "SINGLE");
    const wife = await service.create({ familyId: FAM, name: "Sita", relationship: "Spouse", maritalStatus: "SINGLE" }, member());
    assert.equal(wife.maritalStatus, "MARRIED");
  });
  test("a registered family's new member is ACTIVE at once (no admin approval); the client can't set the status", async () => {
    const { service, repo } = build();
    const created = await service.create({ familyId: FAM, name: "Kid", relationship: "Son", status: "INACTIVE" }, member());
    assert.equal(created.status, "ACTIVE");
    const adult = await service.create(
      { familyId: FAM, name: "Brother", relationship: "Brother", dob: "1995-01-02", mobile: "9000000077", email: "brother@example.com" },
      member(),
    );
    assert.equal(adult.status, "ACTIVE", "an adult with a mobile and an email that is nobody's login");
    repo.stored.push(familyMemberRow({ id: "m-pending", familyId: FAM, status: "PENDING" }));
    assert.equal(
      (await service.update("m-pending", { status: "ACTIVE", name: "Still waiting" }, member())).status,
      "PENDING",
      "an older pending member stays with the admin",
    );
    assert.equal(
      (await service.update("m-own", { status: "INACTIVE", name: "Same person" }, member())).status,
      "ACTIVE",
      "a head can't change status either way",
    );
  });
  test("a changed mobile / email keeps the member ACTIVE; one outside the family waits for its owner to accept", async () => {
    const { service } = build({
      users: [
        { id: "u-someone", email: "someone@example.com", role: "user", status: "active" },
        { id: "u-son", email: "son@example.com", role: "user", status: "active", isVerified: true },
      ],
      families: [{ familyId: FAM, email: "member@example.com", status: "ACTIVE" }],
      members: [{ id: "m-own", familyId: FAM, email: "son@example.com", status: "ACTIVE", family: { status: "ACTIVE" } }],
    });
    const same = await service.update("m-own", { email: "SON@example.com", mobile: "+91 90000 00001" }, member());
    assert.deepEqual([same.status, same.linkPending], ["ACTIVE", false], "unchanged contacts");
    const someone = await service.update("m-own", { email: "someone@example.com" }, member());
    assert.deepEqual([someone.status, someone.linkPending], ["ACTIVE", true], "another person's login waits for them");
    const stillWaiting = await service.update("m-own", { email: "son@example.com" }, member());
    assert.equal(stillWaiting.linkPending, true, "the other contact (a number nobody registered) still waits");
    const back = await service.update("m-own", { email: "son@example.com", mobile: "" }, member());
    assert.equal(back.linkPending, false, "a login already in this family needs no acceptance");
  });
  test("adding a member: own contact or a login of this family links at once; anyone else's (or a new number) waits", async () => {
    const { service } = build({
      users: [
        { id: "u-someone", email: "someone@example.com", role: "user", status: "active" },
        { id: "u-m", email: "me@example.com", role: "user", status: "active" },
      ],
    });
    const add = (extra: object) =>
      service.create({ familyId: FAM, name: "Someone", relationship: "Brother", ...extra }, user({ id: "u-m", email: "me@example.com", phone: "9000000055" }));
    const other = await add({ email: "Someone@Example.com" });
    assert.deepEqual([other.status, other.linkPending], ["ACTIVE", true]);
    assert.equal((await add({ email: "me@example.com" })).linkPending, false, "the head's own email");
    assert.equal((await add({ mobile: "9000000055" })).linkPending, false, "the head's own verified mobile (e.g. on a child)");
    assert.equal((await add({ mobile: "9000000066" })).linkPending, true, "a number nobody registered yet: whoever registers with it decides");
    assert.equal((await add({ name: "No contact" })).linkPending, false);
  });
  test("only the head's login adds, edits and removes members; another member edits only their own record", async () => {
    const { service } = build();
    const kid = user({ id: "u-kid" });
    await rejectsWith(service.create({ familyId: FAM, name: "New", relationship: "Son" }, kid), 403, HEAD_ONLY);
    assert.equal((await service.update("m-own", { name: "My own name" }, kid)).name, "My own name", "their own record");
    const added = await service.create({ familyId: FAM, name: "Sibling", relationship: "Daughter" }, member());
    await rejectsWith(service.update(added.id, { name: "Not mine" }, kid), 403, HEAD_ONLY);
    await rejectsWith(service.remove(added.id, kid), 403, HEAD_ONLY);
    // Nobody else makes themselves the head (that would hand over the head's rights).
    await rejectsWith(service.update("m-own", { relationship: "Head" }, kid), 403, ONE_HEAD);
  });
  test("one head per family: the head's login may add the head record only while the family has none", async () => {
    const none = build();
    assert.equal(
      (await none.service.create({ familyId: FAM, name: "Me", relationship: "Head" }, member())).relationship,
      "Head",
      "an older family without one",
    );
    const { service } = build({ members: [{ id: "m-head", familyId: FAM, relationship: "Head", status: "ACTIVE" }] });
    await rejectsWith(service.create({ familyId: FAM, name: "Second", relationship: "Head" }, member()), 403, ONE_HEAD);
    const added = await service.create({ familyId: FAM, name: "Sibling", relationship: "Daughter" }, member());
    await rejectsWith(service.update(added.id, { relationship: "Self" }, member()), 403, ONE_HEAD);
  });
  test("a head can't add an active member of another family (that is a transfer) or an administrator's email", async () => {
    const { service } = build({
      users: [{ id: "u-admin", email: "admin@npsindore.org", role: "admin" }],
      members: [{ id: "x-1", familyId: "OTHER", email: "taken@example.com", mobileDigits: "9111111111", status: "ACTIVE" }],
    });
    const add = (extra: object) => service.create({ familyId: FAM, name: "Someone", relationship: "Brother", ...extra }, member());
    const elsewhere =
      "This mobile number or email already belongs to an active member of another family. To move them into your family, send a transfer request instead.";
    await rejectsWith(add({ email: "taken@example.com" }), 409, elsewhere);
    await rejectsWith(add({ mobile: "+91 91111 11111" }), 409, elsewhere);
    await rejectsWith(add({ email: "admin@npsindore.org" }), 409, "This email belongs to an administrator account and can't be added as a family member.");
    await rejectsWith(service.update("m-own", { email: "admin@npsindore.org" }, member()), 409, /administrator account/);
    assert.equal((await add({ email: "fresh@example.com" })).status, "ACTIVE");
  });
  test("a staff member with family access approves members of their villages' families: status only", async () => {
    const staffUser = user({ id: "u-staff" });
    const { service } = build({
      adminAccess: [{ userId: "u-staff", active: true, areas: ["FAMILIES"], allVillages: false, villages: ["Rampura"] }],
      families: [
        { familyId: FAM, village: "Rampura", status: "ACTIVE" },
        { familyId: "OTHER", village: "Khedi", status: "ACTIVE" },
      ],
    });
    assert.equal((await service.update("m-own", { status: "INACTIVE" }, staffUser)).status, "INACTIVE");
    await rejectsWith(service.update("m-other", { status: "ACTIVE" }, staffUser), 403, "This record belongs to a village outside your admin access.");
    // Anything beyond the status goes through the normal own-family rules (the staff member has no family here).
    await rejectsWith(service.update("m-own", { status: "ACTIVE", name: "X" }, staffUser), 403, "No family found for your account.");
  });
  test("members edit and remove only their own family's members", async () => {
    const { service } = build();
    const updated = await service.update("m-own", { name: "N", membershipId: "HACK" } as never, member());
    assert.equal(updated.name, "N");
    await rejectsWith(service.update("m-other", { name: "N" }, member()), 403, "You can only update members of your own family.");
    await rejectsWith(service.update("m-own", { name: "N" }, user()), 403, "No family found for your account.");
    await rejectsWith(service.remove("m-other", member()), 403, "You can only remove members of your own family.");
    await service.remove("m-own", member());
  });
  test("a family can't remove its head or change the head's relationship; an administrator can", async () => {
    const { service, repo } = build();
    repo.stored.push(familyMemberRow({ id: "m-head", familyId: FAM, relationship: "Head", status: "ACTIVE", name: "Ashish" }));
    await rejectsWith(service.remove("m-head", member()), 403, "The head of the family can't be removed. Ask an administrator if the head needs to change.");
    await rejectsWith(
      service.update("m-head", { relationship: "Other" }, member()),
      403,
      "The head of the family's relationship can't be changed. Ask an administrator if the head needs to change.",
    );
    // The head still edits his own details, and saving the form with relationship "Head" (or "Self") is fine.
    assert.equal((await service.update("m-head", { name: "Ashish Patidar", relationship: "Head", dob: "1987-11-27" }, member())).name, "Ashish Patidar");
    assert.equal((await service.update("m-head", { relationship: "Self" }, member())).relationship, "Self");
    assert.equal((await service.update("m-head", { relationship: "Father" }, admin())).relationship, "Father");
    await service.remove("m-head", admin());
  });
  test("admins: batch with consecutive ids (200 with [] for nothing), any update, 404", async () => {
    const { service, repo } = build();
    assert.deepEqual(await service.createBatch([]), { status: 200, records: [] });
    const batch = await service.createBatch([
      { familyId: "F", name: "A", relationship: "Self" },
      { familyId: "F", name: "B", relationship: "Son" },
    ]);
    assert.deepEqual([batch.status, ...batch.records.map((m) => m.membershipId)], [201, "NPSI-MEM-000052", "NPSI-MEM-000053"]);
    assert.equal(repo.createMany.mock.callCount(), 1);
    assert.equal((await service.update("m-other", { status: "ACTIVE" }, admin())).status, "ACTIVE");
    await rejectsWith(service.update("missing", {}, admin()), 404, "Record not found");
    await service.remove("m-other", admin());
    assert.equal((await service.list({ familyId: FAM })).length, 2);
  });
  test("every change recounts the families involved, in the same transaction", async () => {
    const { service, repo } = build();
    const recounts = () => repo.recountFamilies.mock.calls.map((call) => call.arguments);
    await service.create({ familyId: FAM, name: "Kid", relationship: "Son" }, member());
    await service.update("m-own", { name: "Renamed" }, member());
    await service.update("m-other", { familyId: FAM }, admin());
    await service.remove("m-own", member());
    await service.createBatch([{ familyId: "F", name: "A", relationship: "Self" }]);
    assert.deepEqual(recounts(), [
      [[FAM], TX],
      [["OTHER", FAM], TX],
      [[FAM], TX],
      [["F"], TX],
    ]);
  });
});
