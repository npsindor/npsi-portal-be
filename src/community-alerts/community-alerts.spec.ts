import assert from "node:assert/strict";
import { test } from "node:test";
import { courierDates, donatedOnValid, nextCertificateNo } from "../blood-donations/blood-donations.rules.js";
import { neededByValid } from "../blood-help/blood-help.rules.js";
import { travelDateValid } from "../travel-requests/travel-requests.rules.js";
import { alertEmail, uniqueRecipients } from "./community-alerts.rules.js";
import { CommunityAlertsService } from "./community-alerts.service.js";

test("alert recipients: one email and one mobile per person, cleaned, the requester left out", () => {
  const list = uniqueRecipients(
    [
      { name: "Head A", email: " A@Example.com ", mobile: "+91 98765 43210" },
      { name: "Donor A", email: "a@example.com", mobile: "9876543210" }, // the same person as a donor
      { name: "Head B", email: "not-an-email", mobile: "12345" }, // nothing usable
      { name: "Head C", email: null, mobile: "9123456780" },
      { name: "Asker", email: "me@example.com", mobile: "9000000001" },
      { name: "Head D", email: "d@example.com", mobile: "9876543210" }, // shares A's phone: email only
    ],
    { emails: ["ME@example.com"], mobiles: ["9000000001"] },
  );
  assert.deepEqual(list, [
    { name: "Head A", email: "a@example.com", mobile: "9876543210" },
    { name: "Head C", email: null, mobile: "9123456780" },
    { name: "Head D", email: "d@example.com", mobile: null },
  ]);
});

test("alert email: values are escaped and empty rows are left out", () => {
  const { html, text } = alertEmail({
    title: "Blood <needed>",
    intro: "x & y",
    rows: [
      ["Hospital", "<script>"],
      ["Notes", ""],
    ],
    action: "Call",
    link: "https://npsindore.org/a?b=1&c=2",
    linkLabel: "Open",
  });
  assert.ok(html.includes("Blood &lt;needed&gt;") && html.includes("&lt;script&gt;") && html.includes("x &amp; y"));
  assert.ok(!html.includes("<script>") && !html.includes("Notes"));
  assert.ok(text.includes("Hospital: <script>") && !text.includes("Notes"));
});

test("dates: needed by / travel today up to 60 days ahead; a donation today up to 180 days back", () => {
  const today = "2026-12-30";
  assert.equal(neededByValid("2026-12-30", today), true);
  assert.equal(neededByValid("2027-02-28", today), true);
  assert.equal(neededByValid("2027-03-01", today), false);
  assert.equal(neededByValid("2026-12-29", today), false);
  assert.equal(neededByValid("2027-02-30", today), false);
  assert.equal(travelDateValid("2027-01-05", today), true);
  assert.equal(travelDateValid("2026-12-29", today), false);
  assert.equal(donatedOnValid("2026-12-30", today), true);
  assert.equal(donatedOnValid("2026-07-03", today), true);
  assert.equal(donatedOnValid("2026-07-02", today), false);
  assert.equal(donatedOnValid("2026-12-31", today), false);
});

test("certificate numbers: BDC-<year>-<serial>, after the year's highest", () => {
  assert.equal(nextCertificateNo(2026, []), "BDC-2026-0001");
  assert.equal(nextCertificateNo(2026, ["BDC-2026-0002", "BDC-2026-0010", "BDC-2025-0099", null]), "BDC-2026-0011");
  assert.equal(nextCertificateNo(2027, ["BDC-2026-0010"]), "BDC-2027-0001");
});

test("courier dates: set the first time a step is reached, cleared when moved back", () => {
  const now = new Date("2026-12-30T10:00:00Z");
  const earlier = new Date("2026-12-20T10:00:00Z");
  assert.deepEqual(courierDates("PRINTED", { dispatchedAt: earlier, deliveredAt: null }, now), { dispatchedAt: null, deliveredAt: null });
  assert.deepEqual(courierDates("DISPATCHED", { dispatchedAt: null, deliveredAt: null }, now), { dispatchedAt: now, deliveredAt: null });
  assert.deepEqual(courierDates("DELIVERED", { dispatchedAt: earlier, deliveredAt: null }, now), { dispatchedAt: earlier, deliveredAt: now });
});

// A small in-memory database for the alert service.
function fakeAlerts(enabled: boolean) {
  const alerts: Record<string, unknown>[] = [];
  const sent = { emails: [] as string[], mobiles: [] as string[] };
  const db = {
    family: {
      findMany: async () => [
        { headName: "Ramesh", email: "ramesh@example.com", contactDigits: "9876543210", contactNumber: null, members: [] },
        {
          headName: "Old",
          email: null,
          contactDigits: null,
          contactNumber: null,
          members: [{ relationship: "Head", name: "Suresh", email: "s@example.com", mobileDigits: "9123456780" }],
        },
      ],
    },
    bloodDonor: { findMany: async () => [{ userId: "u1", name: "Donor", mobile: "9876543210" }] },
    user: { findMany: async () => [{ id: "u1", email: "donor@example.com", phone: null, fullName: "Donor" }] },
    communityAlert: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        alerts.push({ ...data });
        return data;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(alerts[0], data),
      count: async () => alerts.length,
    },
  };
  const config = { communityAlertsEnabled: enabled };
  const mail = {
    isConfigured: () => true,
    send: async ({ to }: { to: string }) => {
      sent.emails.push(to);
    },
  };
  const messaging = {
    alertChannel: () => "WHATSAPP" as const,
    sendAlert: async (mobile: string) => {
      sent.mobiles.push(mobile);
      return true;
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: test doubles for the injected services
  const service = new CommunityAlertsService(db as any, config as any, mail as any, messaging as any);
  return { service, alerts, sent };
}

const message = { subject: "s", html: "<p>h</p>", text: "t", whatsapp: "w", smsVars: {} };

test("alerts: off (local / test) only counts the people; nothing is sent", async () => {
  const { service, alerts, sent } = fakeAlerts(false);
  const result = await service.send({
    kind: "BLOOD_REQUEST",
    sourceId: "r1",
    sourceRef: "BR-1",
    createdById: "u9",
    audience: { familyHeads: true, donors: true },
    message,
  });
  assert.deepEqual(result.mode, "DRY_RUN");
  assert.equal(result.recipients, 3, "Ramesh, Suresh (head member) and the donor's email (phone same as Ramesh)");
  assert.equal(alerts[0].status, "DONE");
  assert.deepEqual(sent, { emails: [], mobiles: [] });
});

test("alerts: on, every family head (and donor for blood) gets one email and one mobile message", async () => {
  const { service, alerts, sent } = fakeAlerts(true);
  const result = await service.send({
    kind: "TRAVEL_REQUEST",
    sourceId: "t1",
    sourceRef: "TR-1",
    createdById: "u9",
    audience: { familyHeads: true, donors: false },
    message,
  });
  assert.equal(result.mode, "SENT");
  assert.equal(result.recipients, 2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(sent.emails.sort(), ["ramesh@example.com", "s@example.com"]);
  assert.deepEqual(sent.mobiles.sort(), ["9123456780", "9876543210"]);
  assert.equal(alerts[0].status, "DONE");
  assert.equal(alerts[0].emailsSent, 2);
  assert.equal(alerts[0].mobilesSent, 2);
});
