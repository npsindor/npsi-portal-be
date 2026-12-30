import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import type { PrismaService } from "../database/prisma.service.js";
import { as } from "../testing/fakes.js";
import { HomeMembersService } from "./home-members.service.js";

const TODAY = "2026-12-03";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fam = (village: string | null, ownerUserId: string | null = null) => ({ village, nativePlace: "Native", ownerUserId });
let n = 0;
const member = (fields: Record<string, unknown>) => ({
  id: `m${++n}`,
  name: "Someone",
  dob: null,
  anniversaryDate: null,
  relationship: "Son",
  photoUrl: null,
  status: "ACTIVE",
  familyId: "F1",
  createdAt: new Date(2026, 0, n),
  family: fam("Borawan"),
  ...fields,
});

const build = (members: ReturnType<typeof member>[], families: unknown[] = []) => {
  const db = {
    familyMember: { findMany: mock.fn(async () => members) },
    family: { findMany: mock.fn(async () => families) },
    user: { findMany: mock.fn(async () => [{ id: "u-owner", photoUrl: "/uploads/owner.jpg" }]) },
    addressOption: {
      findMany: mock.fn(async () => [
        { value: "Bagwa", labelHi: "बगवा" },
        { value: "Pipri", labelHi: "पिपरी" },
      ]),
    },
  };
  return new HomeMembersService(as<PrismaService>(db));
};

describe("HomeMembersService", () => {
  test("Today Anniversary: a couple of one family with the same date is one card, the head first; no dates", async () => {
    const service = build([
      member({ id: "wife", name: "sita  patidar", relationship: "Spouse", anniversaryDate: day("2001-12-03"), photoUrl: "/uploads/sita.jpg" }),
      member({ id: "head", name: "Ram Patidar", relationship: "Head", anniversaryDate: day("2001-12-03"), family: fam("Borawan", "u-owner") }),
      member({ id: "other", name: "Mohan Patidar", relationship: "Head", anniversaryDate: day("1995-12-03"), familyId: "F2", family: fam(null) }),
      member({ id: "not-today", name: "Gopal", anniversaryDate: day("1999-12-04") }),
    ]);
    const cards = await service.anniversariesToday(TODAY);
    assert.deepEqual(
      cards.map((c) => [c.id, c.name, c.names, c.place, c.photoUrl, c.partnerPhotoUrl]),
      [
        ["other", "Mohan Patidar", ["Mohan Patidar"], "Native", null, null],
        ["head", "Ram Patidar & sita patidar", ["Ram Patidar", "sita patidar"], "Borawan", "/uploads/owner.jpg", "/uploads/sita.jpg"],
      ],
    );
    assert.equal("anniversaryDate" in cards[0], false);
  });

  test("Today Birthday: today's members once each (the active copy), photos fall back to the owner's for heads", async () => {
    const service = build([
      member({ id: "copy", name: "Kavita  Patidar", dob: day("2010-12-03"), status: "PENDING" }),
      member({ id: "kept", name: "kavita patidar", dob: day("2010-12-03"), status: "ACTIVE" }),
      member({ id: "head", name: "Ram Patidar", relationship: "Head", dob: day("1980-12-03"), family: fam("Borawan", "u-owner") }),
      member({ id: "no", name: "Not Today", dob: day("1980-12-04") }),
    ]);
    const list = await service.birthdaysToday(TODAY);
    assert.deepEqual(
      list.map((b) => [b.id, b.name, b.photoUrl]),
      [
        ["kept", "kavita patidar", null],
        ["head", "Ram Patidar", "/uploads/owner.jpg"],
      ],
    );
  });

  test("NPS Family Heads: the head's name, village and photo, A to Z; families without a name are left out", async () => {
    const service = build(
      [],
      [
        { id: "f1", headName: "Zed Patidar", village: null, nativePlace: "Rau", ownerUserId: "u-owner", members: [] },
        {
          id: "f2",
          headName: "old name",
          village: "Borawan",
          nativePlace: null,
          ownerUserId: null,
          members: [{ name: "Amit  Patidar", relationship: "Self", photoUrl: "/uploads/a.jpg" }],
        },
        { id: "f3", headName: null, village: null, nativePlace: null, ownerUserId: null, members: [] },
      ],
    );
    assert.deepEqual(await service.familyHeads(), [
      { id: "f2", name: "Amit Patidar", place: "Borawan", photoUrl: "/uploads/a.jpg" },
      { id: "f1", name: "Zed Patidar", place: "Rau", photoUrl: "/uploads/owner.jpg" },
    ]);
  });

  test("Khargone Family Heads: only families living in Khargone (city Khargone) in a listed village; the village is where they live", async () => {
    const service = build(
      [],
      [
        { id: "k1", headName: "Ram Patidar", address: "House 4, Bagwa", village: "Ghegawa", nativePlace: "Ghegawa", ownerUserId: null, members: [] },
        { id: "k2", headName: "Shyam Patidar", address: "Ward 2, pipri", village: null, nativePlace: null, ownerUserId: null, members: [] },
        // Their native village is listed, but where they live isn't: not shown.
        { id: "k3", headName: "Not Listed", address: "Main road, Somewhere else", village: "Bagwa", nativePlace: "Bagwa", ownerUserId: null, members: [] },
      ],
    );
    assert.deepEqual(await service.khargoneFamilyHeads(), [
      { id: "k1", name: "Ram Patidar", place: "Bagwa", photoUrl: null },
      { id: "k2", name: "Shyam Patidar", place: "Pipri", photoUrl: null },
    ]);
    const db = (service as unknown as { db: { family: { findMany: { mock: { calls: { arguments: [{ where: unknown }] }[] } } } } }).db;
    assert.deepEqual(
      db.family.findMany.mock.calls[0].arguments[0].where,
      { status: "ACTIVE", showOnHome: true, city: "Khargone" },
      "an Indore address is never asked for",
    );
  });
});
