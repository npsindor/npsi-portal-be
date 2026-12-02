import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import type { MailService } from "../common/mail/mail.service.js";
import type { MessagingService } from "../common/messaging/messaging.service.js";
import { hashOtp } from "../common/utils/crypto.js";
import type { AppConfigService } from "../config/app-config.service.js";
import { as, rejectsWith } from "../testing/fakes.js";
import {
  EMAIL_CODE_UNAVAILABLE,
  EMAIL_HOURLY,
  EMAIL_VERIFICATION_EXPIRED,
  EmailCodeService,
  MobileOtpService,
  OTP_CHECK_UNAVAILABLE,
  OTP_INVALID,
  OTP_WAIT,
} from "./mobile-otp.service.js";
import type { OtpChallengesRepository } from "./otp-challenges.repository.js";

type Challenge = { id: string; codeHash: string; providerRequestId: string | null; attempts: number; verifiedAt: Date | null; expiresAt: Date };
const build = ({
  provider = "WHATSAPP" as string | null,
  mailWorks = true,
  widgetRequestId = null as string | null,
  widgetCheck = true as boolean | null,
  pending = null as Challenge | null,
} = {}) => {
  const challenges = {
    latest: mock.fn(async () => pending),
    countSince: mock.fn(async () => 0),
    create: mock.fn(async (_data: { codeHash: string; providerRequestId?: string | null; channel: string }) => ({})),
    addAttempt: mock.fn(async () => undefined),
    markVerified: mock.fn(async () => undefined),
  };
  const messaging = {
    sendOtp: mock.fn(async () => provider),
    sendWidgetOtp: mock.fn(async (_mobile: string) => widgetRequestId),
    verifyWidgetOtp: mock.fn(async (_requestId: string, _code: string) => widgetCheck),
  };
  const mail = {
    isConfigured: () => true,
    send: mock.fn(async (_message: { to: string }) => {
      if (!mailWorks) throw new Error("SMTP down");
      return {};
    }),
  };
  const service = new MobileOtpService(
    as<OtpChallengesRepository>(challenges),
    as<MessagingService>(messaging),
    as<MailService>(mail),
    as<AppConfigService>({ appEnv: "production" }),
  );
  return { service, mail, challenges, messaging };
};

describe("MobileOtpService delivery", () => {
  test("password reset: a code sent to the mobile is never also emailed (the email may be someone else's)", async () => {
    const { service, mail } = build();
    const result = await service.send("9876543210", "RESET", "member@example.com");
    assert.equal(result.channel, "WHATSAPP");
    assert.equal(mail.send.mock.callCount(), 0);
  });
  test("registration: no email copy when WhatsApp accepted (the mobile itself must be proven)", async () => {
    const { service, mail } = build();
    await service.send("9876543210", "REGISTER", "someone@example.com");
    assert.equal(mail.send.mock.callCount(), 0);
  });
  test("no WhatsApp / SMS: the code goes by email", async () => {
    const { service, mail } = build({ provider: null });
    const result = await service.send("9876543210", "RESET", "member@example.com");
    assert.equal(result.channel, "EMAIL");
    assert.equal(mail.send.mock.callCount(), 1);
  });
  test("a reset code sent by WhatsApp is recorded even when email is down", async () => {
    const { service, challenges } = build({ mailWorks: false });
    const result = await service.send("9876543210", "RESET", "member@example.com");
    assert.equal(result.channel, "WHATSAPP");
    assert.equal(challenges.create.mock.callCount(), 1);
  });
});

describe("MobileOtpService with MSG91's OTP widget (SMS without our own DLT)", () => {
  const widgetChallenge = (): Challenge => ({
    id: "c1",
    codeHash: "never-matches",
    providerRequestId: "req-1",
    attempts: 0,
    verifiedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
  });

  test("no WhatsApp / DLT flow: the widget sends the SMS, its request id is kept and nothing is emailed", async () => {
    const { service, mail, challenges, messaging } = build({ provider: null, widgetRequestId: "req-1" });
    const result = await service.send("9876543210", "RESET", "member@example.com");
    assert.equal(result.channel, "SMS");
    assert.equal(messaging.sendWidgetOtp.mock.calls[0].arguments[0], "9876543210");
    const saved = challenges.create.mock.calls[0].arguments[0];
    assert.equal(saved.providerRequestId, "req-1");
    assert.equal(saved.channel, "SMS");
    assert.equal(mail.send.mock.callCount(), 0);
  });
  test("WhatsApp / DLT flow delivered: the widget is not used", async () => {
    const { service, messaging, challenges } = build({ provider: "SMS", widgetRequestId: "req-1" });
    await service.send("9876543210", "REGISTER");
    assert.equal(messaging.sendWidgetOtp.mock.callCount(), 0);
    assert.equal(challenges.create.mock.calls[0].arguments[0].providerRequestId, null);
  });
  test("the widget fails too: the code goes by email", async () => {
    const { service, mail } = build({ provider: null, widgetRequestId: null });
    const result = await service.send("9876543210", "RESET", "member@example.com");
    assert.equal(result.channel, "EMAIL");
    assert.equal(mail.send.mock.callCount(), 1);
  });
  test("a widget code is checked by MSG91 and a right one gives a verification token", async () => {
    const { service, messaging, challenges } = build({ pending: widgetChallenge(), widgetCheck: true });
    const token = await service.verify("9876543210", "RESET", "123456");
    assert.ok(token);
    assert.deepEqual(messaging.verifyWidgetOtp.mock.calls[0].arguments, ["req-1", "123456"]);
    assert.equal(challenges.markVerified.mock.callCount(), 1);
  });
  test("a wrong widget code counts as a failed attempt", async () => {
    const { service, challenges } = build({ pending: widgetChallenge(), widgetCheck: false });
    await rejectsWith(service.verify("9876543210", "RESET", "123456"), 400, OTP_INVALID);
    assert.equal(challenges.addAttempt.mock.callCount(), 1);
    assert.equal(challenges.markVerified.mock.callCount(), 0);
  });
  test("MSG91 unreachable while checking: 503 and no attempt counted against the user", async () => {
    const { service, challenges } = build({ pending: widgetChallenge(), widgetCheck: null });
    await rejectsWith(service.verify("9876543210", "RESET", "123456"), 503, OTP_CHECK_UNAVAILABLE);
    assert.equal(challenges.addAttempt.mock.callCount(), 0);
  });
});

describe("MobileOtpService.sendToMobileOnly / checkPending (administrator sign-in)", () => {
  const recent = (channel: string, ageMs: number): Challenge & { channel: string; createdAt: Date } => ({
    id: "c0",
    codeHash: "x",
    providerRequestId: "req-0",
    attempts: 0,
    verifiedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    channel,
    createdAt: new Date(Date.now() - ageMs),
  });

  test("sends by the widget and records the challenge; never emails", async () => {
    const { service, mail, challenges } = build({ provider: null, widgetRequestId: "req-9" });
    assert.equal(await service.sendToMobileOnly("8989529107", "ADMIN_LOGIN"), true);
    const saved = challenges.create.mock.calls[0].arguments[0];
    assert.equal(saved.providerRequestId, "req-9");
    assert.equal(mail.send.mock.callCount(), 0);
  });
  test("nothing could send it: false (the caller emails its own code), nothing recorded", async () => {
    const { service, challenges, mail } = build({ provider: null, widgetRequestId: null });
    assert.equal(await service.sendToMobileOnly("8989529107", "ADMIN_LOGIN"), false);
    assert.equal(challenges.create.mock.callCount(), 0);
    assert.equal(mail.send.mock.callCount(), 0);
  });
  test("a code sent by SMS under 30 s ago: true without sending another", async () => {
    const { service, messaging } = build({ provider: null, widgetRequestId: "req-9", pending: recent("SMS", 5_000) });
    assert.equal(await service.sendToMobileOnly("8989529107", "ADMIN_LOGIN"), true);
    assert.equal(messaging.sendWidgetOtp.mock.callCount(), 0);
  });
  test("checkPending: null when no code is waiting", async () => {
    const { service, messaging } = build();
    assert.equal(await service.checkPending("8989529107", "ADMIN_LOGIN", "123456"), null);
    assert.equal(messaging.verifyWidgetOtp.mock.callCount(), 0);
  });
});

describe("EmailCodeService (Login or Sign up by email)", () => {
  const emailBuild = ({ last = null as { createdAt: Date } | null, recent = 0, mailWorks = true, pending = null as Challenge | null } = {}) => {
    const challenges = {
      latestForEmail: mock.fn(async () => (pending ?? last) as unknown),
      countSinceForEmail: mock.fn(async () => recent),
      create: mock.fn(async (_data: { email?: string | null; codeHash: string; channel: string }) => ({})),
      addAttempt: mock.fn(async () => undefined),
      markVerified: mock.fn(async () => undefined),
      consumeForEmail: mock.fn(async (tokenHash: string) => tokenHash.length === 64),
    };
    const mail = {
      isConfigured: () => true,
      send: mock.fn(async (_message: { to: string; text: string }) => {
        if (!mailWorks) throw new Error("SMTP down");
        return {};
      }),
    };
    const service = new EmailCodeService(as<OtpChallengesRepository>(challenges), as<MailService>(mail), as<AppConfigService>({ appEnv: "production" }));
    return { service, mail, challenges };
  };
  test("any email gets a code by mail, stored against the email (no account needed)", async () => {
    const { service, mail, challenges } = emailBuild();
    assert.deepEqual(await service.send("new@example.com", "LOGIN"), { channel: "EMAIL", expiresInSeconds: 600 });
    assert.equal(mail.send.mock.calls[0].arguments[0].to, "new@example.com");
    const code = mail.send.mock.calls[0].arguments[0].text.match(/\d{6}/)?.[0] ?? "";
    assert.equal(challenges.create.mock.calls[0].arguments[0].email, "new@example.com");
    assert.equal(challenges.create.mock.calls[0].arguments[0].codeHash, hashOtp(code));
  });
  test("the same limits as mobile codes: 30 seconds between codes, 5 an hour; a mail failure is a clear 503", async () => {
    await rejectsWith(emailBuild({ last: { createdAt: new Date() } }).service.send("a@example.com", "LOGIN"), 429, OTP_WAIT);
    await rejectsWith(emailBuild({ recent: 5 }).service.send("a@example.com", "LOGIN"), 429, EMAIL_HOURLY);
    await rejectsWith(emailBuild({ mailWorks: false }).service.send("a@example.com", "LOGIN"), 503, EMAIL_CODE_UNAVAILABLE);
  });
  test("a right code gives a single-use token; a wrong one counts an attempt", async () => {
    const pending = { id: "c1", codeHash: hashOtp("424242"), providerRequestId: null, attempts: 0, verifiedAt: null, expiresAt: new Date(Date.now() + 60_000) };
    const { service, challenges } = emailBuild({ pending });
    await rejectsWith(service.verify("a@example.com", "LOGIN", "111111"), 400, OTP_INVALID);
    assert.equal(challenges.addAttempt.mock.callCount(), 1);
    const token = await service.verify("a@example.com", "LOGIN", "424242");
    assert.equal(challenges.markVerified.mock.callCount(), 1);
    await service.consume("a@example.com", "LOGIN", token);
    await rejectsWith(service.consume("a@example.com", "LOGIN", undefined), 400, EMAIL_VERIFICATION_EXPIRED);
  });
});
