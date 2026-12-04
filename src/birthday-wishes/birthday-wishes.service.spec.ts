import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import type { RecaptchaService } from "../common/recaptcha/recaptcha.service.js";
import type { PrismaService } from "../database/prisma.service.js";
import type { BirthdayWish } from "../generated/prisma/client.js";
import type { HomeMembersService } from "../home-members/home-members.service.js";
import type { MembershipRepository } from "../membership/membership.repository.js";
import { admin, as, fakeRecaptcha, rejectsWith, user } from "../testing/fakes.js";
import type { BirthdayWishesRepository } from "./birthday-wishes.repository.js";
import {
  BirthdayWishesService,
  WISH_NAME_REQUIRED,
  WISH_NOT_ANNIVERSARY,
  WISH_NOT_TODAY,
  WISH_REQUEST_REUSED,
  WISH_TOO_MANY,
} from "./birthday-wishes.service.js";

const TODAY = [{ id: "m-bday", name: "Drashti Patidar", place: "Borawan", photoUrl: null }];
const ANNIVERSARIES = [{ id: "m-couple", name: "Ramesh Patidar & Sita Patidar", names: [], place: null, photoUrl: null, partnerPhotoUrl: null }];
const MEMBERS: Record<string, { familyId: string; name: string }> = {
  "m-bday": { familyId: "NPSI-FAM-000001", name: "Drashti Patidar" },
  "m-other": { familyId: "NPSI-FAM-000002", name: "Other Person" },
  "m-couple": { familyId: "NPSI-FAM-000003", name: "Ramesh Patidar" },
};
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

const build = (recaptchaPasses = true) => {
  const rows: BirthdayWish[] = [];
  const audit: unknown[] = [];
  const withRecipient = (row: BirthdayWish) => ({ ...row, recipient: { name: MEMBERS[row.recipientMemberId]?.name ?? "", membershipId: null } });
  const repo = {
    byClientRequestId: mock.fn(async (id: string) => rows.find((r) => r.clientRequestId === id) ?? null),
    findById: mock.fn(async (id: string) => {
      const row = rows.find((r) => r.id === id);
      return row ? withRecipient(row) : null;
    }),
    fromSender: mock.fn(async (memberId: string, date: Date, occasion: string, sender: { userId: string | null; ip: string | null }) =>
      rows.filter(
        (r) =>
          r.recipientMemberId === memberId &&
          r.occasion === occasion &&
          r.birthdayDate.getTime() === date.getTime() &&
          (sender.userId ? r.senderUserId === sender.userId : !r.senderUserId && r.ipAddress === sender.ip),
      ),
    ),
    create: mock.fn(async (data: Partial<BirthdayWish>) => {
      const row = {
        moderationStatus: "VISIBLE",
        moderatedById: null,
        moderatedAt: null,
        moderationNote: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      } as BirthdayWish;
      rows.push(row);
      return row;
    }),
    forFamily: mock.fn(async (familyId: string) =>
      rows
        .filter((r) => r.recipientFamilyId === familyId && r.moderationStatus === "VISIBLE")
        .reverse()
        .map(withRecipient),
    ),
    list: mock.fn(async () => rows.map(withRecipient)),
    update: mock.fn(async (id: string, data: Partial<BirthdayWish>) => {
      const row = rows.find((r) => r.id === id) as BirthdayWish;
      Object.assign(row, data);
      return withRecipient(row);
    }),
    delete: mock.fn(async () => {}),
  };
  const prisma = {
    familyMember: {
      findUnique: mock.fn(async ({ where }: { where: { id: string } }) => MEMBERS[where.id] ?? null),
      findFirst: mock.fn(async () => ({ id: "m-sender", name: "Rahul Patidar" })),
    },
    auditLog: { create: mock.fn(async ({ data }: { data: unknown }) => audit.push(data)) },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
  };
  const home = { birthdaysToday: mock.fn(async () => TODAY), anniversariesToday: mock.fn(async () => ANNIVERSARIES) };
  const membership = { ownFamilyId: mock.fn(async (u: { id: string } | null) => (u?.id === "u-1" ? "NPSI-FAM-000001" : u ? "NPSI-FAM-000009" : null)) };
  const service = new BirthdayWishesService(
    as<PrismaService>(prisma),
    as<BirthdayWishesRepository>(repo),
    as<HomeMembersService>(home),
    as<MembershipRepository>(membership),
    as<RecaptchaService>(fakeRecaptcha(recaptchaPasses).service),
  );
  return { service, rows, audit, repo };
};
const wish = (fields: Record<string, unknown> = {}) => ({
  recipientMemberId: "m-bday",
  message: "Happy Birthday!",
  clientRequestId: uuid(),
  recaptchaToken: "t",
  ...fields,
});

describe("BirthdayWishesService.create", () => {
  test("a public visitor: their typed name, reCAPTCHA, IP kept; sender type PUBLIC", async () => {
    const { service, rows } = build();
    await rejectsWith(service.create(wish({ senderName: " " }), null, "49.36.12.5"), 400, WISH_NAME_REQUIRED);
    await rejectsWith(build(false).service.create(wish({ senderName: "Amit Sharma" }), null, "49.36.12.5"), 400, /reCAPTCHA/);
    const { status, wish: sent } = await service.create(wish({ senderName: "  Amit   Sharma " }), null, "49.36.12.5");
    assert.equal(status, 201);
    assert.deepEqual([sent.senderName, sent.senderType, sent.recipientName], ["Amit Sharma", "PUBLIC", "Drashti Patidar"]);
    assert.equal("ipAddress" in sent, false, "the sender never gets the IP back");
    assert.deepEqual([rows[0].ipAddress, rows[0].senderUserId, rows[0].recipientFamilyId], ["49.36.12.5", null, "NPSI-FAM-000001"]);
  });
  test("a logged-in member: their account name (a typed one is ignored), their member and family, no IP, no reCAPTCHA", async () => {
    const { service, rows } = build(false);
    const { wish: sent } = await service.create(wish({ senderName: "Someone Else" }), user({ fullName: "Rahul  Patidar" }), "49.36.12.5");
    assert.deepEqual([sent.senderName, sent.senderType], ["Rahul Patidar", "MEMBER"]);
    assert.deepEqual([rows[0].senderUserId, rows[0].senderMemberId, rows[0].senderFamilyId, rows[0].ipAddress], ["u-1", "m-sender", "NPSI-FAM-000001", null]);
  });
  test("only a member on today's birthday list can be wished (never by name, never another id)", async () => {
    const { service } = build();
    await rejectsWith(service.create(wish({ recipientMemberId: "m-other" }), user(), null), 400, WISH_NOT_TODAY);
    await rejectsWith(service.create(wish({ recipientMemberId: "Drashti Patidar" }), user(), null), 400, WISH_NOT_TODAY);
  });
  test("a repeated click or the same message again returns the saved wish; the same request id for someone else is refused", async () => {
    const { service, rows } = build();
    const first = wish({ senderName: "Amit" });
    assert.equal((await service.create(first, null, "1.2.3.4")).status, 201);
    const again = await service.create(first, null, "1.2.3.4");
    assert.deepEqual([again.status, rows.length], [200, 1]);
    const sameText = await service.create(wish({ senderName: "Amit", message: " happy birthday! " }), null, "1.2.3.4");
    assert.deepEqual([sameText.status, rows.length], [200, 1]);
    await rejectsWith(service.create({ ...first, recipientMemberId: "m-other" }, null, "1.2.3.4"), 409, WISH_REQUEST_REUSED);
  });
  test("at most 3 wishes per sender per birthday; markup is refused", async () => {
    const { service } = build();
    for (const message of ["One", "Two", "Three"]) await service.create(wish({ message }), user(), null);
    await rejectsWith(service.create(wish({ message: "Four" }), user(), null), 429, WISH_TOO_MANY);
    // Another sender is not limited by them.
    assert.equal((await service.create(wish({ message: "Four" }), user({ id: "u-2" }), null)).status, 201);
    await rejectsWith(service.create(wish({ message: "<script>x</script>" }), user({ id: "u-3" }), null), 400, /cannot contain/);
  });
  test("anniversary wishes go only to a couple on today's anniversary list, under the couple's name, counted apart from birthdays", async () => {
    const { service, rows } = build();
    await rejectsWith(service.create(wish({ recipientMemberId: "m-couple" }), user(), null), 400, WISH_NOT_TODAY);
    await rejectsWith(service.create(wish({ recipientMemberId: "m-bday", occasion: "ANNIVERSARY" }), user(), null), 400, WISH_NOT_ANNIVERSARY);
    const { status, wish: sent } = await service.create(
      wish({ recipientMemberId: "m-couple", occasion: "ANNIVERSARY", message: "Happy Anniversary!" }),
      user(),
      null,
    );
    assert.deepEqual(
      [status, sent.occasion, sent.recipientName, rows[0].recipientFamilyId],
      [201, "ANNIVERSARY", "Ramesh Patidar & Sita Patidar", "NPSI-FAM-000003"],
    );
    // The same request id can't be reused for a birthday wish.
    const first = wish({ recipientMemberId: "m-couple", occasion: "ANNIVERSARY", message: "Again" });
    await service.create(first, user(), null);
    await rejectsWith(service.create({ ...first, occasion: "BIRTHDAY" }, user(), null), 409, WISH_REQUEST_REUSED);
    assert.equal((await service.create(wish({ message: "Happy Birthday!" }), user(), null)).wish.occasion, "BIRTHDAY");
  });
});

describe("BirthdayWishesService: family view and moderation", () => {
  test("a family sees only its own members' visible wishes, names and messages only, newest first, with counts", async () => {
    const { service, rows } = build();
    await service.create(wish({ senderName: "Amit", message: "First" }), null, "1.1.1.1");
    await service.create(wish({ message: "Second" }), user({ id: "u-9", fullName: "Rahul" }), null);
    rows.push({ ...rows[0], id: "w-other", recipientMemberId: "m-other", recipientFamilyId: "NPSI-FAM-000002", clientRequestId: uuid() });
    const mine = await service.forMyFamily(user());
    assert.deepEqual(
      mine.wishes.map((w) => [w.senderName, w.message]),
      [
        ["Rahul", "Second"],
        ["Amit", "First"],
      ],
    );
    assert.deepEqual(mine.members, [{ memberId: "m-bday", name: "Drashti Patidar", membershipId: null, total: 2 }]);
    assert.equal(mine.total, 2);
    for (const hidden of ["ipAddress", "senderUserId", "senderMemberId", "senderFamilyId"]) assert.equal(hidden in mine.wishes[0], false);
    assert.deepEqual(await service.forMyFamily(user({ id: "u-none" })), { total: 0, members: [], wishes: [] });
  });
  test("super admin hides a wish (gone from the family) and shows it again; both are in the audit log", async () => {
    const { service, audit } = build();
    const { wish: sent } = await service.create(wish({ senderName: "Spammer" }), null, "6.6.6.6");
    const hidden = await service.moderate(sent.id, { moderationStatus: "HIDDEN", moderationNote: "abusive" }, admin());
    assert.deepEqual([hidden.moderationStatus, hidden.moderatedById, hidden.moderationNote, hidden.ipAddress], ["HIDDEN", "u-admin", "abusive", "6.6.6.6"]);
    assert.equal((await service.forMyFamily(user())).total, 0);
    await service.moderate(sent.id, { moderationStatus: "VISIBLE" }, admin());
    assert.equal((await service.forMyFamily(user())).total, 1);
    assert.deepEqual(
      audit.map((entry) => (entry as { action: string }).action),
      ["HIDE", "SHOW"],
    );
    await rejectsWith(service.moderate("missing", { moderationStatus: "HIDDEN" }, admin()), 404, /not found/);
    assert.equal((await service.list({})).length, 1);
  });
});
