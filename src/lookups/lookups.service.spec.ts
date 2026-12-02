import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import { as, rejectsWith, user } from "../testing/fakes.js";
import { applicationRow } from "../testing/rows.js";
import { AvailabilityService } from "./availability.service.js";
import type { LookupsRepository } from "./lookups.repository.js";
import { LookupsService, maskName, REGISTERED_ONLY } from "./lookups.service.js";

const CARD = "6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f";
const fakeRepo = () => ({
  publicFamily: mock.fn(async (id: string) =>
    id === "NPSI-FAM-000001" ? { familyId: id, familyName: "F", headName: "Ramesh Patidar", status: "ACTIVE", registrationDate: null } : null,
  ),
  familyByCardToken: mock.fn(async (token: string) =>
    token === CARD ? { familyId: "NPSI-FAM-000001", familyName: "F", headName: "Ramesh Patidar", status: "ACTIVE", registrationDate: null } : null,
  ),
  isRegistered: mock.fn(async (user: { id: string }) => user.id !== "u-new"),
  memberCount: mock.fn(async () => 4),
  studentApplication: mock.fn(async (..._args: unknown[]) => null),
  application: mock.fn(async (id: string, mobile: string) =>
    id === "APP-1" && mobile === "9876543210" ? applicationRow({ id: "a1", applicationId: id, membersData: [{ n: 1 }] }) : null,
  ),
  activeCounts: mock.fn(async () => ({ families: 3, members: 9, students: 4, sagunProfiles: 2 })),
  // Matching rules run in SQL (covered by the contract tests); here: which value is asked for.
  mobileUsedAnywhere: mock.fn(async (target: string) => target === "9000000002"),
  mobileTaken: mock.fn(async (target: string, exclude?: string) => target === "9000000001" && exclude !== "a1"),
  emailTaken: mock.fn(async (target: string, exclude?: string) => target === "user@x.com" && exclude !== "a1"),
});

const build = () => {
  const repo = fakeRepo();
  const availability = new AvailabilityService(as<LookupsRepository>(repo));
  return { repo, availability, service: new LookupsService(as<LookupsRepository>(repo), availability) };
};

describe("LookupsService", () => {
  test("the card check takes the random token from the QR code; a family id or a malformed token finds nothing", async () => {
    const { service } = build();
    const result = await service.verifyCard(CARD);
    // Public: no member names, contacts or address; the head's name is masked.
    assert.deepEqual(Object.keys(result).sort(), ["family"]);
    assert.deepEqual(Object.keys(result.family).sort(), ["familyId", "familyName", "headName", "memberCount", "registrationDate", "status"]);
    assert.deepEqual([result.family.familyId, result.family.headName, result.family.memberCount], ["NPSI-FAM-000001", "R***** P******", 4]);
    await rejectsWith(service.verifyCard("NPSI-FAM-000001"), 404, "No family found for this card.");
    await rejectsWith(service.verifyCard("x"), 404, "No family found for this card.");
  });
  test("a lookup by family id is for approved members only and returns just the name to confirm", async () => {
    const { service } = build();
    const result = await service.verifyFamily(" NPSI-FAM-000001 ", user({ id: "u-1" }));
    assert.deepEqual(
      [result.family.familyName, result.family.headName, result.family.registrationDate, result.family.memberCount],
      ["F", "R***** P******", null, null],
    );
    await rejectsWith(service.verifyFamily("NPSI-FAM-999999", user({ id: "u-1" })), 404, "No family found for this ID.");
    await rejectsWith(service.verifyFamily("NPSI-FAM-000001", user({ id: "u-new" })), 403, REGISTERED_ONLY);
  });
  test("applicationStatus validates input and maps the record", async () => {
    const { service } = build();
    await rejectsWith(service.applicationStatus({ applicationId: "APP-1" }), 400, "Application ID and mobile number are required.");
    await rejectsWith(service.applicationStatus({ mobile: " " }), 400, "Application ID and mobile number are required.");
    await rejectsWith(service.applicationStatus({ applicationId: "APP-1", mobile: "1" }), 404, "No application found for this ID and mobile number.");
    const found = await service.applicationStatus({ applicationId: " APP-1 ", mobile: " 9876543210 " });
    assert.equal(found.applicationId, "APP-1");
    // Only the decision: never the stored form (mobile, email, address, members, internal id).
    assert.deepEqual(Object.keys(found).sort(), [
      "adminRemarks",
      "applicationId",
      "familyHeadName",
      "familyName",
      "resultingFamilyId",
      "reviewedDate",
      "status",
      "submittedDate",
    ]);
  });
  test("maskName keeps initials only", () => {
    assert.equal(maskName("Ramesh Patidar"), "R***** P******");
    assert.equal(maskName("  A  Verylongsurname "), "A V******");
    assert.equal(maskName("राम पाटीदार"), "र** प******");
    assert.equal(maskName(null), null);
  });
  test("availability checks and stats", async () => {
    const { service } = build();
    assert.deepEqual(await service.mobileAvailability({ mobile: "90000 00002" }), { taken: true });
    assert.deepEqual(await service.mobileAvailability({}), { taken: false });
    assert.deepEqual(await service.emailAvailability({ email: " user@X.com " }), { taken: true });
    assert.deepEqual(await service.emailAvailability({}), { taken: false });
    assert.deepEqual(await service.stats(), { families: 3, members: 9, students: 4, sagunProfiles: 2 });
  });
});

describe("AvailabilityService", () => {
  test("mobile checks compare the last 10 digits and skip empty input", async () => {
    const { availability, repo } = build();
    assert.equal(await availability.isMobileUsedAnywhere("+91 90000-00002"), true);
    assert.equal(repo.mobileUsedAnywhere.mock.calls[0].arguments[0], "9000000002");
    assert.equal(await availability.isMobileUsedAnywhere("abc"), false);
    assert.equal(await availability.isMobileUsedAnywhere(null), false);
    assert.equal(repo.mobileUsedAnywhere.mock.callCount(), 1, "no query for empty input");
  });
  test("application mobile check passes the excluded application", async () => {
    const { availability, repo } = build();
    assert.equal(await availability.isMobileTaken("9000000001"), true);
    assert.equal(await availability.isMobileTaken("9000000001", "a1"), false);
    assert.deepEqual(repo.mobileTaken.mock.calls[1].arguments, ["9000000001", "a1"]);
    assert.equal(await availability.isMobileTaken(""), false);
  });
  test("email check is trimmed and lower-cased", async () => {
    const { availability, repo } = build();
    assert.equal(await availability.isEmailTaken("  USER@x.com "), true);
    assert.equal(repo.emailTaken.mock.calls[0].arguments[0], "user@x.com");
    assert.equal(await availability.isEmailTaken("user@x.com", "a1"), false);
    assert.equal(await availability.isEmailTaken(""), false);
    assert.equal(await availability.isEmailTaken(undefined), false);
  });
});
