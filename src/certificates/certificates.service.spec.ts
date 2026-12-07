import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import type { MailService } from "../common/mail/mail.service.js";
import type { MessagingService } from "../common/messaging/messaging.service.js";
import type { PrismaService } from "../database/prisma.service.js";
import { admin, as, fakeConfig, rejectsWith } from "../testing/fakes.js";
import { CERTIFICATE_NOT_FOUND, CertificatesService, DEFAULT_CERTIFICATE } from "./certificates.service.js";

type Cert = {
  id: string;
  kind: string;
  recordId: string;
  token: string;
  emailedAt: Date | null;
  emailedTo: string | null;
  emailStatus: string | null;
  emailDetail: string | null;
  whatsappAt: Date | null;
};

const FAMILY = {
  familyId: "NPSI-FAM-000001",
  headName: "ram  patidar",
  registrationDate: new Date("2026-01-05T00:00:00Z"),
  createdAt: new Date("2026-01-04T00:00:00Z"),
  email: null as string | null,
  contactNumber: "+91 98765 43210",
  village: "Borawan",
  nativePlace: null,
  ownerUserId: "u-owner",
  members: [
    { name: "Ram  Patidar", relationship: "Head", email: "RAM@Example.com ", mobile: null },
    { name: "Sita Patidar", relationship: "Spouse", email: null, mobile: null },
  ],
};
const STUDENT = {
  studentId: "NPSI-STU-000007",
  studentName: " Kavita  Choudhary",
  registrationDate: null,
  createdAt: new Date("2026-02-01T00:00:00Z"),
  email: "not-an-email",
  mobile: "12345",
};

const build = ({ mailConfigured = true, mailFails = false, whatsappReady = true, publicApiUrl = "https://api.npsindore.org", family = FAMILY } = {}) => {
  const certs: Cert[] = [];
  let settings: Record<string, unknown> | null = null;
  const prisma = {
    certificateSettings: {
      findUnique: mock.fn(async () => settings),
      upsert: mock.fn(async ({ create }: { create: Record<string, unknown> }) => {
        settings = create;
        return create;
      }),
    },
    family: {
      findMany: mock.fn(async () => [family, { ...family, familyId: null }]),
      findFirst: mock.fn(async ({ where }: { where: { familyId: string } }) => (where.familyId === family.familyId ? family : null)),
    },
    student: {
      findMany: mock.fn(async () => [STUDENT]),
      findFirst: mock.fn(async ({ where }: { where: { studentId: string } }) => (where.studentId === STUDENT.studentId ? STUDENT : null)),
    },
    user: { findUnique: mock.fn(async () => ({ email: "owner@example.com", phone: "9123456789" })) },
    registrationCertificate: {
      findMany: mock.fn(async () => certs),
      findUnique: mock.fn(
        async ({ where }: { where: { token?: string; kind_recordId?: { kind: string; recordId: string } } }) =>
          certs.find((c) => (where.token ? c.token === where.token : c.kind === where.kind_recordId?.kind && c.recordId === where.kind_recordId?.recordId)) ??
          null,
      ),
      findUniqueOrThrow: mock.fn(async () => certs[0]),
      create: mock.fn(async ({ data }: { data: Pick<Cert, "id" | "kind" | "recordId" | "token"> }) => {
        const row = { emailedAt: null, emailedTo: null, emailStatus: null, emailDetail: null, whatsappAt: null, ...data };
        certs.push(row);
        return row;
      }),
      update: mock.fn(async ({ where, data }: { where: { id: string }; data: Partial<Cert> }) => {
        const row = certs.find((c) => c.id === where.id) as Cert;
        Object.assign(row, data);
        return row;
      }),
    },
  };
  const send = mock.fn(async (_message: { to: string; attachments: { filename: string; content: Buffer }[] }) => {
    if (mailFails) throw new Error("SMTP down");
    return { skipped: false };
  });
  const sendCertificate = mock.fn(async (_to: string, _name: string, _url: string, _file: string) => true);
  const service = new CertificatesService(
    as<PrismaService>(prisma),
    as<MailService>({ send, isConfigured: () => mailConfigured }),
    as<MessagingService>({ certificateReady: () => whatsappReady, certificateSender: () => "+91 91798 56878", sendCertificate }),
    fakeConfig({ publicApiUrl }),
  );
  return { service, certs, send, sendCertificate, prisma };
};

describe("CertificatesService", () => {
  test("settings: defaults until saved; saving trims the texts and keeps who saved", async () => {
    const { service } = build();
    const before = await service.settings();
    assert.equal(before.autoEmail, true);
    assert.equal(before.certifyLine, DEFAULT_CERTIFICATE.certifyLine);
    assert.equal(before.whatsappSender, "+91 91798 56878");
    assert.equal(before.whatsappConfigured, true);
    const after = await service.saveSettings(
      { autoEmail: false, certifyLine: "  Certified   that ", bodyLine1: "a", bodyLine2: "b", signatoryTitle: "Sanyojak", signatoryName: " " },
      admin(),
    );
    assert.deepEqual([after.autoEmail, after.certifyLine, after.signatoryName], [false, "Certified that", ""]);
    assert.equal((await build({ publicApiUrl: "" }).service.settings()).whatsappConfigured, false);
  });

  test("list: every approved family (in the head's name) and student, newest first, with tidy contacts", async () => {
    const { service } = build();
    const rows = await service.list();
    assert.deepEqual(
      rows.map((r) => [r.kind, r.number, r.name, r.email, r.mobile]),
      [
        ["STUDENT", "NPSI-STU-000007", "Kavita Choudhary", null, null],
        ["FAMILY", "NPSI-FAM-000001", "Ram Patidar", "ram@example.com", "9876543210"],
      ],
    );
    assert.equal(rows[1].village, "Borawan");
    assert.equal(rows[1].emailStatus, null);
  });

  test("holder: unknown numbers are 404; a family without any email falls back to the owner account", async () => {
    const { service } = build({ family: { ...FAMILY, members: [{ name: "Ram Patidar", relationship: "Head", email: null, mobile: null }] } });
    await rejectsWith(service.holder("FAMILY", "NPSI-FAM-999999"), 404, CERTIFICATE_NOT_FOUND);
    await rejectsWith(service.holder("STUDENT", "NPSI-STU-999999"), 404, CERTIFICATE_NOT_FOUND);
    const holder = await service.holder("FAMILY", FAMILY.familyId);
    assert.deepEqual([holder.email, holder.mobile], ["owner@example.com", "9876543210"]);
  });

  test("pdf, preview and the token link render a PDF; a wrong token is 404", async () => {
    const { service, certs } = build();
    const file = await service.pdf("FAMILY", FAMILY.familyId);
    assert.equal(file.filename, "NPSI-Registration-Certificate-NPSI-FAM-000001.pdf");
    assert.equal(file.content.subarray(0, 4).toString(), "%PDF");
    assert.equal((await service.preview({ name: "Test", signatoryName: "A B" } as never)).subarray(0, 4).toString(), "%PDF");
    await service.whatsapp("FAMILY", FAMILY.familyId, true);
    assert.equal((await service.pdfByToken(certs[0].token)).filename, file.filename);
    await rejectsWith(service.pdfByToken("nope"), 404, "Certificate not found.");
    await rejectsWith(service.pdfByToken("a".repeat(48)), 404, "Certificate not found.");
  });

  test("email: sent with the PDF attached and recorded; skipped without an address or SMTP; a failure is recorded", async () => {
    const ok = build();
    const result = await ok.service.email("FAMILY", FAMILY.familyId);
    assert.deepEqual(result, { sent: true, to: "ram@example.com", detail: null });
    assert.equal(ok.send.mock.calls[0].arguments[0].attachments[0].filename, "NPSI-Registration-Certificate-NPSI-FAM-000001.pdf");
    assert.equal(ok.certs[0].emailStatus, "SENT");
    assert.ok(ok.certs[0].emailedAt);

    const noAddress = build();
    assert.deepEqual(await noAddress.service.email("STUDENT", STUDENT.studentId), { sent: false, to: null, detail: "No email address for this member." });
    assert.equal(noAddress.certs[0].emailStatus, "SKIPPED");

    const noSmtp = build({ mailConfigured: false });
    assert.equal((await noSmtp.service.email("FAMILY", FAMILY.familyId)).detail, "Email (SMTP) is not set up on the server.");

    const failing = build({ mailFails: true });
    assert.deepEqual(await failing.service.email("FAMILY", FAMILY.familyId), { sent: false, to: "ram@example.com", detail: "SMTP down" });
    assert.equal(failing.certs[0].emailStatus, "FAILED");
  });

  test("whatsapp: sends the PDF link through the API when set up; manual shares are only recorded", async () => {
    const ok = build();
    assert.deepEqual(await ok.service.whatsapp("FAMILY", FAMILY.familyId), { sent: true, detail: null });
    const [to, name, url, file] = ok.sendCertificate.mock.calls[0].arguments;
    assert.deepEqual([to, name, file], ["9876543210", "Ram Patidar", "NPSI-Registration-Certificate-NPSI-FAM-000001.pdf"]);
    assert.match(url, /^https:\/\/api\.npsindore\.org\/api\/v1\/certificate-files\/[0-9a-f]{48}$/);
    assert.ok(ok.certs[0].whatsappAt);

    assert.equal((await build({ whatsappReady: false }).service.whatsapp("FAMILY", FAMILY.familyId)).detail, "WhatsApp sending is not set up on the server.");
    assert.equal((await ok.service.whatsapp("STUDENT", STUDENT.studentId)).detail, "No mobile number for this member.");
    const manual = build({ whatsappReady: false });
    assert.deepEqual(await manual.service.whatsapp("STUDENT", STUDENT.studentId, true), { sent: true, detail: null });
    assert.ok(manual.certs[0].whatsappAt);
  });

  test("on approval: email and WhatsApp unless automatic sending is off; errors never reach the approval", async () => {
    const on = build();
    await on.service.issueForApproval("FAMILY", FAMILY.familyId);
    assert.equal(on.send.mock.callCount(), 1);
    assert.equal(on.sendCertificate.mock.callCount(), 1);

    const off = build();
    await off.service.saveSettings({ autoEmail: false, certifyLine: "a", bodyLine1: "b", bodyLine2: "c", signatoryTitle: "d", signatoryName: "" }, admin());
    await off.service.issueForApproval("FAMILY", FAMILY.familyId);
    assert.equal(off.send.mock.callCount(), 0);
    assert.equal(off.certs.length, 1, "the certificate (and its link) still exists");

    const broken = build();
    broken.prisma.registrationCertificate.findUnique = mock.fn(async () => {
      throw new Error("db down");
    });
    const logged = mock.method(console, "error", () => {});
    await broken.service.issueForApproval("FAMILY", FAMILY.familyId);
    assert.equal(logged.mock.callCount(), 1);
    logged.mock.restore();
  });

  test("a member adds a missing contact: the certificate goes out if it never reached them; never twice, never when off", async () => {
    const ok = build();
    const findFirst = ok.prisma.family.findFirst;
    ok.prisma.family.findFirst = mock.fn(async (args: { where: { ownerUserId?: string; familyId?: unknown } }) =>
      args.where.ownerUserId === "u-owner" ? { familyId: FAMILY.familyId } : findFirst(args as never),
    ) as never;
    (ok.prisma as unknown as { student: { findFirst: unknown } }).student.findFirst = mock.fn(async () => null);
    await ok.service.deliverToAccount("u-owner");
    assert.equal(ok.send.mock.callCount(), 1, "emailed");
    assert.equal(ok.sendCertificate.mock.callCount(), 1, "and sent on WhatsApp");
    await ok.service.deliverToAccount("u-owner");
    assert.deepEqual([ok.send.mock.callCount(), ok.sendCertificate.mock.callCount()], [1, 1], "already delivered: nothing again");
    await ok.service.deliverToAccount("someone-else");
    assert.equal(ok.send.mock.callCount(), 1, "no approved record: nothing");

    const off = build();
    await off.service.saveSettings({ autoEmail: false, certifyLine: "a", bodyLine1: "b", bodyLine2: "c", signatoryTitle: "d", signatoryName: "" }, admin());
    await off.service.deliverToAccount("u-owner");
    assert.equal(off.send.mock.callCount(), 0);

    const broken = build();
    broken.prisma.certificateSettings.findUnique = mock.fn(async () => {
      throw new Error("db down");
    });
    const logged = mock.method(console, "error", () => {});
    await broken.service.deliverToAccount("u-owner");
    assert.equal(logged.mock.callCount(), 1, "logged, never thrown");
    logged.mock.restore();
  });
});
