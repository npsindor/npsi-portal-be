// Contract tests: the source of truth for the API's behavior. Black-box over
// HTTP against the built app (`npm run test:contract`). Tests run in order and
// share one seeded database, so later tests may depend on records created earlier.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { backfillContactDigits, call, FAMILY1, FAMILY2, IDS, OTP_CODE, PASSWORDS, query, setup, TOKENS, teardown } from "./harness.mjs";
import { API, ENTITIES } from "./paths.mjs";

const api = (key, args = [], opts = {}) => {
  const [method, url] = API[key](...args);
  return call(method, url, opts);
};
const YEAR = new Date().getFullYear();
const PUBLIC_USER_KEYS = ["email", "fullName", "hasPassword", "id", "phone", "phoneVerified", "photoUrl", "role"];
const keys = (obj) => Object.keys(obj).sort();
const assertError = (res, status, message) => {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  if (message instanceof RegExp) assert.match(res.body.error, message);
  else assert.deepEqual(res.body, { error: message });
};
const assertRecord = (record) => {
  assert.ok(record.id, "record has id");
  assert.ok("createdAt" in record && "updatedAt" in record, "camelCase timestamps");
  assert.ok(!Object.keys(record).some((key) => key.includes("_")), "no snake_case fields");
};

before(setup, { timeout: 120000 });
after(teardown);

// The session token from the httpOnly cookie a login sets (it is never in the response body).
const sessionToken = (res) => /npsi_session=([0-9a-f]{64})/.exec([res.headers["set-cookie"]].flat().join(";"))?.[1];

describe("health", () => {
  test("reports ok, database and environment", async () => {
    const res = await api("health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
  });
});

describe("cross-cutting", () => {
  test("allowed CORS origin is reflected with credentials", async () => {
    // FRONTEND_URL is http://localhost:5173 here; localhost is also allowed outside the test and production servers.
    for (const origin of ["http://localhost:5173", "http://localhost:3000"]) {
      const res = await api("health").set("Origin", origin);
      assert.equal(res.headers["access-control-allow-origin"], origin);
      assert.equal(res.headers["access-control-allow-credentials"], "true");
    }
  });
  test("any other origin, including sibling npsindore.org subdomains, is refused with the error format", async () => {
    for (const origin of [
      "https://evil.example.com",
      "https://someone-else.hostingersite.com",
      "https://anything.npsindore.org",
      "https://evilnpsindore.org",
    ]) {
      const res = await api("health").set("Origin", origin);
      assertError(res, 403, "Not allowed by CORS");
      assert.equal(res.headers["access-control-allow-origin"], undefined);
    }
  });
  test("API responses are not cacheable", async () => {
    assert.equal((await api("health")).headers["cache-control"], "no-store");
  });
  test("JSON bodies over 2 MB are rejected", async () => {
    const res = await api("login").send({ email: "x".repeat(2.2 * 1024 * 1024), password: "x" });
    assert.equal(res.status, 413);
    assert.equal(typeof res.body.error, "string");
  });
  test("auth limiter sends standard RateLimit headers", async () => {
    const res = await api("login").send({ email: "nobody@test.local", password: "x" });
    assert.ok(res.headers["ratelimit-limit"] || res.headers.ratelimit, "RateLimit headers present");
  });
});

describe("stats (before any writes)", () => {
  test("counts approved families, members, students and Shagun Bandhan profiles", async () => {
    const res = await api("stats");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { families: 2, members: 2, students: 1, sagunProfiles: 0 });
  });
});

describe("auth: register", () => {
  test("400 when password is missing or short", async () => {
    assertError(
      await api("register").send({ email: "new@test.local", phone: "9811111111" }),
      400,
      "Email and password are required; password must be at least 8 characters.",
    );
    assertError(
      await api("register").send({ email: "new@test.local", password: "12345", phone: "9811111111" }),
      400,
      "Email and password are required; password must be at least 8 characters.",
    );
  });
  test("400 when phone is invalid", async () => {
    assertError(
      await api("register").send({ email: "new@test.local", password: "secret12", phone: "12345" }),
      400,
      "A valid 10-digit mobile number is required.",
    );
  });
  test("409 when phone is already registered", async () => {
    assertError(
      await api("register").send({ email: "new@test.local", password: "secret12", phone: "9100000002" }),
      409,
      "This mobile number is already registered.",
    );
  });
  test("409 when email is already registered", async () => {
    assertError(
      await api("register").send({ email: "member@test.local", password: "secret12", phone: "9811111110" }),
      409,
      "An account with this email already exists.",
    );
  });
  test("201 creates an unverified account and returns the public user", async () => {
    const res = await api("register").send({
      email: "  New.User@Test.Local ",
      password: "secret12",
      fullName: " New User ",
      phone: "9811111111",
      recaptchaToken: "ignored",
    });
    assert.equal(res.status, 201);
    assert.deepEqual(keys(res.body), ["requiresOtp", "user"]);
    assert.equal(res.body.requiresOtp, true);
    assert.deepEqual(keys(res.body.user), PUBLIC_USER_KEYS);
    assert.deepEqual(
      { ...res.body.user, id: undefined },
      {
        id: undefined,
        email: "new.user@test.local",
        fullName: "New User",
        phone: "9811111111",
        phoneVerified: false,
        role: "user",
        photoUrl: null,
        hasPassword: true,
      },
    );
    const [row] = await query("SELECT is_verified, otp_hash FROM users WHERE id = ?", [res.body.user.id]);
    assert.equal(row.is_verified, 0);
  });
});

describe("auth: OTP", () => {
  test("400 when the code is not 6 digits", async () => {
    assertError(await api("verifyOtp").send({ email: "otp@test.local", otpCode: "12" }), 400, "A valid 6-digit verification code is required.");
  });
  test("an unknown account gets the same 400 as a wrong code (no account probing)", async () => {
    assertError(await api("verifyOtp").send({ email: "ghost@test.local", otpCode: "123456" }), 400, "Invalid or expired verification code.");
  });
  test("400 for a wrong code", async () => {
    assertError(await api("verifyOtp").send({ email: "otp@test.local", otpCode: "000000" }), 400, "Invalid or expired verification code.");
  });
  test("200 verifies the account and returns a session", async () => {
    const res = await api("verifyOtp").send({ email: "OTP@test.local", otpCode: OTP_CODE });
    assert.equal(res.status, 200);
    assert.deepEqual(keys(res.body), ["account", "user"], "the token travels only in the httpOnly cookie");
    assert.match(sessionToken(res), /^[0-9a-f]{64}$/);
    assert.equal(res.body.user.email, "otp@test.local");
    const me = await api("me", [], { token: sessionToken(res) });
    assert.equal(me.status, 200);
  });
  test("resend: 400 without email", async () => {
    assertError(await api("resendOtp").send({}), 400, "Email is required.");
  });
  test("resend: same 200 response for unknown and unverified accounts", async () => {
    for (const email of ["ghost@test.local", "unverified@test.local"]) {
      const res = await api("resendOtp").send({ email });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { ok: true });
    }
  });
});

describe("auth: login", () => {
  test("401 for a wrong password", async () => {
    assertError(await api("login").send({ email: "login@test.local", password: "wrong" }), 401, "Invalid email/phone or password.");
  });
  test("401 for an unknown user", async () => {
    assertError(await api("login").send({ email: "ghost@test.local", password: "whatever" }), 401, "Invalid email/phone or password.");
  });
  test("403 for an unverified account", async () => {
    assertError(
      await api("login").send({ email: "unverified@test.local", password: PASSWORDS.unverified }),
      403,
      "Please verify your account before logging in.",
    );
  });
  test("200 by email, phone or username", async () => {
    for (const body of [{ email: "LOGIN@test.local" }, { phone: "+91 91000 00006" }, { username: "login@test.local" }]) {
      const res = await api("login").send({ ...body, password: PASSWORDS.login });
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.deepEqual(keys(res.body), ["account", "user"], "no token in the body");
      assert.deepEqual(keys(res.body.user), PUBLIC_USER_KEYS);
      assert.equal(res.body.user.id, IDS.loginUser);
    }
  });
});

describe("auth: session cookie", () => {
  test("login sets an httpOnly SameSite=Strict cookie that authenticates on its own; logout clears it", async () => {
    const login = await api("login").send({ email: "login@test.local", password: PASSWORDS.login });
    assert.equal(login.status, 200);
    const setCookie = [login.headers["set-cookie"]].flat().find((c) => c?.startsWith("npsi_session="));
    assert.ok(setCookie, "session cookie set");
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Max-Age=1209600/, "member sessions last 14 days");
    const cookie = setCookie.split(";")[0];
    const me = await api("me").set("Cookie", cookie);
    assert.deepEqual([me.status, me.body.email], [200, "login@test.local"]);
    const logout = await api("logout").set("Cookie", cookie);
    assert.equal(logout.status, 204);
    assert.match([logout.headers["set-cookie"]].flat().join(";"), /npsi_session=;/);
    assertError(await api("me").set("Cookie", cookie), 401, "Authentication required.");
  });
  test("the session is the cookie only: a valid token in an Authorization header does not log anyone in", async () => {
    assertError(await api("me").set("Authorization", `Bearer ${TOKENS.member}`), 401, "Authentication required.");
    assertError(await api("me").set("Cookie", "npsi_session=not-a-session"), 401, "Authentication required.");
  });
});

describe("auth: me and logout", () => {
  test("401 without a token", async () => {
    assertError(await api("me"), 401, "Authentication required.");
  });
  test("GET /auth/sessions/current: 200 with user null when not logged in or expired, the user when logged in", async () => {
    const anonymous = await api("currentSession");
    assert.deepEqual([anonymous.status, anonymous.body], [200, { user: null }]);
    const expired = await api("currentSession", [], { token: TOKENS.expired });
    assert.deepEqual([expired.status, expired.body], [200, { user: null }]);
    const member = await api("currentSession", [], { token: TOKENS.member });
    assert.deepEqual([member.status, member.body.user.email], [200, "member@test.local"]);
    assert.equal(member.body.user.passwordHash, undefined);
  });
  test("401 with an expired session", async () => {
    assertError(await api("me", [], { token: TOKENS.expired }), 401, "Authentication required.");
  });
  test("200 returns only public user fields", async () => {
    const res = await api("me", [], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      id: IDS.memberUser,
      email: "member@test.local",
      fullName: "member",
      hasPassword: true,
      phone: "9100000002",
      phoneVerified: true,
      role: "user",
      photoUrl: null,
      account: { type: "FAMILY", status: "ACTIVE" },
      adminAccess: null,
    });
  });
  test("logout returns 204 and ends the session", async () => {
    const login = await api("login").send({ email: "login@test.local", password: PASSWORDS.login });
    const res = await api("logout", [], { token: sessionToken(login) });
    assert.equal(res.status, 204);
    assert.equal(res.text, "");
    assertError(await api("me", [], { token: sessionToken(login) }), 401, "Authentication required.");
  });
  // Without a token there is no session to end: still a 204, nothing changes.
  test("logout without a token is a no-op 204", async () => {
    const res = await api("logout");
    assert.equal(res.status, 204);
    assert.equal(res.text, "");
  });
});

describe("auth: password reset", () => {
  test("request: 400 without email", async () => {
    assertError(await api("resetRequest").send({}), 400, "Email is required.");
  });
  test("request: 200 for unknown and known emails, token stored only for known", async () => {
    for (const email of ["ghost@test.local", "login@test.local"]) {
      const res = await api("resetRequest").send({ email });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { ok: true });
    }
    const [row] = await query("SELECT reset_token_hash FROM users WHERE id = ?", [IDS.loginUser]);
    assert.match(row.reset_token_hash, /^[0-9a-f]{64}$/);
  });
  test("confirm: 400 for missing or short input", async () => {
    assertError(
      await api("resetPassword").send({ resetToken: "abc", newPassword: "123" }),
      400,
      "A valid reset token and password of at least 8 characters are required.",
    );
  });
  test("confirm: 400 for an invalid token", async () => {
    assertError(await api("resetPassword").send({ resetToken: "not-a-real-token", newPassword: "NewPass1" }), 400, "This reset link is invalid or expired.");
  });
  test("confirm: 200 sets the new password", async () => {
    const { createHash } = await import("node:crypto");
    await query("UPDATE users SET reset_token_hash = ?, reset_token_expires_at = DATE_ADD(NOW(), INTERVAL 30 MINUTE) WHERE id = ?", [
      createHash("sha256").update("known-reset-token").digest("hex"),
      IDS.loginUser,
    ]);
    const res = await api("resetPassword").send({ resetToken: "known-reset-token", newPassword: "Login@456" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.equal((await api("login").send({ email: "login@test.local", password: "Login@456" })).status, 200);
  });
});

describe("auth: change password", () => {
  test("401 without a token", async () => {
    assertError(await api("changePassword").send({ currentPassword: "x", newPassword: "NewPass1" }), 401, "Authentication required.");
  });
  test("400 when the new password is short", async () => {
    assertError(
      await api("changePassword", [], { token: TOKENS.other }).send({ currentPassword: PASSWORDS.member, newPassword: "123" }),
      400,
      "New password must be at least 8 characters.",
    );
  });
  test("401 when the current password is wrong", async () => {
    assertError(
      await api("changePassword", [], { token: TOKENS.other }).send({ currentPassword: "wrong", newPassword: "NewPass1" }),
      401,
      "Current password is incorrect.",
    );
  });
  test("200 changes the password", async () => {
    const res = await api("changePassword", [], { token: TOKENS.other }).send({ currentPassword: PASSWORDS.member, newPassword: "Other@456" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
    assert.equal((await api("login").send({ email: "other@test.local", password: "Other@456" })).status, 200);
  });
});

describe("auth: invite", () => {
  test("401 without a token", async () => {
    assertError(await api("invite").send({ email: "invitee@test.local" }), 401, "Authentication required.");
  });
  test("403 for a non-admin", async () => {
    assertError(await api("invite", [], { token: TOKENS.member }).send({ email: "invitee@test.local" }), 403, "Admin access required.");
  });
  test("400 without email", async () => {
    assertError(await api("invite", [], { token: TOKENS.admin }).send({}), 400, "Email is required.");
  });
  test("201 creates an invited user with a random password", async () => {
    const res = await api("invite", [], { token: TOKENS.admin }).send({ email: " Invitee@Test.Local ", fullName: "Invitee", role: "admin" });
    assert.equal(res.status, 201);
    assert.deepEqual(keys(res.body), ["ok", "password", "username"]);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.username, "invitee@test.local");
    assert.match(res.body.password, /^NPS@[A-Za-z0-9_-]{8}!$/);
    const [row] = await query("SELECT role, status, is_verified FROM users WHERE email = 'invitee@test.local'");
    assert.deepEqual({ ...row }, { role: "admin", status: "invited", is_verified: 1 });
    assert.equal((await api("login").send({ email: "invitee@test.local", password: res.body.password })).status, 200);
  });
});

describe("auth: profile", () => {
  test("PATCH /auth/me: name, mobile and an uploaded photo; outside images and taken mobiles refused", async () => {
    assertError(await api("updateMe").send({ fullName: "X" }), 401, "Authentication required.");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      "base64",
    );
    const upload = await api("upload").attach("file", png, { filename: "me.png", contentType: "image/png" });
    assert.equal(upload.status, 201);
    const res = await api("updateMe", [], { token: TOKENS.noFamily }).send({ fullName: " Profile Name ", photoUrl: upload.body.fileUrl });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.fullName, res.body.photoUrl], ["Profile Name", upload.body.fileUrl]);
    assert.deepEqual(keys(res.body), PUBLIC_USER_KEYS);
    assert.equal((await api("me", [], { token: TOKENS.noFamily })).body.photoUrl, upload.body.fileUrl);
    assertError(
      await api("updateMe", [], { token: TOKENS.noFamily }).send({ photoUrl: "https://evil.example/x.png" }),
      400,
      "The photo must be an image uploaded to the portal.",
    );
    assertError(await api("updateMe", [], { token: TOKENS.noFamily }).send({ phone: "123" }), 400, "A valid 10-digit mobile number is required.");
    assertError(await api("updateMe", [], { token: TOKENS.noFamily }).send({ phone: "9100000002" }), 409, "This mobile number is already registered.");
    assertError(
      await api("updateMe", [], { token: TOKENS.noFamily }).send({ phone: "9000000077" }),
      400,
      "Verify the new mobile number with the code sent to it.",
    );
  });
});

describe("me", () => {
  test("family: 401 without a token", async () => {
    assertError(await api("myFamily"), 401, "Authentication required.");
  });
  test("family: returns own family, members and student", async () => {
    const res = await api("myFamily", [], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.deepEqual(keys(res.body), ["canManageMembers", "family", "members", "myMemberId", "student"]);
    assert.deepEqual([res.body.canManageMembers, res.body.myMemberId], [true, IDS.member1], "the head's login (the family's registered email)");
    assert.equal(res.body.family.familyId, FAMILY1);
    assertRecord(res.body.family);
    assert.deepEqual(
      res.body.members.map((m) => m.id),
      [IDS.member1],
    );
    assert.equal(res.body.student.studentId, "NPSI-STU-000001");
  });
  test("family: nulls for a user without a family", async () => {
    const res = await api("myFamily", [], { token: TOKENS.noFamily });
    assert.deepEqual(res.body, { family: null, members: [], student: null, canManageMembers: false, myMemberId: null });
  });
  test("feedback: 401 without a token", async () => {
    assertError(await api("myFeedback"), 401, "Authentication required.");
  });
  test("feedback: returns own feedback records", async () => {
    const res = await api("myFeedback", [], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.map((f) => f.feedbackId),
      ["FB-000001"],
    );
    assertRecord(res.body[0]);
  });
});

describe("public lookups", () => {
  test("verify family: 401 without a login", async () => {
    assertError(await api("verifyFamily", [FAMILY1]), 401, "Authentication required.");
  });
  test("3: lookup by family id: approved members only, just the name to confirm (ids are sequential)", async () => {
    const res = await api("verifyFamily", [FAMILY1], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.deepEqual(keys(res.body), ["family"]);
    assert.deepEqual(keys(res.body.family), ["familyId", "familyName", "headName", "memberCount", "registrationDate", "status"]);
    assert.deepEqual([res.body.family.memberCount, res.body.family.registrationDate], [null, null]);
    assert.match(res.body.family.headName ?? "", /^\S\**( \S\**)*$/);
    assertError(await api("verifyFamily", [FAMILY1], { token: TOKENS.noFamily }), 403, "Only approved members can look up a family by its ID.");
  });
  test("3: the membership card's QR code checks a random token, publicly; a family id there finds nothing", async () => {
    const mine = await api("myFamily", [], { token: TOKENS.member });
    const token = mine.body.family.verifyToken;
    assert.match(token ?? "", /^[A-Za-z0-9-]{20,64}$/, "every family has a card token");
    const res = await api("verifyCard", [token]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(keys(res.body.family), ["familyId", "familyName", "headName", "memberCount", "registrationDate", "status"]);
    assert.deepEqual([res.body.family.familyId, res.body.family.memberCount], [FAMILY1, 1]);
    assert.match(res.body.family.headName ?? "", /^\S\**( \S\**)*$/);
    assertError(await api("verifyCard", [FAMILY1]), 404, "No family found for this card.");
  });
  test("verify family: 404 for an unknown id", async () => {
    assertError(await api("verifyFamily", ["NPSI-FAM-999999"], { token: TOKENS.member }), 404, "No family found for this ID.");
  });
  test("track application: 400 without both params", async () => {
    assertError(await api("trackApplication", ["?applicationId=NPSI-APP-2026-000001"]), 400, "Application ID and mobile number are required.");
  });
  test("track application: 404 for a wrong mobile", async () => {
    assertError(
      await api("trackApplication", ["?applicationId=NPSI-APP-2026-000001&mobile=9999999999"]),
      404,
      "No application found for this ID and mobile number.",
    );
  });
  test("track application: 200 returns only the decision, never the stored form", async () => {
    const res = await api("trackApplication", ["?applicationId=NPSI-APP-2026-000001&mobile=9400000001"]);
    assert.equal(res.status, 200);
    assert.deepEqual(keys(res.body), [
      "adminRemarks",
      "applicationId",
      "familyHeadName",
      "familyName",
      "resultingFamilyId",
      "reviewedDate",
      "status",
      "submittedDate",
    ]);
    assert.equal(res.body.membersData, undefined);
    assert.equal(res.body.mobile, undefined);
  });
  test("5: mobile / email availability are for admins only (anyone else could learn who is a member)", async () => {
    assertError(await api("checkMobile", ["?mobile=9300000001"]), 401, "Authentication required.");
    assertError(await api("checkEmail", ["?email=MEMBER@test.local"], { token: TOKENS.member }), 403, "Admin access required.");
  });
  test("mobile availability", async () => {
    const admin = { token: TOKENS.admin };
    assert.deepEqual((await api("checkMobile", ["?mobile=%2B91%2093000%2000001"], admin)).body, { taken: true });
    assert.deepEqual((await api("checkMobile", ["?mobile=9999999999"], admin)).body, { taken: false });
    assert.deepEqual((await api("checkMobile", [], admin)).body, { taken: false });
  });
  test("email availability", async () => {
    const admin = { token: TOKENS.admin };
    assert.deepEqual((await api("checkEmail", ["?email=MEMBER@test.local"], admin)).body, { taken: true });
    assert.deepEqual((await api("checkEmail", ["?email=free@test.local"], admin)).body, { taken: false });
    assert.deepEqual((await api("checkEmail", [], admin)).body, { taken: false });
  });
});

describe("uploads", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");
  test("400 without a file", async () => {
    assertError(await api("upload"), 400, "No file uploaded.");
  });
  test("400 for a non-image file", async () => {
    assertError(
      await api("upload").attach("file", Buffer.from("hello"), { filename: "a.txt", contentType: "text/plain" }),
      400,
      "Only JPEG, PNG, WEBP or GIF images are allowed.",
    );
  });
  test("400 for a file over 5 MB", async () => {
    assertError(
      await api("upload").attach("file", Buffer.from("<html><script>alert(1)</script></html>"), { filename: "x.png", contentType: "image/png" }),
      400,
      "Only JPEG, PNG, WEBP or GIF images are allowed.",
    );
    const res = await api("upload").attach("file", Buffer.alloc(5 * 1024 * 1024 + 10), { filename: "big.png", contentType: "image/png" });
    assertError(res, 400, "File too large");
  });
  test("201 stores the image and serves it from /uploads", async () => {
    const res = await api("upload").attach("file", png, { filename: "../../evil.php", contentType: "image/png" });
    assert.equal(res.status, 201);
    assert.deepEqual(keys(res.body), ["fileUrl"]);
    const match = res.body.fileUrl.match(/^http:\/\/127\.0\.0\.1:\d+(\/uploads\/[0-9a-f-]{36}\.png)$/);
    assert.ok(match, res.body.fileUrl);
    const served = await call("GET", match[1]);
    assert.equal(served.status, 200);
    assert.match(served.headers["content-type"], /image\/png/);
  });
});

describe("entities: list", () => {
  test("public entity needs no token and orders by -createdAt", async () => {
    const res = await api("list", ["Event"]);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.map((e) => e.title),
      ["Free Event", "Paid Event"],
    );
    res.body.forEach(assertRecord);
  });
  test("order and limit query params; resource filters as plain query parameters", async () => {
    assert.deepEqual(
      (await api("list", ["Event", "?order=title"])).body.map((e) => e.title),
      ["Free Event", "Paid Event"],
    );
    assert.equal((await api("list", ["Event", "?limit=1"])).body.length, 1);
    assert.deepEqual(
      (await api("list", ["FamilyMember", `?familyId=${FAMILY1}`], { token: TOKENS.admin })).body.map((m) => m.familyId),
      [FAMILY1],
    );
    assert.deepEqual(
      (await api("list", ["Family", `?familyId=${FAMILY2}&status=ACTIVE`], { token: TOKENS.admin })).body.map((f) => f.familyId),
      [FAMILY2],
    );
  });
  test("paging: limit + offset walk the list without gaps or repeats", async () => {
    const all = (await api("list", ["Event", "?order=title"])).body.map((e) => e.id);
    const paged = [];
    for (let offset = 0; offset < all.length; offset += 1)
      paged.push(...(await api("list", ["Event", `?order=title&limit=1&offset=${offset}`])).body.map((e) => e.id));
    assert.deepEqual(paged, all);
    assert.deepEqual((await api("list", ["Event", `?limit=1&offset=${all.length}`])).body, []);
    assertError(await api("list", ["Event", "?offset=-1"]), 400, "offset must not be less than 0");
  });
  test("unknown order fields and out-of-range limits are 400s; unknown query parameters are ignored", async () => {
    assertError(await api("list", ["Event", "?order=nope"]), 400, "Invalid sort field.");
    assertError(await api("list", ["Event", "?limit=0"]), 400, "limit must not be less than 1");
    assert.equal((await api("list", ["Event", "?filter=%7Bnot-json"])).status, 200);
  });
  test("admin-only entity: 401 anonymous, 403 member, 200 admin", async () => {
    assertError(await api("list", ["Family"]), 401, "Authentication required.");
    assertError(await api("list", ["Family"], { token: TOKENS.member }), 403, "Admin access required.");
    const res = await api("list", ["Family"], { token: TOKENS.admin });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 2);
  });
  test("notifications: members see own family and broadcast only", async () => {
    assertError(await api("list", ["Notification"]), 401, "Authentication required.");
    const member = await api("list", ["Notification"], { token: TOKENS.member });
    assert.deepEqual(member.body.map((n) => n.id).sort(), [IDS.notifOwn, IDS.notifBroadcast].sort());
    const admin = await api("list", ["Notification"], { token: TOKENS.admin });
    assert.equal(admin.body.length, 3);
  });
  test("every entity is listable by an admin", async () => {
    for (const entity of ENTITIES) {
      const res = await api("list", [entity], { token: TOKENS.admin });
      assert.equal(res.status, 200, entity);
      assert.ok(Array.isArray(res.body), entity);
    }
  });
  test("unknown entity is a 404 with the error format", async () => {
    const res = await api("list", ["Unknown"], { token: TOKENS.admin });
    assert.equal(res.status, 404);
    assert.equal(typeof res.body.error, "string");
  });
});

describe("public Contact Us / Share your feedback", () => {
  const base = { name: "Visitor", category: "Suggestion", message: "A useful suggestion for the site.", consent: true, lang: "en" };
  test("Share your feedback needs a valid mobile number; Contact Us needs an email or a mobile", async () => {
    assertError(await api("publicFeedback").send({ ...base, kind: "FEEDBACK" }), 400, "Mobile number is required.");
    assertError(await api("publicFeedback").send({ ...base, kind: "FEEDBACK", email: "v@test.local" }), 400, "Mobile number is required.");
    assertError(await api("publicFeedback").send({ ...base, kind: "FEEDBACK", mobile: "12345" }), 400, "Enter a valid 10-digit mobile number.");
    const sent = await api("publicFeedback").send({ ...base, kind: "FEEDBACK", mobile: "+91 9876543210" });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.match(sent.body.reference, /^FB-\d+$/);
    const [row] = await query("SELECT message, questions FROM feedback WHERE feedback_id = ?", [sent.body.reference]);
    assert.match(row.message, /Mobile: 9876543210$/);
    assertError(await api("publicFeedback").send({ ...base, kind: "CONTACT" }), 400, "Give an email or mobile number so we can reply.");
    assert.equal((await api("publicFeedback").send({ ...base, kind: "CONTACT", email: "v@test.local" })).status, 201);
    await query("DELETE FROM feedback WHERE member_name = 'Visitor'");
  });
});

describe("entities: create", () => {
  test("admin-only entity: 401 anonymous, 403 member, 201 admin", async () => {
    assertError(await api("create", ["Announcement"]).send({ title: "T", body: "B" }), 401, "Authentication required.");
    assertError(await api("create", ["Announcement"], { token: TOKENS.member }).send({ title: "T", body: "B" }), 403, "Admin access required.");
    const res = await api("create", ["Announcement"], { token: TOKENS.admin }).send({
      title: "<b>Admins may</b>",
      body: "B",
      date: "2026-02-01T10:00:00.000Z",
    });
    assert.equal(res.status, 201);
    assertRecord(res.body);
    assert.match(res.body.id, /^[0-9a-f-]{36}$/);
    assert.equal(res.body.title, "<b>Admins may</b>");
  });
  test("ids are always generated by the server", async () => {
    const res = await api("create", ["Announcement"], { token: TOKENS.admin }).send({ id: "client-chosen-id", title: "T", body: "B" });
    assert.equal(res.status, 201);
    assert.match(res.body.id, /^[0-9a-f-]{36}$/);
  });
  test("application: validation errors", async () => {
    const valid = {
      familyHeadName: "Head",
      mobile: "9876500001",
      familyName: "Fam",
      email: "fam1@test.local",
      address: "Addr",
      city: "Indore",
      district: "Indore",
    };
    assertError(await api("create", ["Application"]).send({ ...valid, mobile: "123" }), 400, "A valid 10-digit mobile number is required.");
    assertError(await api("create", ["Application"]).send({ ...valid, familyName: " " }), 400, "Family name is required.");
    assertError(await api("create", ["Application"]).send({ ...valid, email: "bad" }), 400, "Enter a valid email address.");
    assertError(await api("create", ["Application"]).send({ ...valid, address: "" }), 400, "Address is required.");
    assertError(await api("create", ["Application"]).send({ ...valid, city: "" }), 400, "City is required.");
    assertError(await api("create", ["Application"]).send({ ...valid, district: "" }), 400, "District is required.");
    assertError(
      await api("create", ["Application"]).send({ ...valid, familyName: "<script>" }),
      400,
      'The "familyName" field cannot contain < or > characters.',
    );
    assertError(await api("create", ["Application"]).send({ ...valid, mobile: "9300000001" }), 409, "This mobile number is already registered on the portal.");
    assertError(await api("create", ["Application"]).send({ ...valid, email: "member@test.local" }), 409, "This email is already registered on the portal.");
  });
  test("application: 201 with a server-assigned id and parsed JSON", async () => {
    const res = await api("create", ["Application"]).send({
      familyHeadName: "Head",
      mobile: "9876500001",
      familyName: "Fam",
      email: "fam1@test.local",
      address: "Addr",
      city: "Indore",
      district: "Indore",
      applicationId: "CLIENT",
      membersData: [{ name: "X" }],
      recaptchaToken: "t",
      submittedDate: "2026-02-01T10:00:00.000Z",
    });
    assert.equal(res.status, 201);
    assertRecord(res.body);
    assert.equal(res.body.applicationId, `NPSI-APP-${YEAR}-${YEAR === 2026 ? "000002" : "000001"}`);
    assert.deepEqual(res.body.membersData, [{ name: "X" }]);
    assert.ok(!("recaptchaToken" in res.body));
  });
  test("student application: validation and 201", async () => {
    const valid = { studentName: "Stu", mobile: "9876500002", email: "stu1@test.local", gender: "Male", fatherName: "Dad", academicYear: "2026" };
    assertError(await api("create", ["StudentApplication"]).send({ ...valid, studentName: "" }), 400, "Student name is required.");
    assertError(
      await api("create", ["StudentApplication"]).send({ ...valid, guardianMobile: "12" }),
      400,
      "Guardian mobile number must be a valid 10-digit number.",
    );
    assertError(await api("create", ["StudentApplication"]).send({ ...valid, fatherName: "" }), 400, "Father's name is required.");
    const res = await api("create", ["StudentApplication"]).send(valid);
    assert.equal(res.status, 201);
    assert.equal(res.body.applicationId, `NPSI-STU-APP-${YEAR}-000001`);
  });
  test("family registration: the application, its PENDING fee and its 'submitted' notification are written together", async () => {
    const app = await api("create", ["Application"]).send({
      familyHeadName: "Flow",
      mobile: "9876500011",
      familyName: "Flow",
      email: "flow@test.local",
      address: "Addr",
      city: "Indore",
      district: "Indore",
      status: "APPROVED",
      adminRemarks: "self-approved",
      recaptchaToken: "t",
    });
    assert.equal(app.status, 201);
    assert.deepEqual([app.body.status, app.body.adminRemarks], ["PENDING_VERIFICATION", null]);
    const ref = app.body.applicationId;
    const fee = (await api("list", ["Transaction", "?limit=500"], { token: TOKENS.admin })).body.find((t) => t.referenceId === ref);
    assert.deepEqual([fee?.type, fee?.amount, fee?.paymentStatus, fee?.familyId], ["Family Registration", 500, "PENDING", null]);
    const notice = (await api("list", ["Notification", "?limit=500"], { token: TOKENS.admin })).body.find((n) => n.recipientFamilyId === ref);
    assert.deepEqual([notice?.type, notice?.title], ["Registration", "Application Submitted"]);
  });
  test("only admins create transactions and notifications", async () => {
    const tx = { transactionId: "TX-X", type: "DONATION", amount: 500 };
    assertError(await api("create", ["Transaction"]).send(tx), 401, "Authentication required.");
    assertError(await api("create", ["Transaction"], { token: TOKENS.member }).send(tx), 403, "Admin access required.");
    const notice = { title: "Hi", message: "M", type: "info", recipientFamilyId: FAMILY1 };
    assertError(await api("create", ["Notification"]).send(notice), 401, "Authentication required.");
    assertError(await api("create", ["Notification"], { token: TOKENS.member }).send(notice), 403, "Admin access required.");
  });
  test("event registration: registration, payment and confirmation in one call; fee from the event", async () => {
    const res = await api("create", ["EventRegistration"], { token: TOKENS.member }).send({
      eventId: IDS.event,
      familyId: FAMILY1,
      memberIds: [IDS.member1],
      totalFee: 0,
      paymentStatus: "SUCCESS",
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.registrationId, /^EVT-REG-\d{6}$/);
    assert.deepEqual([res.body.feePerMember, res.body.totalFee, res.body.paymentStatus, res.body.registeredById], [100, 100, "PENDING", IDS.memberUser]);
    const payment = (await api("list", ["Transaction", "?limit=500"], { token: TOKENS.admin })).body.find((t) => t.referenceId === res.body.registrationId);
    assert.deepEqual(
      [payment?.transactionId, payment?.type, payment?.amount, payment?.paymentStatus, payment?.familyId, payment?.memberId],
      [res.body.transactionId, "Event Registration", 100, "PENDING", FAMILY1, "NPSI-MEB-00000101"],
    );
    const seen = (await api("list", ["Notification"], { token: TOKENS.member })).body;
    assert.ok(seen.some((n) => n.type === "Event" && n.recipientFamilyId === FAMILY1 && n.message.includes("Paid Event")));
    const free = await api("create", ["EventRegistration"], { token: TOKENS.member }).send({
      eventId: IDS.freeEvent,
      familyId: FAMILY1,
      memberIds: [IDS.member1],
    });
    assert.equal(free.body.paymentStatus, "SUCCESS");
    // One registration per family per event, until it is cancelled.
    assertError(
      await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ eventId: IDS.event, familyId: FAMILY1, memberIds: [IDS.member1] }),
      409,
      "Your family is already registered for this event.",
    );
    for (const id of [res.body.id, free.body.id]) {
      assert.equal((await api("update", ["EventRegistration", id], { token: TOKENS.admin }).send({ status: "CANCELLED" })).status, 200);
    }
    assertError(
      await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ eventId: IDS.event, familyId: FAMILY2, memberIds: [] }),
      403,
      "You can only register your own family for events.",
    );
  });
  test("family: 401 anonymous, 403 member, 201 admin with sequential id", async () => {
    assertError(await api("create", ["Family"]).send({ familyName: "New" }), 401, "Authentication required.");
    assertError(await api("create", ["Family"], { token: TOKENS.member }).send({ familyName: "New" }), 403, "Admin access required.");
    const res = await api("create", ["Family"], { token: TOKENS.admin }).send({ familyName: "New", familyId: "CLIENT", status: "PENDING" });
    assert.equal(res.status, 201);
    assert.equal(res.body.familyId, "NPSI-FAM-000003");
  });
  test("family member: ownership and field whitelist", async () => {
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY2, name: "X", relationship: "Son" }),
      403,
      "You can only add members to your own family.",
    );
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.noFamily }).send({ familyId: FAMILY1, name: "X", relationship: "Son" }),
      403,
      "You can only add members to your own family.",
    );
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY1, name: "Kid", relationship: "Son", photoUrl: "http://x/y.png" }),
      400,
      "The photo must be an image uploaded to the portal.",
    );
    const res = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Kid",
      relationship: "Son",
      status: "INACTIVE",
      membershipId: "CLIENT",
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.membershipId, "NPSI-MEB-00000102", "family NPSI-FAM-000001's next member id");
    assert.equal(res.body.photoUrl, null);
    assert.equal(res.body.status, "ACTIVE", "a registered family's new member is active at once; the client can't choose the status");
    IDS.createdMember = res.body.id;
  });
  test("feedback: auth required, markup rejected, 201 with sequential id", async () => {
    assertError(await api("create", ["Feedback"]).send({ memberName: "M", message: "Hi" }), 401, "Authentication required.");
    assertError(
      await api("create", ["Feedback"], { token: TOKENS.member }).send({ memberName: "M", message: "<img>" }),
      400,
      'The "message" field cannot contain < or > characters.',
    );
    assertError(
      await api("create", ["Feedback"], { token: TOKENS.member }).send({ memberName: "M", message: "Hi", attachmentUrl: "javascript:alert(1)" }),
      400,
      "The attachment must be an image uploaded to the portal.",
    );
    assertError(await api("create", ["Feedback"], { token: TOKENS.member }).send({ memberName: "M", rating: 99999 }), 400, "Rating must be between 1 and 5.");
    // Who sent it and its workflow state come from the session and the server, not the request.
    const res = await api("create", ["Feedback"], { token: TOKENS.member, ip: "203.0.113.9" }).send({
      memberName: "M",
      message: "Hi",
      email: "other@test.local",
      familyId: FAMILY2,
      status: "Resolved",
      submittedDate: "2020-01-01T00:00:00.000Z",
      internalNote: "stripped",
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.feedbackId, "FB-000002");
    assert.equal(res.body.internalNote, null);
    assert.equal(res.body.email, "member@test.local");
    assert.equal(res.body.familyId, FAMILY1);
    assert.equal(res.body.status, "Submitted");
    assert.notEqual(res.body.submittedDate, "2020-01-01T00:00:00.000Z");
    // The address it came from (through the proxy's X-Forwarded-For) is kept for admins; the member never gets it back.
    assert.equal("submitterIp" in res.body, false);
    assert.equal(
      (await api("myFeedback", [], { token: TOKENS.member })).body.some((f) => "submitterIp" in f),
      false,
    );
    const listed = (await api("list", ["Feedback"], { token: TOKENS.admin })).body;
    assert.equal(listed.find((f) => f.id === res.body.id).submitterIp, "203.0.113.9");
    assert.equal(listed.find((f) => f.feedbackId === "FB-000001").submitterIp, null, "older feedback has no address");
    const patched = await api("update", ["Feedback", res.body.id], { token: TOKENS.admin }).send({ submitterIp: "1.1.1.1", status: "In Review" });
    assert.equal(patched.body.submitterIp, "203.0.113.9", "an admin can't change the recorded address");
  });
  test("event registration: ownership, event lookup and server-side fees", async () => {
    const base = { registrationId: "REG-1", eventId: IDS.event, familyId: FAMILY1, memberIds: [IDS.member1], totalFee: 0, paymentStatus: "SUCCESS" };
    assertError(
      await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ ...base, familyId: FAMILY2 }),
      403,
      "You can only register your own family for events.",
    );
    assertError(
      await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ ...base, memberIds: [IDS.member2] }),
      403,
      "You can only register members of your own family.",
    );
    assertError(await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ ...base, eventId: "missing" }), 404, "Event not found.");
    const res = await api("create", ["EventRegistration"], { token: TOKENS.member }).send(base);
    assert.equal(res.status, 201);
    assert.equal(Number(res.body.feePerMember), 100);
    assert.equal(Number(res.body.totalFee), 100);
    assert.equal(res.body.paymentStatus, "PENDING");
    assert.equal(res.body.registeredById, IDS.memberUser);
    assert.deepEqual(res.body.memberIds, [IDS.member1]);
  });
  test("transfer request: ownership checks, forced PENDING status, requester from the session, one open request per member", async () => {
    assertError(
      await api("create", ["TransferRequest"], { token: TOKENS.member }).send({ requestType: "family_to_family", targetFamilyId: FAMILY2 }),
      400,
      "Choose the family member to transfer.",
    );
    assertError(
      await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
        requestType: "family_to_family",
        sourceMembershipId: "NPSI-MEB-00000201",
        targetFamilyId: FAMILY2,
      }),
      403,
      "You can only request a transfer for a member of your own family.",
    );
    assertError(
      await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
        requestType: "student_to_family",
        sourceStudentId: "NPSI-STU-999999",
        targetFamilyId: FAMILY2,
      }),
      403,
      "You can only request a transfer for your own student record.",
    );
    const res = await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
      requestType: "family_to_family",
      sourceFamilyId: FAMILY2,
      sourceMembershipId: "NPSI-MEB-00000101",
      targetFamilyId: FAMILY2,
      status: "APPROVED",
      requesterName: "Admin Spoof",
      requesterEmail: "admin@test.local",
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.status, "PENDING");
    assert.equal(res.body.requesterId, IDS.memberUser);
    assert.equal(res.body.requestId, "TRF-000001");
    assert.equal(res.body.sourceFamilyId, FAMILY1, "the source family is the requester's own");
    assert.notEqual(res.body.requesterName, "Admin Spoof");
    assert.notEqual(res.body.requesterEmail, "admin@test.local");
    assertError(
      await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
        requestType: "family_to_family",
        sourceMembershipId: "NPSI-MEB-00000101",
        targetFamilyId: FAMILY2,
      }),
      409,
      "A transfer request for this member is already pending (TRF-000001) and is under admin review.",
    );
    // Decided: the member may be put up for transfer again (the transfer test below does).
    const rejected = await api("review", ["TransferRequest", res.body.id], { token: TOKENS.admin }).send({ decision: "REJECTED", remarks: "Not now" });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
  });
});

describe("column value formats", () => {
  // How each column type comes back: DATE as YYYY-MM-DD, decimals as numbers,
  // date-times as ISO strings, booleans as true/false, JSON as values.
  test("date-only, decimal, datetime, boolean and JSON columns", async () => {
    const event = await api("create", ["Event"], { token: TOKENS.admin }).send({
      title: "Formats",
      date: "2026-12-31",
      venue: "Hall",
      fee: 99.5,
      capacity: "40",
      registrationOpen: "2026-11-01T10:00:00.000Z",
      status: "PUBLISHED",
    });
    assert.equal(event.status, 201, JSON.stringify(event.body));
    assert.equal(event.body.date, "2026-12-31");
    assert.equal(event.body.fee, 99.5);
    assert.equal(event.body.capacity, 40);
    assert.match(event.body.registrationOpen, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/);
    const listed = (await api("list", ["Event"])).body.find((e) => e.title === "Formats");
    assert.deepEqual(listed, event.body);
    const feedback = await api("create", ["Feedback"], { token: TOKENS.admin }).send({ memberName: "F", archived: 1, rating: "4", questions: { q1: "yes" } });
    assert.equal(feedback.status, 201, JSON.stringify(feedback.body));
    assert.equal(feedback.body.archived, true);
    assert.equal(feedback.body.rating, 4);
    assert.deepEqual(feedback.body.questions, { q1: "yes" });
    const patched = await api("update", ["Feedback", feedback.body.id], { token: TOKENS.admin }).send({ archived: false, questions: ["a", "b"] });
    assert.equal(patched.body.archived, false);
    assert.deepEqual(patched.body.questions, ["a", "b"]);
  });
  test("statuses and types are limited to their known values", async () => {
    assertError(
      await api("create", ["Family"], { token: TOKENS.admin }).send({ familyName: "X", status: "ACTIV" }),
      400,
      "status must be one of the following values: PENDING, ACTIVE, SUSPENDED, DEACTIVATED",
    );
    assertError(
      await api("update", ["Event", IDS.event], { token: TOKENS.admin }).send({ status: "LIVE" }),
      400,
      "status must be one of the following values: DRAFT, PUBLISHED, ARCHIVED",
    );
    await query("UPDATE events SET updated_at = '2020-01-01 00:00:00' WHERE id = ?", [IDS.event]);
    const ok = await api("update", ["Event", IDS.event], { token: TOKENS.admin }).send({ status: "PUBLISHED" });
    assert.equal(ok.status, 200);
    assert.ok(new Date(ok.body.updatedAt).getFullYear() > 2020, "an update moves updatedAt (Prisma @updatedAt)");
  });
  test("wrong types are 400s that name the field", async () => {
    assertError(await api("create", ["Event"], { token: TOKENS.admin }).send({ title: "T", date: "soon", venue: "Hall" }), 400, "Date is required.");
    assertError(
      await api("create", ["Event"], { token: TOKENS.admin }).send({ title: "T", date: "2026-12-31", venue: "Hall", capacity: "many" }),
      400,
      "capacity must be an integer number",
    );
    assertError(
      await api("create", ["Feedback"], { token: TOKENS.admin }).send({ memberName: "F", archived: "maybe" }),
      400,
      "archived must be a boolean value",
    );
  });
});

describe("family members: batch create", () => {
  test("401 anonymous, 403 member; only family members have a batch endpoint", async () => {
    assertError(await api("bulk", ["FamilyMember"]).send({ records: [] }), 401, "Authentication required.");
    assertError(await api("bulk", ["FamilyMember"], { token: TOKENS.member }).send({ records: [] }), 403, "Admin access required.");
    assert.equal((await api("bulk", ["Family"], { token: TOKENS.admin }).send({ records: [] })).status, 404);
  });
  test("200 with an empty array when there is nothing to create", async () => {
    const res = await api("bulk", ["FamilyMember"], { token: TOKENS.admin }).send({ records: [] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });
  test("201 creates records with consecutive membership ids, all or nothing", async () => {
    const bad = await api("bulk", ["FamilyMember"], { token: TOKENS.admin }).send({
      records: [{ familyId: FAMILY2, name: "B0", relationship: "Son" }, { familyId: FAMILY2 }],
    });
    assertError(bad, 400, "records.1.Name is required.; records.1.Relationship is required.");
    const res = await api("bulk", ["FamilyMember"], { token: TOKENS.admin }).send({
      records: [
        { familyId: FAMILY2, name: "B1", relationship: "Son" },
        { familyId: FAMILY2, name: "B2", relationship: "Daughter", dob: "" },
      ],
    });
    assert.equal(res.status, 201);
    const [first, second] = res.body.map((m) => m.membershipId);
    assert.match(first, /^NPSI-MEB-000002\d{2}$/, "member ids carry the family number");
    assert.equal(Number(second.slice(-2)), Number(first.slice(-2)) + 1);
    assert.equal(res.body[1].dob, null);
  });
});

describe("entities: update", () => {
  test("admin-only entity: 401, 403, 200 and 404", async () => {
    assertError(await api("update", ["Event", IDS.event]).send({ title: "X" }), 401, "Authentication required.");
    assertError(await api("update", ["Event", IDS.event], { token: TOKENS.member }).send({ title: "X" }), 403, "Admin access required.");
    const res = await api("update", ["Event", IDS.event], { token: TOKENS.admin }).send({ title: "Paid Event Updated", createdAt: "ignored" });
    assert.equal(res.status, 200);
    assertRecord(res.body);
    assert.equal(res.body.title, "Paid Event Updated");
    assertError(await api("update", ["Event", "missing"], { token: TOKENS.admin }).send({ title: "X" }), 404, "Record not found");
  });
  test("family member: ownership, whitelist and markup", async () => {
    assertError(
      await api("update", ["FamilyMember", IDS.member2], { token: TOKENS.member }).send({ name: "X" }),
      403,
      "You can only update members of your own family.",
    );
    assertError(await api("update", ["FamilyMember", IDS.member1], { token: TOKENS.noFamily }).send({ name: "X" }), 403, "No family found for your account.");
    assertError(
      await api("update", ["FamilyMember", IDS.member1], { token: TOKENS.member }).send({ name: "<x>" }),
      400,
      'The "name" field cannot contain < or > characters.',
    );
    const res = await api("update", ["FamilyMember", IDS.member1], { token: TOKENS.member }).send({ name: "Member Renamed", membershipId: "HACK" });
    assert.equal(res.status, 200);
    assert.equal(res.body.name, "Member Renamed");
    assert.equal(res.body.membershipId, "NPSI-MEB-00000101");
  });
  test("family: members can't change it; its member count follows its members", async () => {
    assertError(await api("update", ["Family", IDS.family1], { token: TOKENS.member }).send({ memberCount: 9 }), 403, "Admin access required.");
    const count = async () => (await api("myFamily", [], { token: TOKENS.member })).body.family.memberCount;
    const rows = async () => (await api("myFamily", [], { token: TOKENS.member })).body.members.length;
    const added = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY1, name: "Counted", relationship: "Son" });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(await count(), await rows());
    const withNew = await count();
    assert.equal((await api("remove", ["FamilyMember", added.body.id], { token: TOKENS.member })).status, 204);
    assert.equal(await count(), withNew - 1);
    assert.equal(await count(), await rows());
  });
  test("notification: members may only mark their own as read", async () => {
    assertError(
      await api("update", ["Notification", IDS.notifOther], { token: TOKENS.member }).send({ read: true }),
      403,
      "You can only update your own notifications.",
    );
    const res = await api("update", ["Notification", IDS.notifOwn], { token: TOKENS.member }).send({ read: true, title: "ignored" });
    assert.equal(res.status, 200);
    assert.equal(res.body.read, true);
    assert.equal(res.body.title, "Own");
  });
});

describe("foreign keys", () => {
  test("a member must belong to an existing family (400, not a database error)", async () => {
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.admin }).send({ familyId: "NPSI-FAM-999999", name: "Ghost", relationship: "Son" }),
      400,
      "A referenced record does not exist.",
    );
  });
  test("deleting a family deletes its members", async () => {
    const family = await api("create", ["Family"], { token: TOKENS.admin }).send({ familyName: "Temporary", status: "ACTIVE" });
    const member = await api("create", ["FamilyMember"], { token: TOKENS.admin }).send({ familyId: family.body.familyId, name: "Temp", relationship: "Self" });
    assert.equal(member.status, 201);
    assert.equal((await api("remove", ["Family", family.body.id], { token: TOKENS.admin })).status, 204);
    const [row] = await query("SELECT COUNT(*) AS n FROM family_members WHERE id = ?", [member.body.id]);
    assert.equal(row.n, 0);
  });
});

describe("entities: delete", () => {
  test("admin-only entity: 401, 403, 204", async () => {
    assertError(await api("remove", ["Announcement", IDS.announcement]), 401, "Authentication required.");
    assertError(await api("remove", ["Announcement", IDS.announcement], { token: TOKENS.member }), 403, "Admin access required.");
    const res = await api("remove", ["Announcement", IDS.announcement], { token: TOKENS.admin });
    assert.equal(res.status, 204);
    assert.equal(res.text, "");
  });
  test("family member: only own family members", async () => {
    assertError(await api("remove", ["FamilyMember", IDS.member2], { token: TOKENS.member }), 403, "You can only remove members of your own family.");
    assert.equal((await api("remove", ["FamilyMember", IDS.createdMember], { token: TOKENS.member })).status, 204);
    const [row] = await query("SELECT COUNT(*) AS n FROM family_members WHERE id = ?", [IDS.createdMember]);
    assert.equal(row.n, 0);
  });
});

describe("duplicate contact rules", () => {
  before(async () => {
    await query(
      "INSERT INTO applications (id, application_id, status, family_head_name, family_name, mobile, email) VALUES ('dup-rej', 'DUP-REJ', 'REJECTED', 'H', 'F', '9611111111', 'rejected@test.local'), ('dup-null', 'DUP-NULL', NULL, 'H', 'F', '9622222222', 'nullstatus@test.local')",
    );
    await query(
      "INSERT INTO families (id, family_id, family_name, contact_number, email) VALUES ('dup-fam', 'DUP-FAM', 'F', '+91 96333-33333', '  Spaced@Test.Local ')",
    );
    await query(
      "INSERT INTO student_applications (id, application_id, status, student_name, mobile, email) VALUES ('dup-stu-rej', 'DUP-STU-REJ', 'REJECTED', 'S', '9644444444', 'sturej@test.local')",
    );
    await query("INSERT INTO students (id, student_id, student_name, mobile, email) VALUES ('dup-stu', 'DUP-STU', 'S', '9655555555', 'student2@test.local')");
    await backfillContactDigits();
  });
  const mobile = async (value) => (await api("checkMobile", [`?mobile=${encodeURIComponent(value)}`], { token: TOKENS.admin })).body.taken;
  const email = async (value) => (await api("checkEmail", [`?email=${encodeURIComponent(value)}`], { token: TOKENS.admin })).body.taken;

  test("rejected applications release their mobile and email; a NULL status still holds them", async () => {
    assert.equal(await mobile("9611111111"), false);
    assert.equal(await email("rejected@test.local"), false);
    assert.equal(await mobile("9622222222"), true);
    assert.equal(await email("NullStatus@test.local"), true);
  });
  test("stored values are normalized: formatted mobiles and padded, mixed-case emails", async () => {
    assert.equal(await mobile("9633333333"), true);
    assert.equal(await email("spaced@test.local"), true);
    assert.equal(await mobile("9644444444"), false, "rejected student application");
    assert.equal(await mobile("9655555555"), true, "students count for the public check");
  });
  test("a new family application ignores student mobiles but not family contacts", async () => {
    const base = { familyHeadName: "H", familyName: "F", address: "A", city: "C", district: "D" };
    const student = await api("create", ["Application"]).send({ ...base, mobile: "9655555555", email: "dupcheck1@test.local" });
    assert.equal(student.status, 201, JSON.stringify(student.body));
    assertError(
      await api("create", ["Application"]).send({ ...base, mobile: "+91 9633333333", email: "dupcheck2@test.local" }),
      409,
      "This mobile number is already registered on the portal.",
    );
    assertError(
      await api("create", ["Application"]).send({ ...base, mobile: "9876500099", email: "SPACED@test.local" }),
      409,
      "This email is already registered on the portal.",
    );
  });
});

describe("notifications module", () => {
  test("an admin's blank recipient is a broadcast that members see", async () => {
    const sent = await api("create", ["Notification"], { token: TOKENS.admin }).send({
      title: "Everyone",
      message: "Hello",
      type: "Announcement",
      recipientFamilyId: "",
    });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.recipientFamilyId, null);
    const seen = await api("list", ["Notification"], { token: TOKENS.member });
    assert.ok(seen.body.some((n) => n.id === sent.body.id));
  });
  test("camelCase fields in and out; snake_case fields are ignored", async () => {
    const res = await api("create", ["Notification"], { token: TOKENS.admin }).send({
      title: "Shape",
      message: "M",
      type: "Event",
      recipientFamilyId: FAMILY2,
      deepLink: "/events",
      deep_link: "/ignored",
    });
    assert.equal(res.status, 201);
    assert.deepEqual(Object.keys(res.body).sort(), [
      "createdAt",
      "date",
      "deepLink",
      "id",
      "message",
      "read",
      "recipientFamilyId",
      "title",
      "type",
      "updatedAt",
    ]);
    assert.deepEqual([res.body.recipientFamilyId, res.body.deepLink, res.body.read], [FAMILY2, "/events", false]);
  });
  test("list: order by date or createdAt, limit 1-500; anything else is a 400", async () => {
    const res = await api("list", ["Notification", "?order=-date&limit=2"], { token: TOKENS.admin });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 2);
    assertError(await api("list", ["Notification", "?order=title"], { token: TOKENS.admin }), 400, "Invalid sort field.");
    assertError(await api("list", ["Notification", "?limit=9999"], { token: TOKENS.admin }), 400, "limit must not be greater than 500");
  });
  test("missing title, message or type is a 400", async () => {
    assertError(await api("create", ["Notification"], { token: TOKENS.admin }).send({ message: "M", type: "Event" }), 400, "Title is required.");
    assertError(await api("create", ["Notification"], { token: TOKENS.admin }).send({ title: "T", type: "Event" }), 400, "Message is required.");
    assertError(await api("create", ["Notification"], { token: TOKENS.admin }).send({ title: "T", message: "M" }), 400, "Type is required.");
  });
  test("batch: all or nothing", async () => {
    const before = (await api("list", ["Notification"], { token: TOKENS.admin })).body.length;
    const bad = await api("bulk", ["Notification"], { token: TOKENS.admin }).send({ records: [{ title: "A", message: "M", type: "Event" }, { title: "B" }] });
    assertError(bad, 400, "records.1.Message is required.; records.1.Type is required.");
    assert.equal((await api("list", ["Notification"], { token: TOKENS.admin })).body.length, before);
    const good = await api("bulk", ["Notification"], { token: TOKENS.admin }).send({
      records: [
        { title: "A", message: "M", type: "Event" },
        { title: "B", message: "M", type: "Event" },
      ],
    });
    assert.equal(good.status, 201);
    assert.deepEqual(
      good.body.map((n) => n.title),
      ["A", "B"],
    );
  });
});

describe("registration payments: super admin edit and delete", () => {
  const setup = async (appId, status) => {
    await query(
      "INSERT INTO applications (id, application_id, family_head_name, family_name, mobile, status) VALUES (?, ?, 'Pay Edit', 'Edit', '9000000099', ?)",
      [`app-${appId}`, appId, status],
    );
    await query(
      "INSERT INTO transactions (id, transaction_id, type, amount, payment_method, payment_status, reference_id, utr) VALUES (?, ?, 'Family Registration', 500, 'UPI', 'SUBMITTED', ?, '111')",
      [`txn-${appId}`, `TXN-${appId}`, appId],
    );
    return `txn-${appId}`;
  };
  const cleanup = (appId) =>
    query("DELETE FROM transactions WHERE reference_id = ?", [appId]).then(() => query("DELETE FROM applications WHERE application_id = ?", [appId]));
  test("edit: amount, UTR and remarks only; the status never changes here; members and staff can't", async () => {
    const id = await setup("PAYEDIT-1", "PENDING_VERIFICATION");
    try {
      assertError(await api("editRegistrationPayment", [id], { token: TOKENS.member }).send({ amount: 1 }), 403, "Admin access required.");
      assertError(await api("editRegistrationPayment", [id], { token: TOKENS.admin }).send({ amount: 0 }), 400, "Amount must be at least ₹1.");
      const edited = await api("editRegistrationPayment", [id], { token: TOKENS.admin }).send({
        amount: 100,
        utr: " 412345678901 ",
        adminRemarks: "Student fee, not family",
        paymentStatus: "VERIFIED",
      });
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      assert.deepEqual(
        [edited.body.amount, edited.body.utr, edited.body.adminRemarks, edited.body.paymentStatus],
        [100, "412345678901", "Student fee, not family", "SUBMITTED"],
      );
      assertError(await api("editRegistrationPayment", ["missing"], { token: TOKENS.admin }).send({ amount: 5 }), 404, "Registration payment not found.");
    } finally {
      await cleanup("PAYEDIT-1");
    }
  });
  test("delete: refused while the application awaits a decision; once decided it's deleted and audited", async () => {
    const pending = await setup("PAYDEL-1", "PENDING_VERIFICATION");
    const decided = await setup("PAYDEL-2", "REJECTED");
    try {
      assertError(await api("deleteRegistrationPayment", [decided], { token: TOKENS.member }), 403, "Admin access required.");
      assertError(
        await api("deleteRegistrationPayment", [pending], { token: TOKENS.admin }),
        409,
        "This application is still waiting for a decision. Reject the payment (or decide the application) instead of deleting it.",
      );
      assert.equal((await api("deleteRegistrationPayment", [decided], { token: TOKENS.admin })).status, 204);
      const [{ n }] = await query("SELECT COUNT(*) AS n FROM transactions WHERE id = ?", [decided]);
      assert.equal(Number(n), 0);
      const [entry] = (await api("auditLogs", [`?q=${decided}`], { token: TOKENS.admin })).body.rows;
      assert.deepEqual(
        [entry.resource, entry.label, entry.snapshot.referenceId, entry.snapshot.amount],
        ["registration-payments", "TXN-PAYDEL-2", "PAYDEL-2", "500"],
      );
      assertError(await api("deleteRegistrationPayment", ["missing"], { token: TOKENS.admin }), 404, "Registration payment not found.");
    } finally {
      await cleanup("PAYDEL-1");
      await cleanup("PAYDEL-2");
    }
  });
});

describe("email checks ignore case; students are recognised by their login email", () => {
  test("an upper-case copy of an admin's or another login's email can't get past the family-member checks", async () => {
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
        familyId: FAMILY1,
        name: "Case Admin",
        relationship: "Brother",
        email: "ADMIN@TEST.LOCAL",
      }),
      409,
      "This email belongs to an administrator account and can't be added as a family member.",
    );
    const other = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Case Login",
      relationship: "Brother",
      email: " NoFamily@Test.Local ",
    });
    assert.equal(other.status, 201, JSON.stringify(other.body));
    assert.deepEqual(
      [other.body.email, other.body.status, other.body.linkPending],
      ["nofamily@test.local", "ACTIVE", true],
      "stored lower-case; that login only joins if it accepts",
    );
    assert.equal((await api("remove", ["FamilyMember", other.body.id], { token: TOKENS.member })).status, 204);
  });
  test("an active student whose record has no user id is a registered member through their login email (room hunting, Sehat Saathi)", async () => {
    assert.equal((await api("roomMine", [], { token: TOKENS.noFamily })).body.eligible, false);
    assert.equal((await call("GET", "/api/v1/sehat-saathi/me", { token: TOKENS.noFamily })).status, 403);
    await query(
      "INSERT INTO students (id, student_id, student_name, mobile, email, status, user_id) VALUES ('st-case', 'NPSI-STU-CASE-1', 'Email Student', '9100000077', 'nofamily@test.local', 'ACTIVE', NULL)",
    );
    try {
      const mine = await api("roomMine", [], { token: TOKENS.noFamily });
      assert.deepEqual([mine.status, mine.body.eligible, mine.body.accountKind], [200, true, "STUDENT"]);
      const sehat = await call("GET", "/api/v1/sehat-saathi/me", { token: TOKENS.noFamily });
      assert.equal(sehat.status, 200, `a registered student also uses Sehat Saathi: ${JSON.stringify(sehat.body)}`);
    } finally {
      await query("DELETE FROM students WHERE id = 'st-case'");
    }
  });
});

describe("a registered member is recognised everywhere (never asked to register again)", () => {
  const eligible = async () => (await api("roomMine", [], { token: TOKENS.noFamily })).body.eligible;
  const sehat = async () => (await call("GET", "/api/v1/sehat-saathi/me", { token: TOKENS.noFamily })).status;
  test("an invited account (made by an admin approval) is a member while signed in, and signing in activates it", async () => {
    await query("UPDATE users SET status = 'invited' WHERE id = ?", [IDS.noFamilyUser]);
    const res = await api("login").send({ email: "nofamily@test.local", password: PASSWORDS.member });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [row] = await query("SELECT status FROM users WHERE id = ?", [IDS.noFamilyUser]);
    assert.equal(row.status, "active", "signing in accepts the invitation");
    await query("UPDATE users SET status = 'invited' WHERE id = ?", [IDS.noFamilyUser]);
    await query(
      "INSERT INTO family_members (id, family_id, name, relationship, email, status) VALUES ('inv-m', ?, 'Invited Member', 'Brother', 'nofamily@test.local', 'ACTIVE')",
      [FAMILY1],
    );
    try {
      assert.equal(await eligible(), true);
      assert.equal(await sehat(), 200);
    } finally {
      await query("DELETE FROM family_members WHERE id = 'inv-m'");
      await query("UPDATE users SET status = 'active' WHERE id = ?", [IDS.noFamilyUser]);
    }
  });
  test("a family member recorded with a differently-cased email, or only with the verified login mobile, is a member", async () => {
    assert.equal(await eligible(), false);
    for (const [email, mobile] of [
      ["NoFamily@Test.Local", null],
      [null, "9100000007"],
    ]) {
      await query(
        "INSERT INTO family_members (id, family_id, name, relationship, email, mobile, mobile_digits, status) VALUES ('case-m', ?, 'Case Member', 'Brother', ?, ?, ?, 'ACTIVE')",
        [FAMILY1, email, mobile, mobile],
      );
      try {
        assert.equal(await eligible(), true, `${email || mobile}`);
        assert.equal(await sehat(), 200);
        if (mobile) {
          await query("UPDATE users SET phone_verified = 0 WHERE id = ?", [IDS.noFamilyUser]);
          assert.equal(await eligible(), false, "an unconfirmed mobile proves nothing");
        }
      } finally {
        await query("UPDATE users SET phone_verified = 1 WHERE id = ?", [IDS.noFamilyUser]);
        await query("DELETE FROM family_members WHERE id = 'case-m'");
      }
    }
    await query("UPDATE families SET member_count = (SELECT COUNT(*) FROM family_members WHERE family_id = ?) WHERE family_id = ?", [FAMILY1, FAMILY1]);
  });
});

describe("birthday wishes: anyone wishes today's birthdays; the family reads them; the super admin moderates", () => {
  const ids = [];
  let n = 0;
  const rid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const send = (body, opts = {}) =>
    api("sendBirthdayWish", [], opts).send({ recipientMemberId: "bd-wish", message: "Happy Birthday!", clientRequestId: rid(), ...body });
  test("public visitor and member wishes, kept by member id, private details never shown to the family", async () => {
    const [today] = await query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%m-%d') AS md");
    await query("INSERT INTO family_members (id, family_id, name, relationship, dob, status) VALUES ('bd-wish', ?, 'Wish Child', 'Daughter', ?, 'ACTIVE')", [
      FAMILY1,
      `2015-${today.md}`,
    ]);
    try {
      // Only someone on today's birthday list (by member id) can be wished.
      assertError(await send({ recipientMemberId: IDS.member2, senderName: "Amit" }), 400, /only on the day of the birthday/);
      assertError(await send({ recipientMemberId: "Wish Child", senderName: "Amit" }), 400, /only on the day of the birthday/);
      // A public visitor: name required; the IP address is stored, never returned.
      assertError(await send({ senderName: "" }), 400, "Please enter your name.");
      assertError(await send({ senderName: "Amit", message: "" }), 400, "Please write your message.");
      const request = rid();
      const visitor = await send(
        { senderName: " Amit  Sharma ", message: "Happy Birthday! Wishing you a wonderful year.", clientRequestId: request },
        { ip: "203.0.113.50" },
      );
      assert.equal(visitor.status, 201, JSON.stringify(visitor.body));
      assert.deepEqual([visitor.body.senderName, visitor.body.senderType, visitor.body.recipientName], ["Amit Sharma", "PUBLIC", "Wish Child"]);
      assert.equal("ipAddress" in visitor.body, false);
      ids.push(visitor.body.id);
      // A double click (same request id) returns the same wish.
      const again = await send(
        { senderName: "Amit Sharma", message: "Happy Birthday! Wishing you a wonderful year.", clientRequestId: request },
        { ip: "203.0.113.50" },
      );
      assert.deepEqual([again.status, again.body.id], [200, visitor.body.id]);
      const [stored] = await query("SELECT ip_address, sender_type, recipient_family_id FROM birthday_wishes WHERE id = ?", [visitor.body.id]);
      assert.deepEqual([stored.ip_address, stored.sender_type, stored.recipient_family_id], ["203.0.113.50", "PUBLIC", FAMILY1]);
      // A logged-in member: their account name, whatever is typed.
      const member = await send({ senderName: "Fake Name", message: "जन्मदिन की हार्दिक शुभकामनाएँ!" }, { token: TOKENS.other });
      assert.equal(member.status, 201, JSON.stringify(member.body));
      assert.equal(member.body.senderType, "MEMBER");
      assert.notEqual(member.body.senderName, "Fake Name");
      ids.push(member.body.id);
      // At most 3 per sender per birthday.
      for (const message of ["Two", "Three"]) assert.equal((await send({ message }, { token: TOKENS.other })).status, 201);
      assertError(await send({ message: "Four" }, { token: TOKENS.other }), 429, /already sent wishes/);

      // The birthday family sees them, newest first, names and messages only.
      assertError(await api("myBirthdayWishes"), 401, "Authentication required.");
      const mine = await api("myBirthdayWishes", [], { token: TOKENS.member });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.total, 4);
      assert.deepEqual(
        mine.body.members.map((m) => [m.memberId, m.total]),
        [["bd-wish", 4]],
      );
      assert.ok(mine.body.wishes.some((w) => w.senderName === "Amit Sharma" && w.senderType === "PUBLIC"));
      for (const key of ["ipAddress", "senderUserId", "senderMemberId", "senderFamilyId"]) assert.equal(key in mine.body.wishes[0], false);
      // Another family never sees them.
      assert.equal((await api("myBirthdayWishes", [], { token: TOKENS.other })).body.total, 0);

      // Super admin only: everything, with the visitor's IP; hide (audit log), show, delete (audit log).
      assertError(await api("birthdayWishes", [], { token: TOKENS.member }), 403, /.+/);
      const all = await api("birthdayWishes", ["?recipientMemberId=bd-wish&senderType=PUBLIC"], { token: TOKENS.admin });
      assert.deepEqual(
        all.body.map((w) => [w.senderName, w.ipAddress]),
        [["Amit Sharma", "203.0.113.50"]],
      );
      assertError(await api("moderateBirthdayWish", [visitor.body.id], { token: TOKENS.member }).send({ moderationStatus: "HIDDEN" }), 403, /.+/);
      const hidden = await api("moderateBirthdayWish", [visitor.body.id], { token: TOKENS.admin }).send({ moderationStatus: "HIDDEN", moderationNote: "spam" });
      assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
      assert.equal(hidden.body.moderationStatus, "HIDDEN");
      assert.equal((await api("myBirthdayWishes", [], { token: TOKENS.member })).body.total, 3);
      assert.equal(
        (await api("moderateBirthdayWish", [visitor.body.id], { token: TOKENS.admin }).send({ moderationStatus: "VISIBLE" })).body.moderationStatus,
        "VISIBLE",
      );
      assert.equal((await api("deleteBirthdayWish", [member.body.id], { token: TOKENS.admin })).status, 204);
      const [{ actions }] = await query(
        "SELECT GROUP_CONCAT(action ORDER BY created_at, action) AS actions FROM audit_logs WHERE resource LIKE 'birthday-wishes%' AND record_id IN (?, ?)",
        [visitor.body.id, member.body.id],
      );
      assert.deepEqual(actions.split(",").sort(), ["DELETE", "HIDE", "SHOW"]);
    } finally {
      await query("DELETE FROM birthday_wishes WHERE recipient_member_id = 'bd-wish'");
      await query("DELETE FROM family_members WHERE id = 'bd-wish'");
    }
  });
});

describe("birthday greetings: the Sangathan's email and SMS, texts edited by the super admin", () => {
  test("super admin only; texts saved and previewed; today's birthdays get one greeting per channel, to the head when the member has no contact", async () => {
    assertError(await api("greetingSettings", [], { token: TOKENS.member }), 403, /.+/);
    assertError(await api("greetingRun"), 401, "Authentication required.");
    const settings = (await api("greetingSettings", [], { token: TOKENS.admin })).body;
    assert.equal(settings.emailEnabled, true);
    assert.match(settings.emailSubject, /\{name\}/);
    assert.deepEqual(settings.placeholders, ["{name}", "{firstName}", "{sangathan}"]);
    assert.equal(settings.emailConfigured, false, "no SMTP in the test server");
    assert.equal(settings.smsChannel, null);
    assert.equal(settings.automatic, false, "the job is off outside the live server");

    assertError(await api("saveGreetingSettings", [], { token: TOKENS.admin }).send({ ...settings, sendHour: 30 }), 400, /sendHour/);
    const texts = { emailSubject: "Happy Birthday {name}!", emailBody: "Dear {firstName},\n\nBest wishes from {sangathan}.", smsText: "Happy Birthday {name}" };
    const saved = await api("saveGreetingSettings", [], { token: TOKENS.admin }).send({ ...texts, emailEnabled: true, smsEnabled: true, sendHour: 7 });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.emailSubject, saved.body.sendHour], ["Happy Birthday {name}!", 7]);
    const preview = (await api("greetingPreview", [], { token: TOKENS.admin }).send({ ...texts, name: "Neha <b>Patidar</b>" })).body;
    assert.equal(preview.subject, "Happy Birthday Neha <b>Patidar</b>!");
    assert.ok(preview.html.includes("Dear Neha"));
    assert.ok(preview.html.includes("https://npsindore.org/assets/logo-BlIkw541.png"), "the Sangathan's logo");
    assert.ok(!preview.html.includes("<b>Patidar"), "names are escaped in the email");
    assert.equal(preview.sms, "Happy Birthday Neha <b>Patidar</b>");
    const testMail = (await api("greetingTest", [], { token: TOKENS.admin }).send(texts)).body;
    assert.deepEqual([testMail.sent, testMail.detail], [false, "Email (SMTP) is not set up on the server."]);

    const [today] = await query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%m-%d') AS md");
    await query(
      `INSERT INTO family_members (id, family_id, name, relationship, dob, mobile, email, status) VALUES
        ('gr-own', ?, 'Greeting Own', 'Brother', ?, '9811112222', 'own@test.local', 'ACTIVE'),
        ('gr-child', ?, 'Greeting Child', 'Son', ?, NULL, NULL, 'PENDING'),
        ('gr-gone', ?, 'Greeting Gone', 'Son', ?, NULL, NULL, 'INACTIVE')`,
      [FAMILY1, `1990-${today.md}`, FAMILY1, `2016-${today.md}`, FAMILY1, `2000-${today.md}`],
    );
    try {
      const day = (await api("greetingDay", [], { token: TOKENS.admin })).body;
      const person = (id) => day.people.find((p) => p.memberId === id);
      assert.deepEqual([person("gr-own").email, person("gr-own").emailToHead, person("gr-own").mobile], ["own@test.local", false, "9811112222"]);
      assert.deepEqual([person("gr-child").name, person("gr-child").email, person("gr-child").emailToHead], ["Greeting Child", "member@test.local", true]);
      assert.equal(person("gr-child").mobile, "9200000001", "the family's contact number");
      assert.equal(person("gr-gone"), undefined, "an inactive member is not greeted");
      assert.equal(person("gr-own").emailStatus.status, "WAITING");

      const run = (await api("greetingRun", [], { token: TOKENS.admin })).body;
      assert.equal(run.due, true);
      const after = (await api("greetingDay", [], { token: TOKENS.admin })).body;
      const own = after.people.find((p) => p.memberId === "gr-own");
      assert.deepEqual([own.emailStatus.status, own.emailStatus.detail], ["SKIPPED", "Email (SMTP) is not set up on the server."]);
      assert.deepEqual([own.smsStatus.status, own.smsStatus.detail], ["SKIPPED", "SMS / WhatsApp is not set up on the server."]);
      const [{ n }] = await query("SELECT COUNT(*) AS n FROM birthday_greetings WHERE member_id IN ('gr-own', 'gr-child')");
      assert.equal(Number(n), 4, "one row per member and channel");
      await api("greetingRun", [], { token: TOKENS.admin });
      const [{ again }] = await query("SELECT COUNT(*) AS again FROM birthday_greetings WHERE member_id IN ('gr-own', 'gr-child')");
      assert.equal(Number(again), 4, "running again never sends twice");
      const [childEmail] = await query("SELECT recipient, sent_to_head FROM birthday_greetings WHERE member_id = 'gr-child' AND channel = 'EMAIL'");
      assert.deepEqual([childEmail.recipient, Number(childEmail.sent_to_head)], ["member@test.local", 1]);
    } finally {
      await query("DELETE FROM family_members WHERE id IN ('gr-own', 'gr-child', 'gr-gone')");
      await query("DELETE FROM birthday_greeting_settings");
    }
  });
});

describe("registration certificates: super admin lists, downloads, emails and shares; a token link serves the PDF", () => {
  test("certificates for approved families, PDF download, settings, email status, WhatsApp record, token link", async () => {
    assertError(await api("certificates", [], { token: TOKENS.member }), 403, /.+/);
    assertError(await api("certificatePdf", ["FAMILY", FAMILY1]), 401, "Authentication required.");
    const list = (await api("certificates", [], { token: TOKENS.admin })).body;
    const mine = list.find((row) => row.kind === "FAMILY" && row.number === FAMILY1);
    assert.ok(mine, JSON.stringify(list.slice(0, 2)));
    assert.equal(mine.email, "member@test.local");
    const pdf = await api("certificatePdf", ["FAMILY", FAMILY1], { token: TOKENS.admin })
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers["content-type"], "application/pdf");
    assert.ok(pdf.body.subarray(0, 5).toString() === "%PDF-");
    assertError(await api("certificatePdf", ["FAMILY", "NPSI-FAM-999999"], { token: TOKENS.admin }), 404, "No approved registration with this number.");

    const settings = (await api("certificateSettings", [], { token: TOKENS.admin })).body;
    assert.equal(settings.autoEmail, true);
    assert.equal(settings.signatoryTitle, "संयोजक");
    assert.equal(settings.whatsappSender, "+91 91798 56878", "certificates go out from the Sangathan's WhatsApp number");
    const saved = await api("saveCertificateSettings", [], { token: TOKENS.admin }).send({ ...settings, signatoryName: "Test Signatory", autoEmail: false });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.signatoryName, saved.body.autoEmail], ["Test Signatory", false]);
    const preview = await api("certificatePreview", [], { token: TOKENS.admin }).send({ ...settings, name: "Preview Name" });
    assert.equal(preview.status, 200);
    assert.equal(preview.headers["content-type"], "application/pdf");

    const emailed = (await api("certificateEmail", ["FAMILY", FAMILY1], { token: TOKENS.admin })).body;
    assert.deepEqual([emailed.sent, emailed.to, emailed.detail], [false, "member@test.local", "Email (SMTP) is not set up on the server."]);
    const api91 = (await api("certificateWhatsapp", ["FAMILY", FAMILY1], { token: TOKENS.admin }).send({})).body;
    assert.deepEqual([api91.sent, api91.detail], [false, "WhatsApp sending is not set up on the server."]);
    assert.equal((await api("certificateWhatsapp", ["FAMILY", FAMILY1], { token: TOKENS.admin }).send({ manual: true })).body.sent, true);
    const after = (await api("certificates", [], { token: TOKENS.admin })).body.find((row) => row.kind === "FAMILY" && row.number === FAMILY1);
    assert.equal(after.emailStatus, "SKIPPED");
    assert.ok(after.whatsappAt, "the manual WhatsApp share is recorded");

    const [cert] = await query("SELECT token FROM registration_certificates WHERE kind = 'FAMILY' AND record_id = ?", [FAMILY1]);
    assert.match(cert.token, /^[0-9a-f]{48}$/);
    assert.equal((await api("certificateFile", [cert.token])).status, 200, "the token link serves the PDF without a login");
    assert.equal((await api("certificateFile", ["0".repeat(48)])).status, 404);
    assert.equal((await api("certificateFile", ["not-a-token"])).status, 404);
    await query("DELETE FROM certificate_settings");
  });
});

describe("audit log: every deletion is recorded; only the super admin reads it", () => {
  test("a member deleting their family member is logged with who, what and a copy of the record", async () => {
    const added = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Audit  Kid",
      relationship: "Son",
      dob: "2015-01-02",
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal((await api("remove", ["FamilyMember", added.body.id], { token: TOKENS.member })).status, 204);
    const log = await api("auditLogs", [`?q=${added.body.id}`], { token: TOKENS.admin });
    assert.equal(log.status, 200, JSON.stringify(log.body));
    const [entry] = log.body.rows;
    assert.deepEqual(
      [entry.action, entry.resource, entry.recordId, entry.label, entry.actorUserId, entry.actorRole, entry.path],
      ["DELETE", "family-members", added.body.id, "Audit Kid", IDS.memberUser, "MEMBER", `/api/v1/family-members/${added.body.id}`],
    );
    assert.deepEqual([entry.snapshot.name, entry.snapshot.relationship, entry.snapshot.familyId], ["Audit Kid", "Son", FAMILY1]);
    assert.ok(log.body.resources.includes("family-members"));
  });
  test("admin deletions are logged as super admin; failed deletes and logouts are not", async () => {
    const note = await api("create", ["Notification"], { token: TOKENS.admin }).send({ title: "Audit note", message: "M", type: "Event" });
    assert.equal((await api("remove", ["Notification", note.body.id], { token: TOKENS.admin })).status, 204);
    const [entry] = (await api("auditLogs", [`?q=${note.body.id}`], { token: TOKENS.admin })).body.rows;
    assert.deepEqual([entry.resource, entry.label, entry.actorRole], ["notifications", "Audit note", "SUPER_ADMIN"]);
    const before = (await api("auditLogs", [], { token: TOKENS.admin })).body.total;
    assert.equal((await api("remove", ["FamilyMember", "fm-not-mine"], { token: TOKENS.other })).status >= 400, true);
    const filtered = await api("auditLogs", ["?resource=notifications&role=SUPER_ADMIN"], { token: TOKENS.admin });
    assert.ok(filtered.body.rows.every((row) => row.resource === "notifications" && row.actorRole === "SUPER_ADMIN"));
    assert.equal((await api("auditLogs", [], { token: TOKENS.admin })).body.total, before, "a refused delete is not logged");
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM audit_logs WHERE path LIKE '/api/v1/auth/%'");
    assert.equal(Number(n), 0, "logging out is not a deletion");
  });
  test("only the super admin can read it, and it can't be changed or deleted", async () => {
    assertError(await api("auditLogs"), 401, "Authentication required.");
    assertError(await api("auditLogs", [], { token: TOKENS.member }), 403, "Admin access required.");
    for (const method of ["DELETE", "PATCH", "POST", "PUT"])
      assert.equal((await call(method, "/api/v1/audit-logs", { token: TOKENS.admin })).status, 404, method);
  });
});

describe("home page: family heads carousel and today's birthdays (registered families, unless an admin hides one)", () => {
  const shownCount = async () => Number((await query("SELECT COUNT(*) AS n FROM families WHERE status = 'ACTIVE' AND show_on_home = 1"))[0].n);
  test("every registered family is shown by default; an admin hides or shows it, members can't", async () => {
    const heads = await api("homeFamilyHeads");
    assert.equal(heads.status, 200);
    assert.ok(heads.body.length >= 1, "a registered family is on the home page without any admin step");
    assert.equal(heads.body.length, await shownCount());
    const denied = await api("update", ["Family", IDS.family1], { token: TOKENS.member }).send({ showOnHome: false });
    assert.equal(denied.status, 403);
    const off = await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: false });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(off.body.showOnHome, false);
    assert.equal((await api("homeFamilyHeads")).body.length, heads.body.length - 1);
    const on = await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: true });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.showOnHome, true);
  });
  test("heads: name, village and photo only; birthdays: every member whose birthday is today (any age), no dates or ids", async () => {
    const [today] = await query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%m-%d') AS md");
    const adult = `1990-${today.md}`;
    const child = `${new Date().getFullYear() - 5}-${today.md}`;
    await query(
      `INSERT INTO family_members (id, family_id, name, relationship, dob, status) VALUES
        ('bd-adult', ?, 'Birthday Adult', 'Brother', ?, 'ACTIVE'), ('bd-child', ?, 'Birthday Child', 'Son', ?, 'ACTIVE'),
        ('bd-pending', ?, 'Birthday Pending', 'Daughter', ?, 'PENDING'), ('bd-gone', ?, 'Birthday Inactive', 'Son', ?, 'INACTIVE'),
        ('bd-copy', ?, 'Birthday  Child', 'Son', ?, 'PENDING'), ('bd-elsewhere', ?, 'birthday adult', 'Daughter-in-law', ?, 'ACTIVE')`,
      [FAMILY1, adult, FAMILY1, child, FAMILY1, child, FAMILY1, adult, FAMILY1, child, FAMILY2, adult],
    );
    try {
      const heads = await api("homeFamilyHeads");
      assert.equal(heads.status, 200);
      assert.equal(heads.body.length, await shownCount());
      assert.deepEqual(Object.keys(heads.body[0]).sort(), ["id", "name", "photoUrl", "place"]);
      const birthdays = (await api("homeBirthdays")).body;
      assert.deepEqual(
        birthdays.map((b) => b.name).filter((name) => name.startsWith("Birthday")),
        ["Birthday Adult", "Birthday Child", "Birthday Pending"],
        "every member whose birthday is today (a child, a member the family added) once each; not an inactive one",
      );
      assert.equal(birthdays.find((b) => b.name === "Birthday Child").id, "bd-child", "of two copies of one person, the active one is wished");
      assert.equal(birthdays.filter((b) => b.name.toLowerCase() === "birthday adult").length, 1, "the same person in two families is wished once");
      assert.deepEqual(Object.keys(birthdays[0]).sort(), ["id", "name", "photoUrl", "place"]);
      await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: false });
      assert.ok(!(await api("homeBirthdays")).body.some((b) => b.name === "Birthday Adult"), "a hidden family's birthdays are not shown");
      assert.equal((await api("homeFamilyHeads")).body.length, heads.body.length - 1);
    } finally {
      await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: true });
      await query("DELETE FROM family_members WHERE id IN ('bd-adult', 'bd-child', 'bd-pending', 'bd-gone', 'bd-copy', 'bd-elsewhere')");
      await query("UPDATE families SET member_count = (SELECT COUNT(*) FROM family_members WHERE family_id = ?) WHERE family_id = ?", [FAMILY1, FAMILY1]);
    }
  });
  test("Today Anniversary: a couple of one family with today's anniversary is one card (no dates); wishes carry the occasion", async () => {
    const [today] = await query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%m-%d') AS md");
    const date = `2001-${today.md}`;
    await query(
      `INSERT INTO family_members (id, family_id, name, relationship, dob, anniversary_date, status, created_at) VALUES
        ('an-husband', ?, 'Anniv Husband', 'Brother', '1975-01-01', ?, 'ACTIVE', '2026-01-01 00:00:00'),
        ('an-wife', ?, 'Anniv Wife', 'Sister-in-law', '1978-01-01', ?, 'ACTIVE', '2026-01-02 00:00:00'),
        ('an-gone', ?, 'Anniv Inactive', 'Son', '1990-01-01', ?, 'INACTIVE', '2026-01-03 00:00:00')`,
      [FAMILY1, date, FAMILY1, date, FAMILY1, date],
    );
    try {
      const list = await api("homeAnniversaries");
      assert.equal(list.status, 200);
      const card = list.body.find((row) => row.id === "an-husband");
      assert.ok(card, JSON.stringify(list.body));
      assert.deepEqual([card.name, card.names], ["Anniv Husband & Anniv Wife", ["Anniv Husband", "Anniv Wife"]]);
      assert.deepEqual(Object.keys(card).sort(), ["id", "name", "names", "partnerPhotoUrl", "photoUrl", "place"]);
      assert.ok(!list.body.some((row) => row.name.includes("Anniv Inactive")), "an inactive member is not wished");
      // A family adds or edits a member's anniversary: not in the future, not before the date of birth.
      const add = (body) =>
        api("create", ["FamilyMember"], { token: TOKENS.member }).send({
          familyId: FAMILY1,
          name: "Anniv Kid",
          relationship: "Brother",
          dob: "1990-01-02",
          ...body,
        });
      assertError(await add({ anniversaryDate: "2999-01-01" }), 400, "Enter a valid anniversary date (not in the future).");
      assertError(await add({ anniversaryDate: "1980-01-01" }), 400, "The anniversary date can't be before the date of birth.");
      const married = await add({ anniversaryDate: "2015-11-20", maritalStatus: "MARRIED" });
      assert.equal(married.status, 201, JSON.stringify(married.body));
      assert.equal(married.body.anniversaryDate, "2015-11-20");
      const cleared = await api("update", ["FamilyMember", married.body.id], { token: TOKENS.member }).send({ anniversaryDate: "" });
      assert.equal(cleared.body.anniversaryDate, null);
      assert.equal((await api("remove", ["FamilyMember", married.body.id], { token: TOKENS.member })).status, 204);
      const send = (body) =>
        api("sendBirthdayWish", []).send({
          recipientMemberId: "an-husband",
          message: "Happy Anniversary!",
          clientRequestId: crypto.randomUUID(),
          senderName: "Amit",
          ...body,
        });
      assertError(await send({}), 400, /only on the day of the birthday/);
      assertError(await send({ recipientMemberId: "an-wife", occasion: "ANNIVERSARY" }), 400, /only on the day of the anniversary/);
      assertError(await send({ occasion: "WEDDING" }), 400, /BIRTHDAY or ANNIVERSARY/);
      const sent = await send({ occasion: "ANNIVERSARY" });
      assert.equal(sent.status, 201, JSON.stringify(sent.body));
      assert.deepEqual([sent.body.occasion, sent.body.recipientName], ["ANNIVERSARY", "Anniv Husband & Anniv Wife"]);
      const admin = await api("birthdayWishes", ["?recipientMemberId=an-husband&occasion=ANNIVERSARY"], { token: TOKENS.admin });
      assert.deepEqual(
        admin.body.map((w) => [w.occasion, w.senderName]),
        [["ANNIVERSARY", "Amit"]],
      );
      const mine = await api("myBirthdayWishes", [], { token: TOKENS.member });
      assert.ok(mine.body.wishes.some((w) => w.occasion === "ANNIVERSARY" && w.recipientMemberId === "an-husband"));
      await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: false });
      assert.ok(!(await api("homeAnniversaries")).body.some((row) => row.id === "an-husband"), "a hidden family's couples are not shown");
    } finally {
      await api("update", ["Family", IDS.family1], { token: TOKENS.admin }).send({ showOnHome: true });
      await query("DELETE FROM birthday_wishes WHERE recipient_member_id IN ('an-husband', 'an-wife')");
      await query("DELETE FROM family_members WHERE id IN ('an-husband', 'an-wife', 'an-gone')");
      await query("UPDATE families SET member_count = (SELECT COUNT(*) FROM family_members WHERE family_id = ?) WHERE family_id = ?", [FAMILY1, FAMILY1]);
    }
  });
  test("the photo a family uploads for a member (Add / Edit Member) is the one on their birthday wishes", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      "base64",
    );
    const upload = async () => {
      const res = await api("upload", [], { token: TOKENS.member }).attach("file", png, { filename: "member.png", contentType: "image/png" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.fileUrl;
    };
    const [today] = await query("SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%m-%d') AS md");
    const first = await upload();
    const added = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Photo Birthday",
      relationship: "Sister",
      dob: `1992-${today.md}`,
      photoUrl: first,
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    try {
      assert.equal(added.body.photoUrl, first);
      const wish = async () => (await api("homeBirthdays")).body.find((b) => b.name === "Photo Birthday");
      assert.equal((await wish())?.photoUrl, first, "the uploaded photo is on today's birthday wishes");
      const second = await upload();
      const edited = await api("update", ["FamilyMember", added.body.id], { token: TOKENS.member }).send({ photoUrl: second });
      assert.equal(edited.status, 200, JSON.stringify(edited.body));
      assert.equal((await wish())?.photoUrl, second, "a changed photo replaces it");
      assertError(
        await api("update", ["FamilyMember", added.body.id], { token: TOKENS.member }).send({ photoUrl: "https://evil.example/x.png" }),
        400,
        "The photo must be an image uploaded to the portal.",
      );
      await api("update", ["FamilyMember", added.body.id], { token: TOKENS.member }).send({ photoUrl: "" });
      assert.equal((await wish())?.photoUrl, null, "removed: initials instead");
    } finally {
      assert.equal((await api("remove", ["FamilyMember", added.body.id], { token: TOKENS.member })).status, 204);
    }
  });
});

describe("Blood Help Network: donors, requests, matching, confirmation and admin verification", () => {
  const request = {
    patientName: "Suresh Patidar",
    bloodGroup: "B+",
    units: 2,
    hospital: "Aurobindo Hospital",
    city: "Indore",
    contactName: "Amit Patidar",
    contactPhone: "+91 98260 12345",
  };
  const state = {};
  test("summary is public; everything else needs a registered member", async () => {
    const summary = await api("bloodSummary");
    assert.equal(summary.status, 200);
    assert.deepEqual(Object.keys(summary.body).sort(), ["donors", "fulfilled", "requests"]);
    assertError(await api("bloodProfile"), 401, "Authentication required.");
    assertError(await api("bloodProfile", [], { token: TOKENS.noFamily }), 403, "BLOOD_MEMBERS_ONLY");
    assertError(await api("bloodCreate", [], { token: TOKENS.noFamily }).send(request), 403, "BLOOD_MEMBERS_ONLY");
  });
  test("become a donor: name, mobile and city start from the account, can be edited, and are saved with the donor", async () => {
    const profile = await api("bloodProfile", [], { token: TOKENS.other });
    assert.equal(profile.status, 200, JSON.stringify(profile.body));
    assert.deepEqual([profile.body.mobile, profile.body.donor, profile.body.gapDays], ["9100000003", null, 90]);
    const contact = { name: "  Ravi   Donor ", mobile: "+91 98260 55555", city: "Vijay Nagar, Indore" };
    assertError(await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, name: "", bloodGroup: "O-" }), 400, "Name is required.");
    assertError(await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, city: " ", bloodGroup: "O-" }), 400, "City / Address is required.");
    assertError(
      await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, mobile: "12345", bloodGroup: "O-" }),
      400,
      "Enter a valid 10-digit mobile number.",
    );
    assertError(await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, bloodGroup: "Z+" }), 400, /bloodGroup must be one of/);
    assertError(
      await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, bloodGroup: "O-", lastDonationDate: "2999-01-01" }),
      400,
      "Last donation date can't be in the future.",
    );
    const donor = await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, bloodGroup: "O-", lastDonationDate: "2024-04-15" });
    assert.equal(donor.status, 200, JSON.stringify(donor.body));
    assert.deepEqual(
      [donor.body.bloodGroup, donor.body.lastDonationDate, donor.body.nextEligibleDate, donor.body.available],
      ["O-", "2024-04-15", "2024-07-14", true],
    );
    state.donorId = donor.body.id;
    const saved = (await api("bloodProfile", [], { token: TOKENS.other })).body;
    assert.deepEqual([saved.name, saved.mobile, saved.city], ["Ravi Donor", "9826055555", "Vijay Nagar, Indore"], "the form shows what was saved");
    const again = await api("bloodDonor", [], { token: TOKENS.other }).send({ ...contact, bloodGroup: "O-", lastDonationDate: "2024-04-15" });
    assert.equal(again.body.id, state.donorId, "one donor row per member, updated in place");
  });
  test("request blood: validation, then the request with matching donors (no donor number or WhatsApp link)", async () => {
    assertError(await api("bloodCreate", [], { token: TOKENS.member }).send({ ...request, units: 0 }), 400, "At least 1 unit is required.");
    assertError(
      await api("bloodCreate", [], { token: TOKENS.member }).send({ ...request, contactPhone: "123" }),
      400,
      "Enter a valid 10-digit mobile number for the contact person.",
    );
    assertError(await api("bloodCreate", [], { token: TOKENS.member }).send({ ...request, patientName: "" }), 400, "Patient name is required.");
    const res = await api("bloodCreate", [], { token: TOKENS.member }).send(request);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.request.reference, /^BR-[0-9A-F]{8}$/);
    assert.deepEqual([res.body.request.status, res.body.request.mine, res.body.request.contactPhone], ["IN_PROGRESS", true, "9826012345"]);
    const [suggested] = res.body.suggestions;
    assert.deepEqual([suggested.donorId, suggested.bloodGroup, suggested.lastDonationDate], [state.donorId, "O-", "2024-04-15"]);
    assert.equal(suggested.name, "Ravi Donor");
    assert.ok(!("mobile" in suggested) && !("phone" in suggested) && !("whatsapp" in suggested), "a donor's number never goes to the requester");
    assert.ok(!JSON.stringify(res.body.suggestions).includes("9826055555"));
    state.requestId = res.body.request.id;
    const own = await api("bloodSuggestions", [state.requestId], { token: TOKENS.other });
    assertError(own, 404, "Blood request not found.");
  });
  test("send to selected donors: in-app notifications to suggested donors only", async () => {
    assertError(
      await api("bloodNotify", [state.requestId], { token: TOKENS.member }).send({ donorIds: ["not-a-donor"] }),
      400,
      "Select at least one suggested donor.",
    );
    const sent = await api("bloodNotify", [state.requestId], { token: TOKENS.member }).send({ donorIds: [state.donorId, state.donorId] });
    assert.deepEqual([sent.status, sent.body], [200, { sent: 1, skipped: 0 }]);
    assertError(
      await api("bloodNotify", [state.requestId], { token: TOKENS.member }).send({ donorIds: [state.donorId] }),
      409,
      "This request was already sent to the selected donors.",
    );
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND title = 'Blood needed: B+'", [IDS.otherUser]);
    assert.equal(Number(n), 1, "a donor is sent a request once");
    const [note] = await query("SELECT title, message FROM notifications WHERE recipient_user_id = ? AND title = 'Blood needed: B+'", [IDS.otherUser]);
    assert.match(note.message, /Suresh Patidar needs 2 unit\(s\) of B\+ blood at Aurobindo Hospital, Indore/);
  });
  test("my requests vs community requests: counts, filters, contact only while in progress", async () => {
    const mine = await api("bloodRequests", ["?scope=mine"], { token: TOKENS.member });
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.deepEqual([mine.body.total, mine.body.counts.mine, mine.body.rows[0].id], [1, 1, state.requestId]);
    const community = await api("bloodRequests", ["?scope=community&bloodGroup=B%2B&city=Indore&q=aurobindo"], { token: TOKENS.other });
    assert.deepEqual([community.body.total, community.body.counts.community, community.body.cities], [1, 1, ["Indore"]]);
    const row = community.body.rows[0];
    assert.equal(row.contactPhone, "9826012345", "the contact person's number is shown while blood is needed (same as in the WhatsApp link)");
    assert.match(row.whatsapp, /^https:\/\/wa\.me\/919826012345\?text=/);
    assert.equal((await api("bloodRequests", ["?scope=community&status=COMPLETED"], { token: TOKENS.other })).body.total, 0);
    assert.equal((await api("bloodRequests", ["?scope=community&sort=sideways"], { token: TOKENS.other })).status, 400);
    const recent = await api("bloodRecent", [], { token: TOKENS.other });
    assert.ok(recent.body.some((r) => r.id === state.requestId));
  });
  test("follow-up: asked after 2 days; No keeps it in progress; Yes completes it once", async () => {
    await query("UPDATE blood_requests SET created_at = DATE_SUB(NOW(), INTERVAL 3 DAY) WHERE id = ?", [state.requestId]);
    const asked = await api("bloodConfirmations", [], { token: TOKENS.member });
    assert.deepEqual(
      asked.body.map((r) => r.id),
      [state.requestId],
    );
    assertError(await api("bloodConfirm", [state.requestId], { token: TOKENS.other }).send({ received: true }), 404, "Blood request not found.");
    const no = await api("bloodConfirm", [state.requestId], { token: TOKENS.member }).send({ received: false });
    assert.equal(no.body.status, "IN_PROGRESS");
    assert.deepEqual((await api("bloodConfirmations", [], { token: TOKENS.member })).body, [], "not asked again right away");
    const yes = await api("bloodConfirm", [state.requestId], { token: TOKENS.member }).send({ received: true });
    assert.deepEqual([yes.body.status, yes.body.completionSource], ["COMPLETED", "REQUESTER"]);
    const community = await api("bloodRequests", ["?scope=community"], { token: TOKENS.other });
    assert.equal(community.body.rows.find((r) => r.id === state.requestId).whatsapp, null, "no contact once completed");
    assert.equal((await api("bloodSummary")).body.fulfilled >= 1, true);
  });
  test("admin: sees requester and audit trail, sets In Progress / Completed, members can't", async () => {
    assertError(await api("bloodAdminRequests", [], { token: TOKENS.member }), 403, "Admin access required.");
    const list = await api("bloodAdminRequests", [], { token: TOKENS.admin });
    const row = list.body.find((r) => r.id === state.requestId);
    assert.deepEqual(
      [row.requester.phone, row.contactPhone, row.history.map((h) => h.source)],
      ["9100000002", "9826012345", ["CREATED", "NOTIFIED", "REQUESTER", "REQUESTER"]],
    );
    assertError(
      await api("bloodAdminStatus", [state.requestId], { token: TOKENS.admin }).send({ status: "DONE" }),
      400,
      "status must be one of the following values: IN_PROGRESS, COMPLETED",
    );
    const reopened = await api("bloodAdminStatus", [state.requestId], { token: TOKENS.admin }).send({
      status: "IN_PROGRESS",
      note: "Called: still needs 1 unit",
    });
    assert.deepEqual([reopened.body.status, reopened.body.completionSource], ["IN_PROGRESS", null]);
    const verified = await api("bloodAdminStatus", [state.requestId], { token: TOKENS.admin }).send({ status: "COMPLETED", note: "Verified on call" });
    assert.deepEqual([verified.body.status, verified.body.completionSource, verified.body.history.at(-1).source], ["COMPLETED", "ADMIN", "ADMIN"]);
    const [note] = await query("SELECT title FROM notifications WHERE recipient_user_id = ? AND title = 'Blood request completed'", [IDS.memberUser]);
    assert.ok(note);
  });
  test("a member can have at most 3 requests in progress", async () => {
    const extra = { patientName: "Limit Check", bloodGroup: "A+", units: 1, hospital: "H", city: "Indore", contactName: "C", contactPhone: "9826012345" };
    await query("DELETE FROM community_alerts WHERE kind = 'BLOOD_REQUEST'"); // the 24-hour alert limit is tested below
    for (let i = 0; i < 3; i += 1) assert.equal((await api("bloodCreate", [], { token: TOKENS.member }).send(extra)).status, 201);
    assertError(
      await api("bloodCreate", [], { token: TOKENS.member }).send(extra),
      409,
      "You already have 3 blood requests in progress. Confirm one as received before adding another.",
    );
    await query("DELETE FROM blood_requests WHERE patient_name = 'Limit Check'");
  });
});

describe("Blood requirement alerts, blood donation certificates and Travel Help (owner, 2026-12-30)", () => {
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const plusDays = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const state = {};
  const need = {
    patientName: "Alert Patient",
    bloodGroup: "AB-",
    units: 2,
    hospital: "MY Hospital",
    city: "Khargone",
    contactName: "Contact Person",
    contactPhone: "9826011111",
    component: "PLATELETS",
    urgency: "EMERGENCY",
    neededBy: plusDays(1),
    notes: "Ward 4, bed 12",
  };
  test("blood requirement: new fields saved, and the alert to family heads + donors is recorded (DRY_RUN: sending off)", async () => {
    await query("DELETE FROM community_alerts");
    await query("UPDATE blood_requests SET status = 'COMPLETED' WHERE user_id = ?", [IDS.memberUser]);
    assertError(await api("bloodCreate", [], { token: TOKENS.member }).send({ ...need, component: "BONE" }), 400, /Blood component must be one of/);
    assertError(await api("bloodCreate", [], { token: TOKENS.member }).send({ ...need, neededBy: plusDays(-1) }), 400, /Needed by" must be a date from today/);
    const res = await api("bloodCreate", [], { token: TOKENS.member }).send(need);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const r = res.body.request;
    assert.deepEqual([r.component, r.urgency, r.neededBy, r.notes], ["PLATELETS", "EMERGENCY", plusDays(1), "Ward 4, bed 12"]);
    assert.equal(res.body.alert.mode, "DRY_RUN");
    assert.ok(res.body.alert.recipients >= 1, JSON.stringify(res.body.alert));
    const [row] = await query("SELECT kind, source_ref, mode, status, recipients, emails_sent FROM community_alerts WHERE source_id = ?", [r.id]);
    assert.deepEqual([row.kind, row.source_ref, row.mode, row.status, Number(row.emails_sent)], ["BLOOD_REQUEST", r.reference, "DRY_RUN", "DONE", 0]);
    assert.equal(Number(row.recipients), res.body.alert.recipients);
    state.bloodRequestId = r.id;
  });
  test("at most 3 blood requirement alerts per member in 24 hours", async () => {
    await query("UPDATE blood_requests SET status = 'COMPLETED' WHERE user_id = ?", [IDS.memberUser]);
    for (let i = 0; i < 2; i += 1) assert.equal((await api("bloodCreate", [], { token: TOKENS.member }).send(need)).status, 201);
    await query("UPDATE blood_requests SET status = 'COMPLETED' WHERE user_id = ?", [IDS.memberUser]);
    assertError(await api("bloodCreate", [], { token: TOKENS.member }).send(need), 429, /at most 3 requests in 24 hours/);
  });
  test("admin sees the alert log (counts only); members can't", async () => {
    assertError(await api("communityAlerts", [], { token: TOKENS.member }), 403, /./);
    const list = await api("communityAlerts", ["?kind=BLOOD_REQUEST"], { token: TOKENS.admin });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.enabled, false);
    assert.equal(list.body.alerts.length, 3);
    assert.ok(!JSON.stringify(list.body).includes("@"), "no contacts in the log");
  });

  const donation = {
    donorName: "Ravi Donor",
    mobile: "9826055555",
    email: "ravi.donor@example.com",
    bloodGroup: "O-",
    donatedOn: today,
    place: "MY Hospital Blood Bank",
    city: "Indore",
    units: 1,
    postalAddress: "12, Vijay Nagar, Indore",
    pincode: "452010",
  };
  test("blood donation: members only; the form starts from the member's records", async () => {
    assertError(await api("bloodDonationsMine"), 401, "Authentication required.");
    assertError(await api("bloodDonationsMine", [], { token: TOKENS.noFamily }), 403, "BLOOD_MEMBERS_ONLY");
    assertError(await api("bloodDonationReport", [], { token: TOKENS.noFamily }).send(donation), 403, "BLOOD_MEMBERS_ONLY");
    const mine = await api("bloodDonationsMine", [], { token: TOKENS.other });
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.deepEqual([mine.body.profile.bloodGroup, mine.body.profile.mobile, mine.body.donations], ["O-", "9826055555", []]);
  });
  test("report a donation: validation, PENDING, one per date", async () => {
    assertError(
      await api("bloodDonationReport", [], { token: TOKENS.other }).send({ ...donation, donatedOn: plusDays(1) }),
      400,
      /today or within the last 180 days/,
    );
    assertError(await api("bloodDonationReport", [], { token: TOKENS.other }).send({ ...donation, pincode: "12" }), 400, "Enter a valid 6-digit pincode.");
    assertError(await api("bloodDonationReport", [], { token: TOKENS.other }).send({ ...donation, postalAddress: "" }), 400, /Postal address is required/);
    const res = await api("bloodDonationReport", [], { token: TOKENS.other }).send({ ...donation, bloodRequestId: state.bloodRequestId });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.reference, /^BD-[0-9A-F]{8}$/);
    assert.deepEqual(
      [res.body.status, res.body.certificateNo, res.body.courierStatus, res.body.bloodRequestId],
      ["PENDING", null, "NOT_SENT", state.bloodRequestId],
    );
    assert.ok(!("userId" in res.body));
    state.donationId = res.body.id;
    assertError(await api("bloodDonationReport", [], { token: TOKENS.other }).send(donation), 409, "You have already reported a donation on this date.");
    assertError(await api("bloodDonationCertificate", [state.donationId], { token: TOKENS.other }), 409, /once the donation is confirmed/);
    assertError(
      await api("bloodDonationCourier", [state.donationId], { token: TOKENS.admin }).send({ courierStatus: "PRINTED" }),
      409,
      /once the donation is confirmed/,
    );
  });
  test("admin: list, reject needs a reason, confirm gives BDC-<year>-0001 and moves the donor's last donation date", async () => {
    assertError(await api("bloodDonations", [], { token: TOKENS.member }), 403, /./);
    const list = await api("bloodDonations", ["?status=PENDING"], { token: TOKENS.admin });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual([list.body.donations.length, list.body.counts.PENDING, list.body.emailConfigured], [1, 1, false]);
    assertError(
      await api("bloodDonationReview", [state.donationId], { token: TOKENS.admin }).send({ decision: "REJECTED" }),
      400,
      "Write a reason when rejecting a donation.",
    );
    const ok = await api("bloodDonationReview", [state.donationId], { token: TOKENS.admin }).send({ decision: "CONFIRMED", remarks: "Blood bank slip seen" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.donation.status, "CONFIRMED");
    assert.equal(ok.body.donation.certificateNo, `BDC-${today.slice(0, 4)}-0001`);
    assert.deepEqual([ok.body.email.sent, ok.body.email.detail], [false, "Email (SMTP) is not set up on the server."]);
    const [donor] = await query("SELECT DATE_FORMAT(last_donation_date, '%Y-%m-%d') AS d FROM blood_donors WHERE user_id = ?", [IDS.otherUser]);
    assert.equal(donor.d, today);
    assertError(
      await api("bloodDonationReview", [state.donationId], { token: TOKENS.admin }).send({ decision: "REJECTED", remarks: "x" }),
      409,
      /can't be rejected/,
    );
  });
  test("certificate: the donor and the admin get the PDF, nobody else; the WhatsApp link works by token", async () => {
    const own = await api("bloodDonationCertificate", [state.donationId], { token: TOKENS.other }).buffer(true);
    assert.equal(own.status, 200);
    assert.match(own.headers["content-type"], /application\/pdf/);
    assert.match(own.headers["content-disposition"], new RegExp(`NPSI-Blood-Donation-Certificate-BDC-${today.slice(0, 4)}-0001.pdf`));
    assert.equal((await api("bloodDonationCertificate", [state.donationId], { token: TOKENS.admin })).status, 200);
    assertError(await api("bloodDonationCertificate", [state.donationId], { token: TOKENS.member }), 404, "Blood donation not found.");
    const [{ cert_token: token }] = await query("SELECT cert_token FROM blood_donations WHERE id = ?", [state.donationId]);
    assert.equal((await api("bloodDonationFile", [token])).status, 200);
    assert.equal((await api("bloodDonationFile", ["0".repeat(48)])).status, 404);
    const mail = await api("bloodDonationCertificateEmail", [state.donationId], { token: TOKENS.admin });
    assert.deepEqual([mail.status, mail.body.sent, mail.body.to], [200, false, "ravi.donor@example.com"]);
    const wa = await api("bloodDonationCertificateWhatsapp", [state.donationId], { token: TOKENS.admin }).send({ manual: true });
    assert.deepEqual(wa.body, { sent: true, detail: null });
  });
  test("courier: printed → dispatched (courier, tracking) → delivered, with dates", async () => {
    assertError(await api("bloodDonationCourier", [state.donationId], { token: TOKENS.admin }).send({ courierStatus: "LOST" }), 400, /./);
    const sent = await api("bloodDonationCourier", [state.donationId], { token: TOKENS.admin }).send({
      courierStatus: "DISPATCHED",
      courierName: "India Post",
      trackingNumber: "EM123456789IN",
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(
      [sent.body.courierStatus, sent.body.courierName, sent.body.trackingNumber, Boolean(sent.body.dispatchedAt)],
      ["DISPATCHED", "India Post", "EM123456789IN", true],
    );
    const done = await api("bloodDonationCourier", [state.donationId], { token: TOKENS.admin }).send({ courierStatus: "DELIVERED" });
    assert.deepEqual([done.body.courierStatus, done.body.trackingNumber, Boolean(done.body.deliveredAt)], ["DELIVERED", "EM123456789IN", true]);
    const mine = await api("bloodDonationsMine", [], { token: TOKENS.other });
    assert.deepEqual([mine.body.donations[0].certificateNo, mine.body.donations[0].courierStatus], [`BDC-${today.slice(0, 4)}-0001`, "DELIVERED"]);
  });

  const trip = {
    name: "Subhash Patidar",
    phone: "9826022222",
    travelDate: plusDays(3),
    travelTime: "07:30",
    fromPlace: "Indore",
    toPlace: "Ghughari",
    pickupArea: "Vijay Nagar",
    persons: 2,
  };
  test("Travel Help: members only; validation; the request goes to every family head (DRY_RUN)", async () => {
    assertError(await api("travelCreate"), 401, "Authentication required.");
    assertError(await api("travelCreate", [], { token: TOKENS.noFamily }).send(trip), 403, "TRAVEL_MEMBERS_ONLY");
    assertError(await api("travelCreate", [], { token: TOKENS.member }).send({ ...trip, travelDate: plusDays(-1) }), 400, /Travel date must be from today/);
    assertError(await api("travelCreate", [], { token: TOKENS.member }).send({ ...trip, toPlace: "indore" }), 400, "From and To can't be the same place.");
    assertError(await api("travelCreate", [], { token: TOKENS.member }).send({ ...trip, pickupArea: "" }), 400, "Pickup location is required.");
    assertError(await api("travelCreate", [], { token: TOKENS.member }).send({ ...trip, travelTime: "7.30" }), 400, "Time must be HH:MM.");
    const res = await api("travelCreate", [], { token: TOKENS.member }).send(trip);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.request.reference, /^TR-[0-9A-F]{8}$/);
    assert.deepEqual(
      [res.body.request.status, res.body.request.travelDate, res.body.request.persons, res.body.alert.mode],
      ["OPEN", plusDays(3), 2, "DRY_RUN"],
    );
    state.tripId = res.body.request.id;
    const [row] = await query("SELECT kind, recipients FROM community_alerts WHERE source_id = ?", [state.tripId]);
    assert.equal(row.kind, "TRAVEL_REQUEST");
    assert.equal(Number(row.recipients), res.body.alert.recipients);
  });
  test("Travel Help: my requests, close my own only, admin list", async () => {
    const mine = await api("travelMine", [], { token: TOKENS.member });
    assert.deepEqual([mine.status, mine.body.requests[0].id], [200, state.tripId]);
    assertError(await api("travelStatus", [state.tripId], { token: TOKENS.other }).send({ status: "CLOSED" }), 404, "Travel request not found.");
    assertError(
      await api("travelStatus", [state.tripId], { token: TOKENS.member }).send({ status: "OPEN" }),
      400,
      /must be one of the following values: CLOSED, CANCELLED/,
    );
    const closed = await api("travelStatus", [state.tripId], { token: TOKENS.member }).send({ status: "CLOSED" });
    assert.deepEqual([closed.status, closed.body.status], [200, "CLOSED"]);
    assertError(await api("travelStatus", [state.tripId], { token: TOKENS.member }).send({ status: "CANCELLED" }), 409, /already closed/);
    assertError(await api("travelList", [], { token: TOKENS.member }), 403, /./);
    const all = await api("travelList", ["?status=CLOSED"], { token: TOKENS.admin });
    assert.deepEqual([all.status, all.body.requests.map((r) => r.id)], [200, [state.tripId]]);
  });
});

describe("reviews (end to end, last: they create families and move members)", () => {
  test("family application: admin only; remarks needed to reject; approval creates the family and members and notifies them", async () => {
    assertError(await api("review", ["Application", IDS.application]).send({ decision: "APPROVED" }), 401, "Authentication required.");
    assertError(await api("review", ["Application", IDS.application], { token: TOKENS.member }).send({ decision: "APPROVED" }), 403, "Admin access required.");
    assertError(
      await api("review", ["Application", IDS.application], { token: TOKENS.admin }).send({ decision: "MAYBE" }),
      400,
      "Decision must be APPROVED, REJECTED or CORRECTION_REQUIRED.",
    );
    assertError(
      await api("review", ["Application", IDS.application], { token: TOKENS.admin }).send({ decision: "REJECTED" }),
      400,
      "Remarks are required to reject or ask for a correction.",
    );
    assertError(await api("review", ["Application", "missing"], { token: TOKENS.admin }).send({ decision: "APPROVED" }), 404, "Application not found.");
    // The applicant ticked "I want to become a blood donor": on approval they join the donor list, name and mobile only.
    await query(
      "INSERT INTO users (id, email, full_name, role, is_verified, status) VALUES ('u-applicant', 'applicant@test.local', 'Applicant', 'user', 1, 'active')",
    );
    await query("UPDATE applications SET user_id = 'u-applicant', blood_group = 'A+', become_donor = 1 WHERE id = ?", [IDS.application]);
    const res = await api("review", ["Application", IDS.application], { token: TOKENS.admin }).send({ decision: "APPROVED" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { application, family, members } = res.body;
    assert.deepEqual([application.status, application.resultingFamilyId], ["APPROVED", family.familyId]);
    const [donor] = await query("SELECT blood_group, name, mobile, city, available FROM blood_donors WHERE user_id = 'u-applicant'");
    assert.deepEqual([donor?.blood_group, donor?.name, donor?.mobile, donor?.city, Number(donor?.available)], ["A+", "Applicant", "9400000001", null, 1]);
    assert.deepEqual([family.status, family.headName, family.memberCount, family.applicationId], ["ACTIVE", "Applicant", 1, "NPSI-APP-2026-000001"]);
    assert.deepEqual(
      members.map((m) => [m.name, m.familyId, m.status]),
      [["A", family.familyId, "ACTIVE"]],
    );
    const familyNumber = family.familyId.slice(-6);
    assert.equal(members[0].membershipId, `NPSI-MEB-${familyNumber}01`, "the family's first member id: family number + 01");
    const listed = (await api("list", ["Family", `?familyId=${family.familyId}`], { token: TOKENS.admin })).body;
    assert.equal(listed.length, 1);
    const notice = (await api("list", ["Notification", "?limit=500"], { token: TOKENS.admin })).body.find((n) => n.recipientFamilyId === family.familyId);
    assert.equal(notice?.type, "Approval");
    assertError(
      await api("review", ["Application", IDS.application], { token: TOKENS.admin }).send({ decision: "APPROVED" }),
      409,
      "This application has already been approved.",
    );
  });
  test("student application: correction, then approval creates the student record", async () => {
    const created = await api("create", ["StudentApplication"]).send({
      studentName: "Review Kid",
      mobile: "9876500077",
      email: "reviewkid@test.local",
      gender: "Male",
      fatherName: "Dad",
      academicYear: "2026",
    });
    assert.equal(created.status, 201);
    const corrected = await api("review", ["StudentApplication", created.body.id], { token: TOKENS.admin }).send({
      decision: "CORRECTION_REQUIRED",
      remarks: "Add photo",
      lang: "hi",
    });
    assert.deepEqual([corrected.body.application.status, corrected.body.student], ["CORRECTION_REQUIRED", null]);
    // The public form records a PENDING ₹100 fee (like the family form): approval waits until an admin verifies it.
    const listed = (await api("list", ["StudentApplication", "?limit=500"], { token: TOKENS.admin })).body.find((a) => a.id === created.body.id);
    assert.deepEqual([listed.payment.amount, listed.payment.status, listed.payment.hasScreenshot, listed.payment.utr], [100, "PENDING", false, null]);
    assertError(
      await api("review", ["StudentApplication", created.body.id], { token: TOKENS.admin }).send({ decision: "APPROVED" }),
      409,
      "Verify the registration payment before approving this application.",
    );
    const fee = (await api("registrationPayments", ["?limit=500"], { token: TOKENS.admin })).body.find((row) => row.referenceId === created.body.applicationId);
    assert.deepEqual([fee.type, fee.amount, fee.paymentStatus, fee.applicant.type], ["Student Registration", 100, "PENDING", "STUDENT"]);
    const verified = await api("reviewRegistrationPayment", [listed.payment.id], { token: TOKENS.admin }).send({ decision: "VERIFIED" });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    // "I want to become a blood donor" ticked with a blood group: the student joins the Blood Donor list when approved
    // (name and mobile only). Without the tick nobody is added.
    await query("UPDATE student_applications SET user_id = ?, blood_group = 'A-', become_donor = 1 WHERE id = ?", [IDS.noFamilyUser, created.body.id]);
    const approved = await api("review", ["StudentApplication", created.body.id], { token: TOKENS.admin }).send({ decision: "APPROVED" });
    try {
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      assert.match(approved.body.student.studentId, /^NPSI-STU-\d{6}$/);
      assert.deepEqual([approved.body.student.status, approved.body.application.resultingStudentId], ["ACTIVE", approved.body.student.studentId]);
      assert.equal(approved.body.application.bloodGroup, "A-");
      const donors = await query("SELECT blood_group, available, name, mobile FROM blood_donors WHERE user_id = ?", [IDS.noFamilyUser]);
      assert.deepEqual(
        donors.map((d) => [d.blood_group, Number(d.available), d.name, d.mobile]),
        [["A-", 1, "Review Kid", "9876500077"]],
      );
    } finally {
      // Back to a user with no student record and no donor entry for the other suites.
      await query("DELETE FROM blood_donors WHERE user_id = ?", [IDS.noFamilyUser]);
      await query("UPDATE students SET user_id = NULL WHERE user_id = ?", [IDS.noFamilyUser]);
      await query("UPDATE student_applications SET user_id = NULL WHERE id = ?", [created.body.id]);
    }
  });
  test("transfer: member request notifies the target family; approval moves the member and updates both counts", async () => {
    const request = await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
      requestType: "family_to_family",
      sourceFamilyId: FAMILY1,
      sourceMembershipId: "NPSI-MEB-00000101",
      targetFamilyId: FAMILY2,
      reason: "Moving",
    });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    const targetNotice = (await api("list", ["Notification", "?limit=500"], { token: TOKENS.admin })).body.find(
      (n) => n.recipientFamilyId === FAMILY2 && n.message.includes(request.body.requestId),
    );
    assert.equal(targetNotice?.title, "New Transfer Request");
    assertError(
      await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
        requestType: "family_to_family",
        sourceMembershipId: "NPSI-MEB-00000101",
        targetFamilyId: "NPSI-FAM-999999",
      }),
      404,
      "Target family not found.",
    );
    const before = (await api("list", ["Family", `?familyId=${FAMILY2}`], { token: TOKENS.admin })).body[0].memberCount ?? 0;
    const approved = await api("review", ["TransferRequest", request.body.id], { token: TOKENS.admin }).send({ decision: "APPROVED", remarks: "ok" });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.deepEqual(
      [approved.body.status, approved.body.oldFamilyId, approved.body.newFamilyId, approved.body.approvedById],
      ["APPROVED", FAMILY1, FAMILY2, IDS.adminUser],
    );
    const moved = (await api("list", ["FamilyMember", `?familyId=${FAMILY2}`], { token: TOKENS.admin })).body.find((m) => m.id === IDS.member1);
    assert.ok(moved, "member now in the target family");
    assert.match(moved.membershipId, /^NPSI-MEB-000002\d{2}$/, "a moved member gets the new family's next member id");
    assert.equal(approved.body.resultingMembershipId, moved.membershipId);
    assert.equal((await api("list", ["Family", `?familyId=${FAMILY2}`], { token: TOKENS.admin })).body[0].memberCount, before + 1);
    assertError(
      await api("review", ["TransferRequest", request.body.id], { token: TOKENS.admin }).send({ decision: "APPROVED" }),
      409,
      "This transfer request has already been approved.",
    );
  });
});

describe("events: deleting one with registrations", () => {
  test("is refused (409) while registrations exist", async () => {
    assertError(
      await api("remove", ["Event", IDS.event], { token: TOKENS.admin }),
      409,
      "This event has registrations, so it can't be deleted. Archive it instead.",
    );
    const [row] = await query("SELECT COUNT(*) AS n FROM events WHERE id = ?", [IDS.event]);
    assert.equal(row.n, 1);
  });
});

describe("drafts stay private", () => {
  test("visitors and members see published events and active announcements; admins see all", async () => {
    const draft = (await api("create", ["Event"], { token: TOKENS.admin }).send({ title: "Draft Event", date: "2026-12-05", venue: "Hall", status: "DRAFT" }))
      .body;
    const archived = (await api("create", ["Announcement"], { token: TOKENS.admin }).send({ title: "Old", body: "News", status: "Archived" })).body;
    for (const [entity, id] of [
      ["Event", draft.id],
      ["Announcement", archived.id],
    ]) {
      const ids = async (token) => (await api("list", [entity, "?limit=500"], { token })).body.map((row) => row.id);
      assert.equal((await ids()).includes(id), false, `${entity}: hidden from visitors`);
      assert.equal((await ids(TOKENS.member)).includes(id), false, `${entity}: hidden from members`);
      assert.equal((await ids(TOKENS.admin)).includes(id), true, `${entity}: shown to admins`);
    }
    assert.ok((await api("list", ["Event"])).body.every((event) => event.status === "PUBLISHED"));
    // Members can't register for an event they can't see. (Its own family member: earlier transfer tests move fm-1 away.)
    const own = (await api("create", ["FamilyMember"], { token: TOKENS.admin }).send({ familyId: FAMILY1, name: "Draft Check", relationship: "Son" })).body.id;
    assertError(
      await api("create", ["EventRegistration"], { token: TOKENS.member }).send({ eventId: draft.id, familyId: FAMILY1, memberIds: [own] }),
      404,
      "Event not found.",
    );
    assert.equal((await api("remove", ["FamilyMember", own], { token: TOKENS.admin })).status, 204);
    assert.equal((await api("remove", ["Event", draft.id], { token: TOKENS.admin })).status, 204);
    assert.equal((await api("remove", ["Announcement", archived.id], { token: TOKENS.admin })).status, 204);
  });
});

describe("me: event registrations", () => {
  test("401 without a token", async () => {
    assertError(await api("myEventRegistrations"), 401, "Authentication required.");
  });
  test("the member's own family's registrations, cancelled ones included", async () => {
    const res = await api("myEventRegistrations", [], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.ok(res.body.length >= 2);
    assert.ok(res.body.every((registration) => registration.familyId === FAMILY1));
    assert.ok(res.body.some((registration) => registration.status === "CANCELLED"));
    assertRecord(res.body[0]);
  });
  test("a user without a family gets an empty list", async () => {
    const res = await api("myEventRegistrations", [], { token: TOKENS.noFamily });
    assert.deepEqual([res.status, res.body], [200, []]);
  });
});

describe("me: open transfer requests", () => {
  test("401 without a token; only the member's own undecided requests", async () => {
    assertError(await api("myTransferRequests"), 401, "Authentication required.");
    const res = await api("myTransferRequests", [], { token: TOKENS.member });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
    assert.ok(res.body.every((row) => ["PENDING", "CORRECTION_REQUIRED"].includes(row.status)));
    assert.deepEqual((await api("myTransferRequests", [], { token: TOKENS.noFamily })).body, []);
  });
});

describe("site visibility", () => {
  test("anyone reads what is switched off; only admins change it, and only known keys", async () => {
    assert.deepEqual((await api("siteVisibility")).body, { hidden: [] });
    assertError(await api("updateSiteVisibility").send({ items: [] }), 401, "Authentication required.");
    assertError(await api("updateSiteVisibility", [], { token: TOKENS.member }).send({ items: [] }), 403, "Admin access required.");
    assertError(
      await api("updateSiteVisibility", [], { token: TOKENS.admin }).send({ items: [{ key: "page:/admin", visible: false }] }),
      400,
      /Unknown page or section/,
    );
    const saved = await api("updateSiteVisibility", [], { token: TOKENS.admin }).send({ items: [{ key: "page:/help", visible: false }] });
    assert.deepEqual(saved.body, { hidden: ["page:/help"] });
    await api("updateSiteVisibility", [], { token: TOKENS.admin }).send({ items: [{ key: "page:/help", visible: true }] });
    assert.deepEqual((await api("siteVisibility")).body, { hidden: [] });
  });
});

describe("admin dashboard charts and admin access (roles)", () => {
  test("charts: admins only; 12 months of transactions, users and registrations", async () => {
    assertError(await api("dashboardCharts", [], { token: TOKENS.member }), 403, "Admin access required.");
    const res = await api("dashboardCharts", [], { token: TOKENS.admin });
    assert.equal(res.status, 200);
    assert.equal(res.body.transactions.length, 12);
    assert.equal(res.body.users.length, 12);
    assert.ok(res.body.userTotals.total >= 1);
  });
  test("only the super admin manages roles; a member with access gets exactly that admin work, and loses it again", async () => {
    assertError(await api("adminAccessList", [], { token: TOKENS.member }), 403, "Admin access required.");
    assertError(await api("dashboardCharts"), 401, "Authentication required.");
    assertError(
      await api("saveAdminAccess", [IDS.adminUser], { token: TOKENS.admin }).send({ areas: ["FAMILIES"], allVillages: true, villages: [] }),
      400,
      "This account is already a super admin.",
    );
    // Before: a member can't list registrations.
    assertError(await api("list", ["Application"], { token: TOKENS.member }), 403, "Admin access required.");
    const saved = await api("saveAdminAccess", [IDS.memberUser], { token: TOKENS.admin }).send({ areas: ["REGISTRATIONS"], allVillages: true, villages: [] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await api("list", ["Application"], { token: TOKENS.member })).status, 200);
    assertError(await api("list", ["Student"], { token: TOKENS.member }), 403, "Admin access required.");
    const me = (await api("me", [], { token: TOKENS.member })).body;
    assert.deepEqual(me.adminAccess, { superAdmin: false, areas: ["REGISTRATIONS"], allVillages: true, villages: [] });
    assert.equal((await api("removeAdminAccess", [IDS.memberUser], { token: TOKENS.admin })).status, 204);
    assertError(await api("list", ["Application"], { token: TOKENS.member }), 403, "Admin access required.");
  });
  test('a member given "Ads & home slider" (no villages needed) adds, hides and deletes slides; built-in ads can be hidden', async () => {
    const slide = { slider: "MEDIA", mediaType: "IMAGE", title: "ad1.jpg", mediaUrl: "/advertising/ad1.jpg", sponsored: true, active: false };
    assertError(await api("createHomeHighlight", [], { token: TOKENS.member }).send(slide), 403, "Admin access required.");
    const saved = await api("saveAdminAccess", [IDS.memberUser], { token: TOKENS.admin }).send({
      areas: ["HOME_HIGHLIGHTS"],
      allVillages: false,
      villages: [],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    let id;
    try {
      const created = await api("createHomeHighlight", [], { token: TOKENS.member }).send(slide);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      id = created.body.id;
      // The public list leaves the switched-off slide out and names the built-in image as hidden.
      assert.ok(!(await api("homeHighlights")).body.some((row) => row.id === id));
      assert.deepEqual((await api("homeHighlightsHiddenMedia")).body.urls, ["/advertising/ad1.jpg"]);
      // The manager sees it (inactive) like the super admin.
      assert.ok((await api("homeHighlights", [], { token: TOKENS.member })).body.some((row) => row.id === id));
      const shown = await api("updateHomeHighlight", [id], { token: TOKENS.member }).send({ active: true });
      assert.equal(shown.body.active, true);
      assert.deepEqual((await api("homeHighlightsHiddenMedia")).body.urls, []);
      // Other admin work stays closed.
      assertError(await api("list", ["Application"], { token: TOKENS.member }), 403, "Admin access required.");
      assertError(await api("create", ["Announcement"], { token: TOKENS.member }).send({ title: "x", content: "y" }), 403, "Admin access required.");
      assert.equal((await api("removeHomeHighlight", [id], { token: TOKENS.member })).status, 204);
      id = undefined;
    } finally {
      if (id) await api("removeHomeHighlight", [id], { token: TOKENS.admin });
      await api("removeAdminAccess", [IDS.memberUser], { token: TOKENS.admin });
    }
    assertError(await api("createHomeHighlight", [], { token: TOKENS.member }).send(slide), 403, "Admin access required.");
  });
});

describe("data masking: only the super admin sees full personal details", () => {
  const masked = (value) => typeof value === "string" && value.includes("*");
  test("a sub-admin gets other families' mobile, email, address and date of birth masked; the super admin gets them in full", async () => {
    await query("UPDATE family_members SET dob = '1990-04-05', address = '12 MG Road, Rau' WHERE id = ?", [IDS.member2]);
    const saved = await api("saveAdminAccess", [IDS.memberUser], { token: TOKENS.admin }).send({
      areas: ["REGISTRATIONS", "STUDENT_REGISTRATIONS", "PAYMENTS", "FAMILIES"],
      allVillages: true,
      villages: [],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    try {
      const staffFamilies = (await api("list", ["Family"], { token: TOKENS.member })).body;
      const fullFamilies = (await api("list", ["Family"], { token: TOKENS.admin })).body;
      const other = (rows) => rows.find((f) => f.familyId === FAMILY2);
      assert.ok(other(fullFamilies).contactNumber && !masked(other(fullFamilies).contactNumber));
      assert.match(other(staffFamilies).contactNumber, /^\d{2}\*+\d{2}$/);
      assert.match(other(staffFamilies).email, /^.{1,2}\*{4}@/);
      assert.equal(other(staffFamilies).familyName, other(fullFamilies).familyName, "names stay readable");

      const staffMember = (await api("list", ["FamilyMember", `?familyId=${FAMILY2}`], { token: TOKENS.member })).body.find((m) => m.id === IDS.member2);
      const fullMember = (await api("list", ["FamilyMember", `?familyId=${FAMILY2}`], { token: TOKENS.admin })).body.find((m) => m.id === IDS.member2);
      assert.deepEqual([fullMember.dob, fullMember.address], ["1990-04-05", "12 MG Road, Rau"]);
      assert.deepEqual([staffMember.dob, staffMember.address, staffMember.name], ["1990-**-**", "****, Rau", fullMember.name]);
      if (fullMember.mobile) assert.ok(masked(staffMember.mobile));

      const staffApps = (await api("list", ["Application"], { token: TOKENS.member })).body;
      for (const app of staffApps) {
        if (app.mobile) assert.ok(masked(app.mobile), "registration mobile masked");
        if (app.email) assert.ok(masked(app.email), "registration email masked");
      }
      const fullApps = (await api("list", ["Application"], { token: TOKENS.admin })).body;
      assert.ok(
        fullApps.some((app) => app.mobile && !masked(app.mobile)),
        "the super admin sees them in full",
      );
    } finally {
      await api("removeAdminAccess", [IDS.memberUser], { token: TOKENS.admin });
      await query("UPDATE family_members SET dob = NULL, address = NULL WHERE id = ?", [IDS.member2]);
    }
  });
  test("room hunting: a logged-out visitor never gets an owner's mobile, email or address; a logged-in account does (as the owner chose)", async () => {
    await query(
      `INSERT INTO rental_listings (id, reference, client_request_id, user_id, property_type, type_key, rent_amount, area, area_key, address, show_address,
        contact_name, contact_mobile, contact_email, show_mobile, show_email, status, expires_at, approved_at, created_at, updated_at)
       VALUES ('rl-mask', 'RL-MASK', '00000000-0000-4000-8000-00000000mask', ?, '1 BHK', '1 bhk', 5000, 'Rau', 'rau', '5 Lake View, Rau', 1,
        'Owner One', '9811111199', 'owner@test.local', 1, 1, 'APPROVED', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 DAY), UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [IDS.memberUser],
    );
    try {
      const anonymous = (await api("roomListings")).body.items.find((item) => item.id === "rl-mask");
      assert.deepEqual([anonymous.mobile, anonymous.email, anonymous.address, anonymous.loginToSeeContact], [null, null, null, true]);
      const member = (await api("roomListings", [], { token: TOKENS.other })).body.items.find((item) => item.id === "rl-mask");
      assert.deepEqual([member.mobile, member.email, member.address, member.loginToSeeContact], ["9811111199", "owner@test.local", "5 Lake View, Rau", false]);
    } finally {
      await query("DELETE FROM rental_listings WHERE id = 'rl-mask'");
    }
  });
});

describe("team member order", () => {
  test("only admins arrange a team; unknown sections and members are refused", async () => {
    assertError(await api("teamMemberOrder", ["ems-core-team"], { token: TOKENS.member }).send({ ids: [] }), 403, "Admin access required.");
    assertError(await api("teamMemberOrder", ["no-such-section"], { token: TOKENS.admin }).send({ ids: [] }), 404, "EM_SECTION");
    assertError(await api("teamMemberOrder", ["ems-core-team"], { token: TOKENS.admin }).send({ ids: ["not-a-member"] }), 400, "EM_ORDER");
  });
  test("deleting a team entry is admin-only; an unknown entry is a 404", async () => {
    assertError(await api("deleteEventMember", ["no-such-entry"], { token: TOKENS.member }), 403, "Admin access required.");
    assertError(await api("deleteEventMember", ["no-such-entry"], { token: TOKENS.admin }), 404, "EM_NOT_FOUND");
  });
});

describe("sessions: several devices", () => {
  const login = async () => sessionToken(await api("login").send({ email: "devices@test.local", password: PASSWORDS.member }));
  const me = async (token) => (await api("me", [], { token })).status;

  test("two devices stay logged in; logging out one leaves the other", async () => {
    const laptop = await login();
    const phone = await login();
    assert.notEqual(laptop, phone);
    assert.deepEqual([await me(laptop), await me(phone)], [200, 200]);
    assert.equal((await api("logout", [], { token: laptop })).status, 204);
    assert.deepEqual([await me(laptop), await me(phone)], [401, 200]);
    await api("logout", [], { token: phone });
  });
  test("changing the password keeps this device and logs out the others", async () => {
    const laptop = await login();
    const phone = await login();
    const res = await api("changePassword", [], { token: laptop }).send({ currentPassword: PASSWORDS.member, newPassword: "Devices@456" });
    assert.equal(res.status, 200);
    assert.deepEqual([await me(laptop), await me(phone)], [200, 401]);
    await api("changePassword", [], { token: laptop }).send({ currentPassword: "Devices@456", newPassword: PASSWORDS.member });
    await api("logout", [], { token: laptop });
  });
  test("log out everywhere ends every session and clears the cookie", async () => {
    assertError(await api("logoutEverywhere"), 401, "Authentication required.");
    const laptop = await login();
    const phone = await login();
    const res = await api("logoutEverywhere", [], { token: phone });
    assert.equal(res.status, 204);
    assert.match([res.headers["set-cookie"]].flat().join(";"), /npsi_session=;/);
    assert.deepEqual([await me(laptop), await me(phone)], [401, 401]);
  });
});

describe("notifications: broadcasts are read per member", () => {
  test("one member marking a broadcast read doesn't mark it for another", async () => {
    const broadcast = await api("create", ["Notification"], { token: TOKENS.admin }).send({ title: "For all", message: "M", type: "Announcement" });
    const id = broadcast.body.id;
    const readFor = async (token) => (await api("list", ["Notification", "?limit=500"], { token })).body.find((n) => n.id === id)?.read;
    assert.deepEqual([await readFor(TOKENS.member), await readFor(TOKENS.other)], [false, false]);
    const marked = await api("update", ["Notification", id], { token: TOKENS.member }).send({ read: true });
    assert.deepEqual([marked.status, marked.body.read], [200, true]);
    assert.deepEqual([await readFor(TOKENS.member), await readFor(TOKENS.other)], [true, false]);
    const [row] = await query("SELECT `read` FROM notifications WHERE id = ?", [id]);
    assert.equal(row.read, 0, "the shared row is untouched");
    const unread = await api("update", ["Notification", id], { token: TOKENS.member }).send({ read: false });
    assert.equal(unread.body.read, false);
  });
});

describe("contact info: admin list", () => {
  const contact = { fullName: "Contact One", contactNumber: "9811111111", indoreArea: "Rau", nativeVillage: "Borawan" };
  test("401 without a token, 403 for a member", async () => {
    assertError(await api("listContactInfo"), 401, "Authentication required.");
    assertError(await api("listContactInfo", [], { token: TOKENS.member }), 403, "Admin access required.");
  });
  test("admin pages through submissions, newest first", async () => {
    assert.equal((await api("submitContactInfo").send(contact)).status, 201);
    assert.equal((await api("submitContactInfo").send({ ...contact, fullName: "Contact Two", isStudent: true })).status, 201);
    const first = await api("listContactInfo", ["?limit=1"], { token: TOKENS.admin });
    assert.equal(first.status, 200);
    assert.deepEqual([first.body.limit, first.body.offset], [1, 0]);
    assert.ok(first.body.total >= 2);
    assert.equal(first.body.items.length, 1);
    assert.deepEqual(keys(first.body.items[0]), ["contactNumber", "createdAt", "email", "fullName", "id", "indoreArea", "isStudent", "nativeVillage"]);
    const second = await api("listContactInfo", ["?limit=1&offset=1"], { token: TOKENS.admin });
    assert.notEqual(second.body.items[0].id, first.body.items[0].id);
    assert.ok(second.body.items[0].createdAt <= first.body.items[0].createdAt);
  });
  test("400 for an invalid limit", async () => {
    assert.equal((await api("listContactInfo", ["?limit=501"], { token: TOKENS.admin })).status, 400);
  });
});

describe("member details: marital status (family form, add member) and education (student form)", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");
  const form = {
    firstName: "Marital",
    lastName: "Check",
    gender: "Male",
    dob: "1990-04-05",
    city: "Indore",
    area: "Rau",
    address: "1 Main Road",
    pincode: "452001",
    nativeVillage: "Borawan",
    bloodGroup: "O+",
  };
  test("a family member keeps MARRIED / UNMARRIED / SINGLE; anything else is refused", async () => {
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
        familyId: FAMILY1,
        name: "Bad Status",
        relationship: "Son",
        maritalStatus: "DIVORCED",
      }),
      400,
      /maritalStatus/,
    );
    const added = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Unmarried Son",
      relationship: "Son",
      dob: "2000-01-02",
      maritalStatus: "UNMARRIED",
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual([added.body.maritalStatus, added.body.status], ["UNMARRIED", "ACTIVE"]);
    const edited = await api("update", ["FamilyMember", added.body.id], { token: TOKENS.member }).send({ maritalStatus: "MARRIED" });
    assert.equal(edited.body.maritalStatus, "MARRIED");
    const single = await api("update", ["FamilyMember", added.body.id], { token: TOKENS.member }).send({ maritalStatus: "SINGLE" });
    assert.equal(single.status, 200, JSON.stringify(single.body));
    assert.equal(single.body.maritalStatus, "SINGLE");
    assert.equal((await api("remove", ["FamilyMember", added.body.id], { token: TOKENS.member })).status, 204);
  });
  test("student registration: the local address must be in Indore (district Indore)", async () => {
    const student = { ...form, type: "STUDENT", dob: "2004-05-06", education: "B.Sc." };
    for (const city of ["Ujjain", "Other"])
      assertError(
        await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...student, city }),
        400,
        "Student registration needs your local address in Indore (district Indore).",
      );
    assertError(await api("submitRegistration", [], { token: TOKENS.noFamily }).send(student), 400, "Please upload the payment screenshot again.");
  });
  test("Khargone (owner, 2026-12-15, 2026-12-30): a family living in Khargone district picks one of the super admin's villages and writes the full address", async () => {
    const family = { ...form, type: "FAMILY", maritalStatus: "UNMARRIED", city: "Khargone", address: "Subhash Patidar, Village Bagwa, Distt. Khargone" };
    const submit = (fields) => api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...family, ...fields });
    assertError(await submit({ area: "Vijay Nagar" }), 400, "Choose your village in Khargone district from the list.");
    assertError(await submit({ area: "" }), 400, "Area is required.");
    assertError(await submit({ area: "Bagwa", address: "House 4" }), 400, "Write your full village address (name or house, village, district).");
    // A listed village (any spelling) passes the address checks and reaches the next one (the fee screenshot).
    const NEXT = "Please upload the payment screenshot again.";
    assertError(await submit({ area: "bagwa" }), 400, NEXT);
    // A village the super admin adds can be chosen at once; switched off, it can't.
    const added = await call("POST", "/api/v1/address-options", { token: TOKENS.admin }).send({
      kind: "VILLAGE",
      value: "Contract Gaon",
      labelHi: "कॉन्ट्रैक्ट गाँव",
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    try {
      assertError(await submit({ area: "कॉन्ट्रैक्ट गाँव" }), 400, NEXT);
      assert.equal((await call("PATCH", `/api/v1/address-options/${added.body.id}`, { token: TOKENS.admin }).send({ active: false })).status, 200);
      assertError(await submit({ area: "Contract Gaon" }), 400, "Choose your village in Khargone district from the list.");
    } finally {
      await call("DELETE", `/api/v1/address-options/${added.body.id}`, { token: TOKENS.admin });
    }
    // Only the super admin manages the list.
    assert.equal((await call("POST", "/api/v1/address-options", { token: TOKENS.member }).send({ kind: "VILLAGE", value: "Not Allowed" })).status, 403);
  });
  test("Khargone Family Heads: only families living in Khargone district in a community village", async () => {
    const names = async () => {
      const res = await api("homeKhargoneFamilyHeads");
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const [before] = await query("SELECT id, address, city, district FROM families WHERE family_id = ?", [FAMILY1]);
    assert.ok(!(await names()).some((row) => row.id === before.id), "a family living elsewhere is not listed");
    // An Indore address with "Khargone" typed as its district, and a listed village, is still an Indore family.
    await query("UPDATE families SET address = '4 Main Road, Bagwa', city = 'Indore', district = 'Khargone' WHERE family_id = ?", [FAMILY1]);
    assert.ok(!(await names()).some((row) => row.id === before.id), "an Indore family is never in Khargone Family Heads");
    await query("UPDATE families SET address = '4 Main Road, Bagwa', city = 'Khargone', district = 'Khargone' WHERE family_id = ?", [FAMILY1]);
    try {
      const row = (await names()).find((head) => head.id === before.id);
      assert.deepEqual(row && Object.keys(row).sort(), ["id", "name", "photoUrl", "place"]);
      assert.equal(row.place, "Bagwa", "the village they live in");
    } finally {
      await query("UPDATE families SET address = ?, city = ?, district = ? WHERE family_id = ?", [before.address, before.city, before.district, FAMILY1]);
    }
  });
  test("a Student account can't add family members", async () => {
    await query(
      "INSERT INTO student_applications (id, application_id, status, student_name, mobile, user_id, created_at, updated_at) VALUES ('sa-contract-1', 'NPSI-STU-APP-CONTRACT-1', 'PENDING_VERIFICATION', 'No Family', '9100000007', ?, NOW(), NOW())",
      [IDS.noFamilyUser],
    );
    try {
      assertError(
        await api("create", ["FamilyMember"], { token: TOKENS.noFamily }).send({ familyId: FAMILY1, name: "X", relationship: "Son" }),
        403,
        "A student account can't add family members. Student registration is for the student only.",
      );
    } finally {
      await query("DELETE FROM student_applications WHERE id = 'sa-contract-1'");
    }
  });
  test("a member with the email of someone else's login is ACTIVE at once, but links no login until that person accepts", async () => {
    const res = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Other Login",
      relationship: "Brother",
      email: "nofamily@test.local",
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual([res.body.status, res.body.linkPending], ["ACTIVE", true]);
    assert.equal((await api("myFamily", [], { token: TOKENS.noFamily })).body.family, null, "not linked before accepting");
    assert.equal((await api("remove", ["FamilyMember", res.body.id], { token: TOKENS.member })).status, 204);
  });
  test("a member's school / college and company name are saved, edited by the head and shown back", async () => {
    const res = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Study Work",
      relationship: "Brother",
      occupation: "Private Job",
      schoolCollege: "  Holkar Science College ",
      companyName: "Infosys",
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual([res.body.schoolCollege, res.body.companyName], ["Holkar Science College", "Infosys"]);
    const edited = await api("update", ["FamilyMember", res.body.id], { token: TOKENS.member }).send({ companyName: "TCS", schoolCollege: "" });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual([edited.body.schoolCollege, edited.body.companyName], [null, "TCS"]);
    assert.equal((await api("remove", ["FamilyMember", res.body.id], { token: TOKENS.member })).status, 204);
  });
  test("the family registration form records the head's marital status and shows it back", async () => {
    const upload = await api("paymentScreenshot", [], { token: TOKENS.noFamily }).attach("file", png, { filename: "pay.png", contentType: "image/png" });
    assert.equal(upload.status, 201, JSON.stringify(upload.body));
    const base = { type: "FAMILY", ...form, screenshotFileId: upload.body.fileId };
    assertError(await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "DIVORCED" }), 400, /maritalStatus/);
    // An account without a mobile (an email sign-up) gives the registration's contact number on the form.
    await query("UPDATE users SET phone = NULL WHERE id = ?", [IDS.noFamilyUser]);
    try {
      assertError(
        await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "SINGLE" }),
        400,
        "Enter your 10-digit mobile number.",
      );
      assertError(
        await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "SINGLE", mobile: "12345" }),
        400,
        "Enter your 10-digit mobile number.",
      );
    } finally {
      await query("UPDATE users SET phone = '9100000007' WHERE id = ?", [IDS.noFamilyUser]);
    }
    // The new cities are accepted (and a made-up one is refused).
    assertError(await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "SINGLE", city: "Atlantis" }), 400, /city/i);
    // The blood group is required.
    assertError(
      await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "SINGLE", bloodGroup: "" }),
      400,
      "Blood group is required.",
    );
    assertError(
      await api("submitRegistration", [], { token: TOKENS.noFamily }).send({ ...base, maritalStatus: "UNMARRIED", bloodGroup: "C+" }),
      400,
      /bloodGroup must be one of/,
    );
    const sent = await api("submitRegistration", [], { token: TOKENS.noFamily }).send({
      ...base,
      maritalStatus: "SINGLE",
      education: "ignored for a family",
      bloodGroup: "B+",
      becomeDonor: true,
      city: "Pune",
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const mine = await api("myRegistrations", [], { token: TOKENS.noFamily });
    assert.equal(mine.status, 200);
    const own = mine.body.registrations.find((row) => row.type === "FAMILY");
    assert.equal(own.form.maritalStatus, "SINGLE");
    assert.equal(own.form.bloodGroup, "B+", "the blood group comes back for a correction");
    assert.equal(own.form.becomeDonor, true, "the donor choice comes back too");
    const [row] = await query("SELECT members_data, blood_group, become_donor, city, state FROM applications WHERE user_id = ?", [IDS.noFamilyUser]);
    assert.deepEqual([row.blood_group, Number(row.become_donor)], ["B+", 1]);
    assert.deepEqual([row.city, row.state], ["Pune", "Maharashtra"], "a city outside Madhya Pradesh gets its own state");
    const head = (typeof row.members_data === "string" ? JSON.parse(row.members_data) : row.members_data)[0];
    assert.equal(head.maritalStatus, "SINGLE");
  });
  test("super admin: every member's profile completion, the same numbers the member sees; a missing email keeps it below 100%", async () => {
    assertError(await api("profileCompletions", [], { token: TOKENS.member }), 403, /admin/i);
    assertError(await api("profileCompletions"), 401, "Authentication required.");
    const all = await api("profileCompletions", [], { token: TOKENS.admin });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.ok(Array.isArray(all.body) && all.body.length > 0);
    assert.ok(
      all.body.every((row, i) => i === 0 || all.body[i - 1].percent <= row.percent),
      "lowest first",
    );
    assert.equal(
      all.body.some((row) => row.email === "admin@test.local"),
      false,
      "administrators are not listed",
    );
    const member = all.body.find((row) => row.userId === IDS.memberUser);
    assert.deepEqual(Object.keys(member).sort(), [
      "accountStatus",
      "createdAt",
      "email",
      "familyId",
      "familyName",
      "missing",
      "name",
      "next",
      "percent",
      "phone",
      "phoneVerified",
      "studentId",
      "type",
      "userId",
      "village",
    ]);
    const own = await api("myProfileCompletion", [], { token: TOKENS.member });
    assert.equal(member.percent, own.body.percent, "same as the member's own page");
    assert.deepEqual(
      member.missing,
      own.body.steps.filter((step) => !step.done).map((step) => step.key),
    );
    // Without an email the profile is not complete.
    await query("UPDATE users SET email = NULL WHERE id = ?", [IDS.memberUser]);
    try {
      const after = (await api("profileCompletions", [], { token: TOKENS.admin })).body.find((row) => row.userId === IDS.memberUser);
      assert.ok(after.missing.includes("email"));
      assert.ok(after.percent < 100);
    } finally {
      await query("UPDATE users SET email = 'member@test.local' WHERE id = ?", [IDS.memberUser]);
    }
  });
});

describe("security findings (final5 report)", () => {
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  test("34: an invited account's mobile from a registration form is not a verified login mobile", async () => {
    const res = await api("invite", [], { token: TOKENS.admin }).send({ email: "invited34@test.local", phone: "9100000034", fullName: "Invited 34" });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const [row] = await query("SELECT phone_verified FROM users WHERE email = 'invited34@test.local'");
    assert.equal(Number(row.phone_verified), 0, "the form's mobile can't sign in or receive reset codes until verified");
    assertError(await api("login").send({ phone: "9100000034", password: res.body.password }), 401, "Invalid email/phone or password.");
  });
  test("34: the account email can be changed: password, then a code sent to the new address; other devices signed out", async () => {
    const token = { token: TOKENS.noFamily };
    assertError(await api("emailChange").send({ email: "x@test.local", currentPassword: PASSWORDS.member }), 401, "Authentication required.");
    assertError(await api("emailChange", [], token).send({ email: "new34@test.local", currentPassword: "wrong" }), 401, "Current password is incorrect.");
    assertError(
      await api("emailChange", [], token).send({ email: "member@test.local", currentPassword: PASSWORDS.member }),
      409,
      "An account with this email already exists.",
    );
    assertError(
      await api("emailChange", [], token).send({ email: "not-an-email", currentPassword: PASSWORDS.member }),
      400,
      "A valid email address is required.",
    );
    const asked = await api("emailChange", [], token).send({ email: " New34@Test.Local ", currentPassword: PASSWORDS.member });
    assert.deepEqual([asked.status, asked.body.ok], [200, true], JSON.stringify(asked.body));
    const [pending] = await query("SELECT email, pending_email FROM users WHERE id = ?", [IDS.noFamilyUser]);
    assert.deepEqual([pending.email, pending.pending_email], ["nofamily@test.local", "new34@test.local"], "nothing changes before the code");
    await query("UPDATE users SET pending_email_code_hash = ? WHERE id = ?", [sha("654321"), IDS.noFamilyUser]);
    await query("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY))", [sha("other-device-34"), IDS.noFamilyUser]);
    assertError(await api("emailChangeConfirm", [], token).send({ code: "000000" }), 400, "The code is incorrect.");
    const done = await api("emailChangeConfirm", [], token).send({ code: "654321" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.email, "new34@test.local");
    const [sessions] = await query("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", [IDS.noFamilyUser]);
    assert.equal(Number(sessions.n), 1, "only this device stays signed in");
    assertError(await api("emailChangeConfirm", [], token).send({ code: "654321" }), 400, "This code has expired. Ask for a new one.");
    // Back to the seeded address for the other suites.
    await query("UPDATE users SET email = 'nofamily@test.local' WHERE id = ?", [IDS.noFamilyUser]);
  });
  test("1: a member with someone's verified login mobile waits for that person; they accept or decline in their own portal", async () => {
    const add = (name) =>
      api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY1, name, relationship: "Brother", mobile: "9100000007" });
    const outside = await add("Outside Mobile");
    assert.equal(outside.status, 201, JSON.stringify(outside.body));
    assert.deepEqual([outside.body.status, outside.body.linkPending], ["ACTIVE", true], "the no-family user's login mobile");
    assert.equal((await api("myFamily", [], { token: TOKENS.noFamily })).body.family, null, "not pulled into the family");
    // A pending contact blocks nobody: the family-registration duplicate check ignores it.
    const [pendingRows] = await query("SELECT COUNT(*) AS n FROM family_members WHERE mobile_digits = '9100000007' AND link_pending = 0");
    assert.equal(Number(pendingRows.n), 0);
    const invitations = await api("myFamilyInvitations", [], { token: TOKENS.noFamily });
    assert.equal(invitations.status, 200, JSON.stringify(invitations.body));
    assert.deepEqual(
      invitations.body.map((row) => [row.memberId, row.familyId, row.memberName]),
      [[outside.body.id, FAMILY1, "Outside Mobile"]],
    );
    assert.deepEqual((await api("myFamilyInvitations", [], { token: TOKENS.member })).body, [], "nobody else sees it");
    assertError(await api("acceptFamilyInvitation", [outside.body.id], { token: TOKENS.member }), 404, "No family invitation found for your account.");
    const accepted = await api("acceptFamilyInvitation", [outside.body.id], { token: TOKENS.noFamily });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.family?.familyId, FAMILY1, "accepted: the login now belongs to this family");
    assert.deepEqual((await api("myFamilyInvitations", [], { token: TOKENS.noFamily })).body, []);
    // 2: a member who isn't the head edits only their own record; adding, editing others and removing stay with the head.
    assert.deepEqual([accepted.body.canManageMembers, accepted.body.myMemberId], [false, outside.body.id]);
    assert.equal((await api("myFamily", [], { token: TOKENS.member })).body.canManageMembers, true, "the head");
    const headOnly = "Only the head of the family can add, edit or remove members. You can edit your own details.";
    assertError(
      await api("create", ["FamilyMember"], { token: TOKENS.noFamily }).send({ familyId: FAMILY1, name: "By Member", relationship: "Son" }),
      403,
      headOnly,
    );
    const own = await api("update", ["FamilyMember", outside.body.id], { token: TOKENS.noFamily }).send({ name: "Outside Renamed" });
    assert.deepEqual([own.status, own.body.name], [200, "Outside Renamed"], JSON.stringify(own.body));
    assertError(
      await api("update", ["FamilyMember", outside.body.id], { token: TOKENS.noFamily }).send({ relationship: "Head" }),
      403,
      "A family has one head. Ask an administrator if the head needs to change.",
    );
    const sibling = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY1, name: "Sibling", relationship: "Daughter" });
    assertError(await api("update", ["FamilyMember", sibling.body.id], { token: TOKENS.noFamily }).send({ name: "Not Mine" }), 403, headOnly);
    assertError(await api("remove", ["FamilyMember", sibling.body.id], { token: TOKENS.noFamily }), 403, headOnly);
    assert.equal((await api("remove", ["FamilyMember", sibling.body.id], { token: TOKENS.member })).status, 204);
    assert.equal((await api("remove", ["FamilyMember", outside.body.id], { token: TOKENS.member })).status, 204);
    assert.equal((await api("myFamily", [], { token: TOKENS.noFamily })).body.family, null, "removed again: no family");
    // Declining ("this isn't me") takes the number off the member; the member stays.
    const again = await add("Wrong Number");
    assert.equal((await api("declineFamilyInvitation", [again.body.id], { token: TOKENS.noFamily })).status, 204);
    const [row] = await query("SELECT mobile, mobile_digits, link_pending, status FROM family_members WHERE id = ?", [again.body.id]);
    assert.deepEqual([row.mobile, row.mobile_digits, Number(row.link_pending), row.status], [null, null, 0, "ACTIVE"]);
    const child = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Own Mobile Kid",
      relationship: "Son",
      mobile: "9100000002",
    });
    assert.deepEqual([child.body.status, child.body.linkPending], ["ACTIVE", false], "the head's own mobile on a child links at once");
    // The head's mobile on two cards (head and child): the head's login points at the head's own card. (The seeded head
    // card moved to another family in the transfer test, so this family gets its head card here: allowed while it has none.)
    const headCard = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Head Card",
      relationship: "Head",
      mobile: "9100000002",
    });
    assert.equal(headCard.status, 201, JSON.stringify(headCard.body));
    const mine = await api("myFamily", [], { token: TOKENS.member });
    assert.deepEqual([mine.body.myMemberId, mine.body.canManageMembers], [headCard.body.id, true]);
    await query("DELETE FROM family_members WHERE id = ?", [headCard.body.id]);
    for (const id of [again.body.id, child.body.id]) assert.equal((await api("remove", ["FamilyMember", id], { token: TOKENS.member })).status, 204);
  });
  test("4: the head shows or hides the family on the home page (on by default); nobody else can", async () => {
    const heads = async () => (await call("GET", "/api/v1/home-members/family-heads")).body.map((row) => row.name);
    assert.ok((await heads()).includes("Member Head"), "shown by default");
    const off = await api("myHomeVisibility", [], { token: TOKENS.member }).send({ showOnHome: false });
    assert.deepEqual([off.status, off.body], [200, { showOnHome: false }], JSON.stringify(off.body));
    assert.ok(!(await heads()).includes("Member Head"), "hidden by the head");
    assert.equal((await api("myFamily", [], { token: TOKENS.member })).body.family.showOnHome, false);
    assertError(await api("myHomeVisibility", [], { token: TOKENS.member }).send({ showOnHome: "no" }), 400, "showOnHome must be true or false.");
    assertError(
      await api("myHomeVisibility", [], { token: TOKENS.noFamily }).send({ showOnHome: true }),
      403,
      "Only the head of the family can change whether the family is shown on the home page.",
    );
    assert.equal((await api("myHomeVisibility", [], { token: TOKENS.member }).send({ showOnHome: true })).body.showOnHome, true);
    assert.ok((await heads()).includes("Member Head"));
  });
  test("Login or Sign up: a code to the mobile logs an existing account in, or a new number signs up with its name", async () => {
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    // MSG91 is off here: the code a phone would get is put in place directly.
    const codeFor = (mobile) =>
      query(
        "INSERT INTO otp_challenges (id, mobile_digits, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'SMS', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
        [mobile, hash("246810")],
      );
    // An existing account (verified mobile) logs straight in: session cookie, account type from its records.
    await codeFor("9100000007");
    assertError(await api("loginCodeVerify").send({ mobile: "9100000007", code: "000000" }), 400, "Invalid or expired verification code.");
    const known = await api("loginCodeVerify").send({ mobile: "+91 91000 00007", code: "246810" });
    assert.equal(known.status, 200, JSON.stringify(known.body));
    assert.deepEqual([known.body.status, known.body.user.email], ["LOGGED_IN", "nofamily@test.local"]);
    assert.match(String(known.headers["set-cookie"]), /npsi_session=/);
    // A new number: the code proves it; the name creates the account and logs it in (an email is asked on the first
    // registration). A client that sends an email too: it waits as the pending email until its own code confirms it.
    await codeFor("9100000099");
    const fresh = await api("loginCodeVerify").send({ mobile: "9100000099", code: "246810" });
    assert.deepEqual([fresh.status, fresh.body.status, fresh.body.user], [200, "NEW_ACCOUNT", undefined], JSON.stringify(fresh.body));
    assert.equal(fresh.headers["set-cookie"], undefined, "not logged in before the account exists");
    const signUp = (body) => api("signUp").send({ mobile: "9100000099", verifiedWith: "MOBILE", verificationToken: fresh.body.verificationToken, ...body });
    assertError(await signUp({ email: "new99@test.local", fullName: " " }), 400, "Enter your full name.");
    assertError(await signUp({ email: "nofamily@test.local", fullName: "New Member" }), 409, "An account with this email already exists.");
    const created = await signUp({ email: " New99@Test.Local ", fullName: " New  Member " });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual([created.body.user.fullName, created.body.user.email, created.body.account.type], ["New Member", null, "NONE"]);
    assert.equal(typeof created.body.emailCodeSent, "boolean");
    assert.match(String(created.headers["set-cookie"]), /npsi_session=/);
    const [row] = await query("SELECT id, email, pending_email, password_hash, phone, phone_verified, is_verified FROM users WHERE phone = '9100000099'");
    assert.deepEqual(
      [row.email, row.pending_email, row.password_hash, row.phone, Number(row.phone_verified), Number(row.is_verified)],
      [null, "new99@test.local", null, "9100000099", 1, 1],
    );
    // The code that went to the email confirms it: both contacts are on the account.
    const cookie = String(created.headers["set-cookie"])
      .split(";")[0]
      .replace(/^npsi_session=/, "");
    await query("UPDATE users SET pending_email_code_hash = ? WHERE id = ?", [createHash("sha256").update("112233").digest("hex"), row.id]);
    const confirmed = await api("emailChangeConfirm", [], { token: cookie }).send({ code: "112233" });
    assert.deepEqual([confirmed.status, confirmed.body.email, confirmed.body.phone], [200, "new99@test.local", "9100000099"], JSON.stringify(confirmed.body));
    assertError(await signUp({ email: "other99@test.local", fullName: "Again" }), 409, "This mobile number is already registered.");
    // The same number again now logs in instead of signing up.
    await codeFor("9100000099");
    assert.equal((await api("loginCodeVerify").send({ mobile: "9100000099", code: "246810" })).body.status, "LOGGED_IN");
    await query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE phone = '9100000099')");
    await query("DELETE FROM users WHERE phone = '9100000099'");
  });
  test("Login or Sign up by email: an existing account logs in, a new email signs up with its name; administrators use the password", async () => {
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    // No mail server here: the code an inbox would get is put in place directly.
    const codeFor = (email) =>
      query(
        "INSERT INTO otp_challenges (id, email, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'EMAIL', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
        [email, hash("135790")],
      );
    await codeFor("nofamily@test.local");
    assertError(await api("loginCodeVerify").send({ email: "nofamily@test.local", code: "000000" }), 400, "Invalid or expired verification code.");
    const known = await api("loginCodeVerify").send({ email: "NoFamily@Test.Local", code: "135790" });
    assert.deepEqual([known.status, known.body.status, known.body.user?.email], [200, "LOGGED_IN", "nofamily@test.local"], JSON.stringify(known.body));
    await codeFor("brand.new@test.local");
    const fresh = await api("loginCodeVerify").send({ email: "brand.new@test.local", code: "135790" });
    assert.deepEqual([fresh.body.status, fresh.headers["set-cookie"]], ["NEW_ACCOUNT", undefined], JSON.stringify(fresh.body));
    // The name is enough (the mobile is asked on the first registration).
    const created = await api("signUp").send({ email: "brand.new@test.local", verificationToken: fresh.body.verificationToken, fullName: "Brand New" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(
      [created.body.user.email, created.body.user.phone ?? null, Boolean(created.body.user.phoneVerified)],
      ["brand.new@test.local", null, false],
    );
    assertError(
      await api("signUp").send({ email: "brand.new@test.local", mobile: "9100000097", verificationToken: fresh.body.verificationToken, fullName: "Again" }),
      409,
      "An account with this email already exists.",
    );
    assertError(
      await api("loginCode").send({ email: "admin@test.local" }),
      403,
      'Administrators log in with their password and the sign-in code. Choose "Login with password".',
    );
    await query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = 'brand.new@test.local')");
    await query("DELETE FROM users WHERE email = 'brand.new@test.local'");
  });
  test("30: removing a member closes its open transfer request", async () => {
    const kid = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({ familyId: FAMILY1, name: "Transfer Kid", relationship: "Son" });
    const request = await api("create", ["TransferRequest"], { token: TOKENS.member }).send({
      requestType: "family_to_family",
      sourceFamilyId: FAMILY1,
      sourceMembershipId: kid.body.membershipId,
      targetFamilyId: FAMILY2,
      reason: "Moving",
    });
    assert.equal(request.status, 201, JSON.stringify(request.body));
    assert.equal((await api("remove", ["FamilyMember", kid.body.id], { token: TOKENS.member })).status, 204);
    const [row] = await query("SELECT status, open_key FROM transfer_requests WHERE id = ?", [request.body.id]);
    assert.deepEqual([row.status, row.open_key], ["REJECTED", null]);
  });
  test("26: a registration fee's status can't be changed from the Transactions page (refund rules live in Registration payments)", async () => {
    await query(
      "INSERT INTO transactions (id, transaction_id, type, amount, payment_method, payment_status, reference_id) VALUES ('fee-26', 'TXN-SEC-26', 'Family Registration', 500, 'UPI', 'VERIFIED', 'NPSI-APP-SEC-26')",
    );
    try {
      assertError(
        await api("update", ["Transaction", "fee-26"], { token: TOKENS.admin }).send({ paymentStatus: "REFUNDED" }),
        409,
        "A registration fee's status is changed in Admin → Registration payments.",
      );
      const same = await api("update", ["Transaction", "fee-26"], { token: TOKENS.admin }).send({ paymentStatus: "VERIFIED", remarks: "note" });
      assert.equal(same.status, 200, "saving the form with the same status still works");
    } finally {
      await query("DELETE FROM transactions WHERE id = 'fee-26'");
    }
  });
});

describe("family member rules: married relationships and education by relationship", () => {
  test("a spouse is saved married and never offered Shagun Bandhan", async () => {
    const spouse = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Spouse Rule",
      relationship: "Spouse",
      gender: "Female",
      dob: "1995-01-01",
      maritalStatus: "UNMARRIED",
    });
    assert.equal(spouse.status, 201, JSON.stringify(spouse.body));
    assert.equal(spouse.body.maritalStatus, "MARRIED", "a spouse is married by the relationship");
    try {
      const eligible = await call("GET", "/api/v1/sagun/eligible-members", { token: TOKENS.member });
      assert.equal(eligible.status, 200, JSON.stringify(eligible.body));
      const row = eligible.body.members.find((m) => m.id === spouse.body.id);
      assert.deepEqual([row?.eligible, row?.reason], [false, "MARRIED"]);
    } finally {
      await api("remove", ["FamilyMember", spouse.body.id], { token: TOKENS.member });
    }
  });
  test("a son or daughter may be in any class; a brother, sister, spouse, father or mother starts from 8th", async () => {
    const son = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "School Son",
      relationship: "Son",
      education: "LKG",
    });
    assert.equal(son.status, 201, JSON.stringify(son.body));
    for (const relationship of ["Brother", "Sister", "Spouse", "Father", "Mother"]) {
      assertError(
        await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
          familyId: FAMILY1,
          name: `Edu ${relationship}`,
          relationship,
          education: "5th",
        }),
        400,
        "For a spouse, father, mother, brother, sister, sister-in-law, daughter-in-law, younger brother's wife or the head, education starts from 8th.",
      );
    }
    const brother = await api("create", ["FamilyMember"], { token: TOKENS.member }).send({
      familyId: FAMILY1,
      name: "Edu Brother",
      relationship: "Brother",
      education: "8th",
    });
    assert.equal(brother.status, 201, JSON.stringify(brother.body));
    // Turning the LKG son into a brother needs a suitable class.
    assertError(
      await api("update", ["FamilyMember", son.body.id], { token: TOKENS.member }).send({ relationship: "Brother" }),
      400,
      "For a spouse, father, mother, brother, sister, sister-in-law, daughter-in-law, younger brother's wife or the head, education starts from 8th.",
    );
    // An older record keeps what it had while other details change.
    await query("UPDATE family_members SET education = '3rd' WHERE id = ?", [brother.body.id]);
    const renamed = await api("update", ["FamilyMember", brother.body.id], { token: TOKENS.member }).send({
      name: "Edu Brother Two",
      relationship: "Brother",
      education: "3rd",
    });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    for (const id of [son.body.id, brother.body.id]) await api("remove", ["FamilyMember", id], { token: TOKENS.member });
  });
});

describe("first registration asks for both contacts (owner, 2026-12-07)", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  test("a mobile sign-up (name only) gives its email on the registration form; it is confirmed with a code", async () => {
    const mobile = "9100000096";
    await query(
      "INSERT INTO otp_challenges (id, mobile_digits, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'SMS', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
      [mobile, hash("246810")],
    );
    const fresh = await api("loginCodeVerify").send({ mobile, code: "246810" });
    const created = await api("signUp").send({ mobile, verificationToken: fresh.body.verificationToken, fullName: "Both Contacts" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.user.email, null, "the name is enough to sign up");
    const token = String(created.headers["set-cookie"])
      .split(";")[0]
      .replace(/^npsi_session=/, "");
    try {
      const upload = await api("paymentScreenshot", [], { token }).attach("file", png, { filename: "pay.png", contentType: "image/png" });
      assert.equal(upload.status, 201, JSON.stringify(upload.body));
      const base = {
        type: "FAMILY",
        firstName: "Both",
        lastName: "Contacts",
        gender: "Male",
        dob: "1990-04-05",
        maritalStatus: "SINGLE",
        city: "Indore",
        area: "Rau",
        address: "1 Main Road",
        pincode: "452001",
        nativeVillage: "Borawan",
        bloodGroup: "O+",
        screenshotFileId: upload.body.fileId,
      };
      const submit = (body) => api("submitRegistration", [], { token }).send({ ...base, ...body });
      assertError(await submit({}), 400, "Enter your email address.");
      assertError(await submit({ email: "not-an-email" }), 400, "Enter a valid email address.");
      assertError(await submit({ email: "Member@Test.Local" }), 409, /already used by another account/);
      const sent = await submit({ email: " Both.Contacts@Test.Local " });
      assert.equal(sent.status, 201, JSON.stringify(sent.body));
      assert.deepEqual([sent.body.emailToConfirm, typeof sent.body.emailCodeSent], ["both.contacts@test.local", "boolean"]);
      assert.equal(sent.body.form.email, "both.contacts@test.local");
      const [user] = await query("SELECT id, email, pending_email FROM users WHERE phone = ?", [mobile]);
      assert.deepEqual([user.email, user.pending_email], [null, "both.contacts@test.local"], "the account email waits for its code");
      const [app] = await query("SELECT email, mobile FROM applications WHERE user_id = ?", [user.id]);
      assert.deepEqual([app.email, app.mobile], ["both.contacts@test.local", mobile]);
      await query("UPDATE users SET pending_email_code_hash = ? WHERE id = ?", [hash("445566"), user.id]);
      const confirmed = await api("emailChangeConfirm", [], { token }).send({ code: "445566" });
      assert.deepEqual([confirmed.status, confirmed.body.email], [200, "both.contacts@test.local"], JSON.stringify(confirmed.body));
    } finally {
      const [user] = await query("SELECT id FROM users WHERE phone = ?", [mobile]);
      if (user) {
        await query("DELETE FROM transactions WHERE reference_id IN (SELECT application_id FROM applications WHERE user_id = ?)", [user.id]);
        await query("DELETE FROM notifications WHERE recipient_user_id = ?", [user.id]);
        await query("DELETE FROM applications WHERE user_id = ?", [user.id]);
        await query("DELETE FROM sessions WHERE user_id = ?", [user.id]);
        await query("DELETE FROM users WHERE id = ?", [user.id]);
      }
    }
  });
  test("an email sign-up keeps its email: the form only asks for the mobile", async () => {
    const email = "email.first@test.local";
    await query(
      "INSERT INTO otp_challenges (id, email, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'EMAIL', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
      [email, hash("135790")],
    );
    const fresh = await api("loginCodeVerify").send({ email, code: "135790" });
    const created = await api("signUp").send({ email, verificationToken: fresh.body.verificationToken, fullName: "Email First" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const token = String(created.headers["set-cookie"])
      .split(";")[0]
      .replace(/^npsi_session=/, "");
    try {
      const upload = await api("paymentScreenshot", [], { token }).attach("file", png, { filename: "pay.png", contentType: "image/png" });
      const base = {
        type: "STUDENT",
        firstName: "Email",
        lastName: "First",
        gender: "Female",
        dob: "2004-01-02",
        education: "B.Com",
        city: "Indore",
        area: "Rau",
        address: "2 Main Road",
        pincode: "452001",
        nativeVillage: "Borawan",
        bloodGroup: "A+",
        screenshotFileId: upload.body.fileId,
      };
      assertError(await api("submitRegistration", [], { token }).send(base), 400, "Enter your 10-digit mobile number.");
      const sent = await api("submitRegistration", [], { token }).send({ ...base, mobile: "9100000095", email: "ignored@test.local" });
      assert.equal(sent.status, 201, JSON.stringify(sent.body));
      assert.deepEqual([sent.body.form.email, sent.body.form.mobile], [email, "9100000095"], "the account's own email is used");
      assert.equal("emailToConfirm" in sent.body, false);
    } finally {
      const [user] = await query("SELECT id FROM users WHERE email = ?", [email]);
      if (user) {
        await query("DELETE FROM transactions WHERE reference_id IN (SELECT application_id FROM student_applications WHERE user_id = ?)", [user.id]);
        await query("DELETE FROM notifications WHERE recipient_user_id = ?", [user.id]);
        await query("DELETE FROM student_applications WHERE user_id = ?", [user.id]);
        await query("DELETE FROM sessions WHERE user_id = ?", [user.id]);
        await query("DELETE FROM users WHERE id = ?", [user.id]);
      }
    }
  });
});

describe("Register: a code to the mobile and one to the email, either one works (owner, 2026-12-07)", () => {
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const challenges = async (mobile, email) => {
    await query(
      "INSERT INTO otp_challenges (id, mobile_digits, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'SMS', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
      [mobile, hash("111222")],
    );
    await query(
      "INSERT INTO otp_challenges (id, email, purpose, code_hash, channel, attempts, expires_at, created_at) VALUES (UUID(), ?, 'LOGIN', ?, 'EMAIL', 0, DATE_ADD(NOW(), INTERVAL 10 MINUTE), NOW())",
      [email, hash("333444")],
    );
  };
  const cleanUp = async (mobile, email) => {
    for (const user of await query("SELECT id FROM users WHERE phone = ? OR email = ?", [mobile, email])) {
      await query("DELETE FROM sessions WHERE user_id = ?", [user.id]);
      await query("DELETE FROM users WHERE id = ?", [user.id]);
    }
    await query("DELETE FROM otp_challenges WHERE mobile_digits = ? OR email = ?", [mobile, email]);
  };
  test("a mobile or email that already has an account is told on the first screen (409), and no code is sent", async () => {
    const [mobile, email] = ["9100000092", "both.codes.taken@test.local"];
    await cleanUp(mobile, email);
    try {
      await query(
        "INSERT INTO users (id, full_name, phone, phone_verified, role, created_at, updated_at) VALUES (UUID(), 'Taken Mobile', ?, 1, 'user', NOW(), NOW())",
        [mobile],
      );
      assertError(
        await api("loginCode").send({ mobile, email: "someone.new@test.local" }),
        409,
        "This mobile number is already registered. Log in with it to continue.",
      );
      assertError(
        await api("loginCode").send({ mobile: "9100000091", email: "Member@Test.Local" }),
        409,
        "This email address is already registered. Log in with it to continue.",
      );
      const [{ n }] = await query("SELECT COUNT(*) AS n FROM otp_challenges WHERE mobile_digits IN (?, '9100000091') OR email = 'someone.new@test.local'", [
        mobile,
      ]);
      assert.equal(Number(n), 0);
    } finally {
      await cleanUp(mobile, email);
    }
  });
  test("the email's code signs up with the email proven and the mobile stored unverified", async () => {
    const [mobile, email] = ["9100000094", "both.codes.email@test.local"];
    await cleanUp(mobile, email);
    try {
      await challenges(mobile, email);
      assertError(await api("loginCodeVerify").send({ mobile, email, code: "999999" }), 400, /Invalid or expired/);
      const checked = await api("loginCodeVerify").send({ mobile, email: "Both.Codes.Email@Test.Local", code: "333444" });
      assert.equal(checked.status, 200, JSON.stringify(checked.body));
      assert.deepEqual([checked.body.status, checked.body.verifiedWith], ["NEW_ACCOUNT", "EMAIL"]);
      const created = await api("signUp").send({
        mobile,
        email,
        verifiedWith: "EMAIL",
        verificationToken: checked.body.verificationToken,
        fullName: "Email Code",
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const [user] = await query("SELECT email, phone, phone_verified FROM users WHERE email = ?", [email]);
      assert.deepEqual([user.email, user.phone, Boolean(user.phone_verified)], [email, mobile, false]);
    } finally {
      await cleanUp(mobile, email);
    }
  });
  test("the mobile's code signs up with the mobile verified", async () => {
    const [mobile, email] = ["9100000093", "both.codes.mobile@test.local"];
    await cleanUp(mobile, email);
    try {
      await challenges(mobile, email);
      const checked = await api("loginCodeVerify").send({ mobile, email, code: "111222" });
      assert.deepEqual([checked.status, checked.body.status, checked.body.verifiedWith], [200, "NEW_ACCOUNT", "MOBILE"], JSON.stringify(checked.body));
      const created = await api("signUp").send({ mobile, verifiedWith: "MOBILE", verificationToken: checked.body.verificationToken, fullName: "Mobile Code" });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const [user] = await query("SELECT email, phone_verified FROM users WHERE phone = ?", [mobile]);
      assert.deepEqual([user.email, Boolean(user.phone_verified)], [null, true]);
    } finally {
      await cleanUp(mobile, email);
    }
  });
});

describe("NPSI Funding: monthly Core Team contributions (owner, 2026-12-08)", () => {
  // Months in India time, as the server counts them: this month and three earlier ones.
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  const back = (n) => {
    const index = ist.getUTCFullYear() * 12 + ist.getUTCMonth() - n;
    return { year: Math.floor(index / 12), month: (index % 12) + 1 };
  };
  const [NOW, P1, P2, P3] = [0, 1, 2, 3].map(back);
  const member = { token: TOKENS.member };
  const admin = { token: TOKENS.admin };
  const order = (body, opts = member) => api("fundingOrder", [], opts).send(body);
  const pay = async (id) => {
    const sim = await api("fundingSimulated", [id], member);
    assert.equal(sim.status, 200, JSON.stringify(sim.body));
    return api("fundingVerify", [id], member).send(sim.body);
  };
  const webhook = (event, id) => {
    const raw = JSON.stringify(event);
    return api("fundingWebhook")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", createHmac("sha256", "contract-webhook-secret").update(raw).digest("hex"))
      .set("X-Razorpay-Event-Id", id)
      .send(raw);
  };
  const captured = (orderId, paymentId, amount) => ({
    event: "payment.captured",
    payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: amount * 100, currency: "INR", status: "captured", method: "upi" } } },
  });
  let firstId;

  test("only Core Team members may pay; the member and family come from the login", async () => {
    const before = await api("fundingMe", [], member);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(before.body.eligible, false);
    assert.match(before.body.reason, /Core Team/);
    assertError(await order({ amount: 500 }), 403, /Core Team/);
    assertError(await api("fundingMe"), 401, /Authentication required/);
    await query(
      "INSERT INTO event_member_applications (id, section_id, user_id, family_id, member_id, name, status, source, created_at, updated_at) VALUES ('ema-fund-1', 'ems-core-team', ?, ?, ?, 'Core Member', 'APPROVED', 'ADMIN', NOW(), NOW())",
      [IDS.memberUser, FAMILY1, IDS.member1],
    );
    const me = await api("fundingMe", [], member);
    assert.equal(me.body.eligible, true, JSON.stringify(me.body));
    assert.deepEqual([me.body.member.familyId, me.body.amounts, me.body.gateway.name, me.body.gateway.testMode], [FAMILY1, [500, 1000], "SIMULATED", true]);
    assert.equal(me.body.months.length, 12);
  });

  test("only ₹500 or ₹1,000, never a future month or one before last year", async () => {
    assertError(await order({ amount: 750 }), 400, "Choose ₹500 or ₹1,000.");
    const future = back(-1);
    assertError(await order({ amount: 500, year: future.year, month: future.month }), 400, /not in the future/);
    assertError(await order({ amount: 500, year: NOW.year - 2, month: 1 }), 400, /not in the future/);
  });

  test("an order is idempotent: the same key, or a repeat click, gives the same order; concurrent clicks give one", async () => {
    const first = await order({ amount: 500, idempotencyKey: "fund-key-0001" });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.match(first.body.checkout.orderId, /^order_sim_/);
    assert.deepEqual([first.body.checkout.amountPaise, first.body.payment.paymentStatus, first.body.payment.approvalStatus], [50000, "CREATED", "PENDING"]);
    assert.deepEqual([first.body.payment.periodYear, first.body.payment.periodMonth, first.body.payment.familyId], [NOW.year, NOW.month, FAMILY1]);
    firstId = first.body.payment.id;
    assert.equal((await order({ amount: 500, idempotencyKey: "fund-key-0001" })).body.payment.id, firstId);
    const racing = await Promise.all(Array.from({ length: 5 }, (_, i) => order({ amount: 500, idempotencyKey: `fund-race-000${i}` })));
    for (const res of racing) assert.equal(res.body.payment?.id, firstId, JSON.stringify(res.body));
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM npsi_funding_payments WHERE active_key = ?", [
      `${IDS.memberUser}:${NOW.year}-${String(NOW.month).padStart(2, "0")}`,
    ]);
    assert.equal(Number(n), 1);
  });

  test("a wrong signature is refused; the server checks the gateway's record and marks it PAID, awaiting approval", async () => {
    assertError(
      await api("fundingVerify", [firstId], member).send({ gatewayPaymentId: "pay_fake12345", gatewaySignature: "a".repeat(64) }),
      400,
      /could not be verified/,
    );
    assertError(
      await api("fundingVerify", [firstId], { token: TOKENS.other }).send({ gatewayPaymentId: "pay_fake12345", gatewaySignature: "a".repeat(64) }),
      404,
      "Payment not found.",
    );
    const paid = await pay(firstId);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.deepEqual([paid.body.paymentStatus, paid.body.approvalStatus, paid.body.receiptAvailable], ["PAID", "PENDING", false]);
    assertError(await order({ amount: 1000 }), 409, /already paid/);
    assertError(await api("fundingReceipt", [firstId], member), 409, /once the payment is approved/);
    const [notice] = await query("SELECT title FROM notifications WHERE recipient_user_id = ? AND type = 'npsi_funding' ORDER BY created_at DESC LIMIT 1", [
      IDS.memberUser,
    ]);
    assert.match(notice.title, /payment received/);
  });

  test("super admin only: pending verification lists it; rejecting needs a reason; approving gives a receipt", async () => {
    assertError(await api("fundingPayments", ["?approval=PENDING&payment=PAID"], member), 403, /Admin access required/);
    const pending = await api("fundingPayments", [`?approval=PENDING&payment=PAID&q=${FAMILY1}`], admin);
    assert.equal(pending.status, 200, JSON.stringify(pending.body));
    assert.ok(pending.body.rows.some((row) => row.id === firstId));
    assertError(await api("fundingReview", [firstId], admin).send({ decision: "REJECTED" }), 400, "Enter the reason for rejecting this payment.");
    const approved = await api("fundingReview", [firstId], admin).send({ decision: "APPROVED" });
    assert.deepEqual([approved.status, approved.body.approvalStatus, approved.body.receiptAvailable], [200, "APPROVED", true], JSON.stringify(approved.body));
    assertError(await api("fundingReview", [firstId], admin).send({ decision: "APPROVED" }), 409, /current state/);
    const receipt = await api("fundingReceipt", [firstId], member).buffer(true);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.headers["content-type"], "application/pdf");
    assert.equal(String(receipt.body).slice(0, 5), "%PDF-");
    const detail = await api("fundingPayment", [firstId], admin);
    assert.deepEqual(detail.body.auditLogs.map((log) => log.action).sort(), ["APPROVED", "ORDER_CREATED", "PAYMENT_CAPTURED", "SIGNATURE_REJECTED"]);
  });

  test("refunds are adjustment records; a full refund frees the month for a new payment", async () => {
    assertError(await api("fundingAdjust", [firstId], admin).send({ type: "REFUND", amount: 100 }), 400, /reason/);
    const part = await api("fundingAdjust", [firstId], admin).send({ type: "REFUND", amount: 200, reason: "Paid extra by mistake" });
    assert.equal(part.status, 201, JSON.stringify(part.body));
    assert.deepEqual(
      [part.body.payment.paymentStatus, part.body.payment.refundedAmount, part.body.adjustment.amount, part.body.adjustment.kind],
      ["PARTIALLY_REFUNDED", 200, -200, "REFUND"],
    );
    assertError(await api("fundingAdjust", [firstId], admin).send({ type: "REVERSAL", amount: 400, reason: "Too much" }), 400, /more than what is left/);
    const rest = await api("fundingAdjust", [firstId], admin).send({ type: "REVERSAL", reason: "Bank chargeback" });
    assert.deepEqual([rest.body.payment.paymentStatus, rest.body.payment.refundedAmount], ["REFUNDED", 500]);
    const again = await order({ amount: 1000 });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.notEqual(again.body.payment.id, firstId);
    const paid = await pay(again.body.payment.id);
    assert.equal(paid.body.paymentStatus, "PAID");
  });

  test("a failed checkout closes the order and the month can be paid again", async () => {
    const opened = await order({ amount: 500, year: P1.year, month: P1.month });
    const failed = await api("fundingFailure", [opened.body.payment.id], member).send({ reason: "Cancelled by the member." });
    assert.deepEqual([failed.status, failed.body.paymentStatus], [200, "FAILED"]);
    const retry = await order({ amount: 500, year: P1.year, month: P1.month });
    assert.equal(retry.status, 201);
    assert.notEqual(retry.body.payment.id, opened.body.payment.id);
    assert.equal((await pay(retry.body.payment.id)).body.paymentStatus, "PAID");
    // A rejected payment frees the month too.
    const rejected = await api("fundingReview", [retry.body.payment.id], admin).send({ decision: "REJECTED", reason: "Wrong month" });
    assert.deepEqual([rejected.body.approvalStatus, rejected.body.rejectionReason], ["REJECTED", "Wrong month"]);
    assert.equal((await order({ amount: 500, year: P1.year, month: P1.month })).status, 201);
  });

  test("signed webhooks: a bad signature is refused; each event counts once; a late payment for a paid month is a duplicate", async () => {
    const raw = JSON.stringify(captured("order_x", "pay_x", 500));
    assertError(
      await api("fundingWebhook").set("Content-Type", "application/json").set("X-Razorpay-Signature", "b".repeat(64)).send(raw),
      400,
      "Invalid webhook signature.",
    );
    const opened = await order({ amount: 1000, year: P2.year, month: P2.month });
    const { orderId } = opened.body.checkout;
    const first = await webhook(captured(orderId, "pay_webhook001", 1000), "evt_fund_001");
    assert.deepEqual([first.status, first.body], [200, { ok: true }]);
    assert.deepEqual((await webhook(captured(orderId, "pay_webhook001", 1000), "evt_fund_001")).body, { ok: true, duplicate: true });
    const [row] = await query("SELECT payment_status, approval_status, gateway_payment_id FROM npsi_funding_payments WHERE gateway_order_id = ?", [orderId]);
    assert.deepEqual([row.payment_status, row.approval_status, row.gateway_payment_id], ["PAID", "PENDING", "pay_webhook001"]);
    // A wrong amount is never accepted.
    const other = await order({ amount: 500, year: P3.year, month: P3.month });
    await webhook(captured(other.body.checkout.orderId, "pay_webhook002", 1000), "evt_fund_002").expect(400);
    // The member closed the checkout, then paid again for the same month; the first payment arrives late.
    await api("fundingFailure", [other.body.payment.id], member).send({});
    const second = await order({ amount: 500, year: P3.year, month: P3.month });
    await pay(second.body.payment.id);
    await webhook(captured(other.body.checkout.orderId, "pay_webhook003", 500), "evt_fund_003").expect(200);
    const [late] = await query("SELECT payment_status, approval_status, rejection_reason FROM npsi_funding_payments WHERE id = ?", [other.body.payment.id]);
    assert.deepEqual([late.payment_status, late.approval_status], ["PAID", "REJECTED"]);
    assert.match(late.rejection_reason, /duplicate payment will be refunded/);
    // Its refund, reported by the gateway, is recorded once.
    const refund = {
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_contract01", payment_id: "pay_webhook003", amount: 50000, status: "processed" } } },
    };
    await webhook(refund, "evt_fund_004").expect(200);
    await webhook(refund, "evt_fund_005").expect(200);
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM npsi_funding_payments WHERE gateway_refund_id = 'rfnd_contract01'");
    assert.equal(Number(n), 1);
  });

  test("dashboard, reports (monthly, yearly, amount-wise, member-wise) and the PDF export", async () => {
    const dash = await api("fundingDashboard", [`?year=${NOW.year}`], admin);
    assert.equal(dash.status, 200, JSON.stringify(dash.body));
    assert.equal(dash.body.months.length, 12);
    assert.ok(dash.body.pendingVerification.count >= 1);
    const report = await api("fundingReport", [`?year=${NOW.year}`], admin);
    assert.equal(report.status, 200);
    const me = report.body.members.find((row) => row.userId === IDS.memberUser);
    assert.ok(me, JSON.stringify(report.body.members));
    assert.equal(me.months.length, 12);
    assert.ok("500" in report.body.total.byAmount && "1000" in report.body.total.byAmount);
    const pdf = await api("fundingReportPdf", [`?year=${NOW.year}`], admin).buffer(true);
    assert.deepEqual([pdf.status, pdf.headers["content-type"], String(pdf.body).slice(0, 5)], [200, "application/pdf", "%PDF-"]);
    const audit = await api("fundingAudit", [], admin);
    assert.ok(audit.body.total >= 10);
    assertError(await api("fundingReport", [`?year=${NOW.year}`], member), 403, /Admin access required/);
  });

  test("settings: amounts offered and pausing; every change is in the audit log", async () => {
    const saved = await api("fundingSaveSettings", [], admin).send({ amounts: [1000], enabled: false });
    assert.deepEqual([saved.status, saved.body.amounts, saved.body.enabled], [200, [1000], false], JSON.stringify(saved.body));
    const month = back(4);
    assertError(await order({ amount: 1000, year: month.year, month: month.month }), 409, /paused/);
    await api("fundingSaveSettings", [], admin).send({ enabled: true });
    assertError(await order({ amount: 500, year: month.year, month: month.month }), 400, /not offered/);
    assertError(await api("fundingSaveSettings", [], admin).send({ amounts: [700] }), 400, /₹500 or ₹1,000/);
    await api("fundingSaveSettings", [], admin)
      .send({ amounts: [500, 1000] })
      .expect(200);
    const logs = await api("fundingAudit", [], admin);
    assert.ok(logs.body.rows.some((log) => log.action === "SETTINGS_UPDATED"));
  });
});
