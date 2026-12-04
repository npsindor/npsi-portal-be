import assert from "node:assert/strict";
import { test } from "node:test";
import { isPastBirthDate } from "../common/validation/fields.js";
import { assertFeeSettled, birthDateError, canResubmit, DOB_ERRORS, isSchoolClass, paymentDecisionAllowed, profileCompletion } from "./registration.rules.js";

test("payment decisions follow the payment status", () => {
  assert.equal(paymentDecisionAllowed("SUBMITTED", "VERIFIED"), true);
  assert.equal(paymentDecisionAllowed(null, "VERIFIED"), true);
  assert.equal(paymentDecisionAllowed("SUBMITTED", "REFUNDED"), false);
  assert.equal(paymentDecisionAllowed("VERIFIED", "REFUND_REQUESTED"), true);
  assert.equal(paymentDecisionAllowed("REFUND_REQUESTED", "REFUND_PROCESSING"), true);
  assert.equal(paymentDecisionAllowed("REFUND_PROCESSING", "REFUNDED"), true);
  assert.equal(paymentDecisionAllowed("VERIFIED", "REFUNDED"), false);
  assert.equal(paymentDecisionAllowed("REFUNDED", "VERIFIED"), false);
  assert.equal(paymentDecisionAllowed("REJECTED", "REJECTED"), false);
});

test("approval needs a settled fee; applications without a fee record pass", () => {
  assert.doesNotThrow(() => assertFeeSettled(undefined));
  assert.doesNotThrow(() => assertFeeSettled("VERIFIED"));
  assert.doesNotThrow(() => assertFeeSettled("SUCCESS"));
  for (const status of [null, "PENDING", "SUBMITTED", "REJECTED", "REFUNDED"])
    assert.throws(
      () => assertFeeSettled(status),
      (error: { getResponse: () => { error: string } }) => /Verify the registration payment/.test(error.getResponse().error),
    );
});

test("resubmission is open after a correction request or a rejected payment, never after a decision", () => {
  assert.equal(canResubmit("CORRECTION_REQUIRED", "VERIFIED"), true);
  assert.equal(canResubmit("PENDING_VERIFICATION", "REJECTED"), true);
  assert.equal(canResubmit("PENDING_VERIFICATION", "SUBMITTED"), false);
  assert.equal(canResubmit("APPROVED", "REJECTED"), false);
  assert.equal(canResubmit("REJECTED", "REJECTED"), false);
});

test("profile completion: a fresh account is part way, an approved complete family is 100%", () => {
  const fresh = profileCompletion({ hasEmail: false, hasPhoto: false, registration: null, approved: false, familyMembers: 0, headDetails: false });
  assert.equal(fresh.percent, 10);
  assert.equal(fresh.next?.key, "registrationSubmitted");
  const submitted = profileCompletion({
    hasEmail: true,
    hasPhoto: false,
    registration: { status: "PENDING_VERIFICATION", paymentStatus: "SUBMITTED" },
    approved: false,
    familyMembers: 0,
    headDetails: false,
  });
  assert.equal(submitted.percent, 45);
  assert.equal(submitted.next?.key, "paymentVerified");
  const done = profileCompletion({
    hasEmail: true,
    hasPhoto: true,
    registration: { status: "APPROVED", paymentStatus: "VERIFIED" },
    approved: true,
    familyMembers: 4,
    headDetails: true,
  });
  assert.deepEqual([done.percent, done.next], [100, null]);
  const student = profileCompletion({ hasEmail: true, hasPhoto: true, registration: null, approved: true, familyMembers: null, headDetails: true });
  assert.equal(student.percent, 100);
  assert.equal(
    student.steps.some((step) => step.key === "familyMembers"),
    false,
  );
});

test("birthDateError: a real past date with the minimum age for the registration type", () => {
  const today = "2026-11-14";
  assert.equal(birthDateError("2026-11-14", "FAMILY", today), DOB_ERRORS.notPast, "today is not a date of birth");
  assert.equal(birthDateError("2027-01-01", "STUDENT", today), DOB_ERRORS.notPast);
  assert.equal(birthDateError("2026-02-30", "FAMILY", today), DOB_ERRORS.invalid);
  assert.equal(birthDateError("14-11-2000", "FAMILY", today), DOB_ERRORS.invalid);
  assert.equal(birthDateError("1906-11-13", "FAMILY", today), DOB_ERRORS.tooOld);
  assert.equal(birthDateError("1906-11-14", "FAMILY", today), null, "exactly 120 years");
  assert.equal(birthDateError("2008-11-15", "FAMILY", today), DOB_ERRORS.FAMILY, "one day short of 18");
  assert.equal(birthDateError("2008-11-14", "FAMILY", today), null, "18 today");
  assert.equal(birthDateError("2023-11-15", "STUDENT", today), DOB_ERRORS.STUDENT);
  assert.equal(birthDateError("2010-05-01", "STUDENT", today), DOB_ERRORS.STUDENT, "a 16-year-old can't register as a student");
  assert.equal(birthDateError("2008-11-15", "STUDENT", today), DOB_ERRORS.STUDENT, "one day short of 18");
  assert.equal(birthDateError("2008-11-14", "STUDENT", today), null, "18 today");
});

test("a member/student birth date must be a real date before today (India time)", () => {
  assert.equal(isPastBirthDate("2026-11-13", "2026-11-14"), true);
  assert.equal(isPastBirthDate("2026-11-14", "2026-11-14"), false); // today
  assert.equal(isPastBirthDate("2026-11-15", "2026-11-14"), false); // tomorrow
  assert.equal(isPastBirthDate("2023-02-30", "2026-11-14"), false); // not a date
  assert.equal(isPastBirthDate("1850-01-01", "2026-11-14"), false);
  assert.equal(isPastBirthDate("2010-05-06T00:00:00.000Z", "2026-11-14"), true); // stored date-times read as their date
});

test("the mobile step is done only for a proven mobile number (not an admin without one, nor an emailed-code number)", () => {
  const base = { hasEmail: true, hasPhoto: false, registration: null, approved: false, familyMembers: null, headDetails: false };
  assert.equal(profileCompletion({ ...base, mobileVerified: false }).steps[0].done, false);
  assert.equal(profileCompletion({ ...base, mobileVerified: true }).steps[0].done, true);
  // No WhatsApp / SMS provider: the step can't be done, so it isn't asked for.
  const noProvider = profileCompletion({ ...base, mobileVerified: null });
  assert.equal(
    noProvider.steps.some((step) => step.key === "mobileVerified"),
    false,
  );
  assert.notEqual(noProvider.next?.key, "mobileVerified");
});

test("student education: school classes are refused, courses after 12th pass", () => {
  for (const value of ["LKG", "ukg", "1st", "10th", "12th", "12", "12th Science", "Class 9", "nursery"]) assert.equal(isSchoolClass(value), true, value);
  for (const value of ["B.Tech / B.E. (Computer Science)", "MBBS", "Graduate (Pursuing)", "ITI", "B.Sc.", "", null, undefined])
    assert.equal(isSchoolClass(value), false, String(value));
});

test("the other contact is optional: signed up with email → mobile optional; with mobile → email optional", () => {
  const base = { hasPhoto: true, registration: null, approved: false, familyMembers: null, headDetails: true };
  const byEmail = profileCompletion({ ...base, hasEmail: true, mobileVerified: false, signedUpWith: "EMAIL" });
  const mobile = byEmail.steps.find((step) => step.key === "mobileVerified");
  assert.deepEqual([mobile?.optional, mobile?.done], [true, false]);
  assert.notEqual(byEmail.next?.key, "mobileVerified", "an optional step is never the next step");
  const byMobile = profileCompletion({ ...base, hasEmail: false, mobileVerified: true, signedUpWith: "MOBILE" });
  assert.equal(byMobile.steps.find((step) => step.key === "email")?.optional, true);
  assert.notEqual(byMobile.next?.key, "email");
  // Optional steps don't count: the same profile is as complete with or without the other contact.
  assert.equal(byEmail.percent, profileCompletion({ ...base, hasEmail: true, mobileVerified: true, signedUpWith: "EMAIL" }).percent);
  assert.equal(byMobile.percent, profileCompletion({ ...base, hasEmail: true, mobileVerified: true, signedUpWith: "MOBILE" }).percent);
  // Without a sign-up contact both stay required.
  const neither = profileCompletion({ ...base, hasEmail: false, mobileVerified: false, signedUpWith: null });
  assert.equal(neither.steps.filter((step) => step.optional).length, 0);
});

test("a proven sign-up contact: a verified mobile or an email", async () => {
  const { hasProvenContact } = await import("./registrations.service.js");
  assert.equal(hasProvenContact({ phone: "9876500001", phoneVerified: true, email: null }), true);
  assert.equal(hasProvenContact({ phone: null, phoneVerified: false, email: "a@b.in" }), true);
  assert.equal(hasProvenContact({ phone: "9876500001", phoneVerified: false, email: null }), false);
});

test("current address cities: the new cities are listed and each gets its own state", async () => {
  const { CITIES, stateOfCity } = await import("./registration.rules.js");
  for (const city of ["Ratlam", "Mandsaur", "Khandwa", "Dhar", "Burhanpur", "Bhopal", "Pune", "Bangalore", "Mumbai", "Hyderabad", "Noida", "Delhi"])
    assert.ok((CITIES as readonly string[]).includes(city), city);
  assert.equal(CITIES.at(-1), "Other", "Other stays last");
  assert.deepEqual(["Indore", "Ratlam", "Bhopal", "Pune", "Mumbai", "Bangalore", "Hyderabad", "Noida", "Delhi", "Other"].map(stateOfCity), [
    "Madhya Pradesh",
    "Madhya Pradesh",
    "Madhya Pradesh",
    "Maharashtra",
    "Maharashtra",
    "Karnataka",
    "Telangana",
    "Uttar Pradesh",
    "Delhi",
    null,
  ]);
});
