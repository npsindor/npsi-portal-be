import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessagingService } from "../common/messaging/messaging.service.js";
import type { PrismaService } from "../database/prisma.service.js";
import { as } from "../testing/fakes.js";
import { RegistrationsService } from "./registrations.service.js";

const at = (day: number) => new Date(`2026-01-${String(day).padStart(2, "0")}T00:00:00Z`);
const prisma = {
  user: {
    findMany: async () => [
      {
        id: "u-head",
        fullName: "Ram Patidar",
        email: null,
        phone: "9100000001",
        phoneVerified: true,
        photoUrl: "/uploads/a.png",
        status: "active",
        createdAt: at(1),
      },
      {
        id: "u-full",
        fullName: "Sita Patidar",
        email: "sita@example.com",
        phone: "9100000002",
        phoneVerified: true,
        photoUrl: "/uploads/b.png",
        status: "active",
        createdAt: at(2),
      },
      { id: "u-new", fullName: null, email: "new@example.com", phone: null, phoneVerified: false, photoUrl: null, status: "active", createdAt: at(3) },
      {
        id: "u-stu",
        fullName: "Kavita",
        email: "kavita@example.com",
        phone: "9100000004",
        phoneVerified: true,
        photoUrl: null,
        status: "active",
        createdAt: at(4),
      },
    ],
  },
  family: {
    findMany: async () => [
      {
        familyId: "NPSI-FAM-000001",
        familyName: "Patidar",
        headName: "Ram Patidar",
        village: "Ghegawa",
        nativePlace: null,
        ownerUserId: "u-head",
        email: null,
        members: [
          { relationship: "Head", education: "Graduate", occupation: "Farmer" },
          { relationship: "Wife", education: null, occupation: "Housewife" },
        ],
      },
      {
        familyId: "NPSI-FAM-000002",
        familyName: "Patidar",
        headName: "Sita Patidar",
        village: null,
        nativePlace: "Rampura",
        ownerUserId: null,
        email: "SITA@example.com",
        members: [
          { relationship: "Head", education: "Graduate", occupation: "Business" },
          { relationship: "Son", education: null, occupation: null },
        ],
      },
    ],
  },
  student: { findMany: async () => [{ userId: "u-stu", email: null, course: "B.Sc.", institution: null, studentId: "NPSI-STU-000001" }] },
  application: {
    findMany: async () => [{ userId: "u-new", applicationId: "NPSI-APP-2026-000009", status: "PENDING_VERIFICATION", createdAt: at(5), village: "Bagwa" }],
  },
  studentApplication: { findMany: async () => [] },
  transaction: { findMany: async () => [{ referenceId: "NPSI-APP-2026-000009", paymentStatus: "SUBMITTED" }] },
};

test("super admin list: every member account, lowest first; a family head without an email is below 100%", async () => {
  const service = new RegistrationsService(
    as<PrismaService>(prisma),
    as({}),
    as({}),
    as({}),
    as({}),
    as({}),
    as({}),
    as({}),
    as({}),
    as({}),
    as<MessagingService>({ otpConfigured: () => true }),
  );
  const rows = await service.allCompletions();
  assert.deepEqual(
    rows.map((row) => row.userId),
    ["u-new", "u-stu", "u-head", "u-full"],
    "lowest first",
  );
  const head = rows.find((row) => row.userId === "u-head");
  assert.deepEqual([head?.type, head?.familyId, head?.village, head?.missing, head?.next], ["FAMILY", "NPSI-FAM-000001", "Ghegawa", ["email"], "email"]);
  assert.ok((head?.percent ?? 100) < 100);
  const full = rows.find((row) => row.userId === "u-full");
  assert.deepEqual([full?.percent, full?.missing, full?.familyId, full?.village], [100, [], "NPSI-FAM-000002", "Rampura"], "matched by the family's email");
  const fresh = rows.find((row) => row.userId === "u-new");
  assert.deepEqual([fresh?.type, fresh?.village, fresh?.next], ["FAMILY", "Bagwa", "mobileVerified"]);
  assert.ok(fresh?.missing.includes("paymentVerified"));
  const student = rows.find((row) => row.userId === "u-stu");
  assert.deepEqual([student?.type, student?.studentId, student?.missing], ["STUDENT", "NPSI-STU-000001", ["photo", "details"]]);
});
