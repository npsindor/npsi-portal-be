import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { as, fakeConfig, fakeMail } from "../../testing/fakes.js";
import { ApplicantNotifier } from "./applicant-notifier.service.js";
import type { MessagingService } from "./messaging.service.js";

test("each message goes by email (with the login link) and WhatsApp; a failed email is logged and the rest still go", async () => {
  const mail = fakeMail();
  mail.send.mock.mockImplementationOnce(async () => {
    throw new Error("SMTP down");
  });
  const sendNotice = mock.fn(async (_to: string | null, _text: string) => true);
  const notifier = new ApplicantNotifier(mail.service, as<MessagingService>({ sendNotice }), fakeConfig());
  const logged = mock.method(console, "error", () => {});
  const base = { key: "bloodDonorAlert" as const, vars: { bloodGroup: "O+" }, lang: "en" as const, name: "Ram" };
  await notifier.deliver([
    { ...base, email: "ram@example.com", mobile: "+91 98765 43210" },
    { ...base, email: "sita@example.com", mobile: null },
    { ...base, email: null, mobile: "9123456789" },
  ]);
  logged.mock.restore();
  assert.equal(logged.mock.callCount(), 1);
  assert.equal(mail.send.mock.callCount(), 2);
  assert.match(JSON.stringify(mail.send.mock.calls[1].arguments[0]), /https:\/\/npsindore\.org\/login/);
  assert.equal(sendNotice.mock.callCount(), 3);
  assert.match(String(sendNotice.mock.calls[0].arguments[1]), /O\+/);
});
