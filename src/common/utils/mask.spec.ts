import assert from "node:assert/strict";
import { test } from "node:test";
import { forViewer, maskAddress, maskDob, maskEmail, maskPersonal, maskPhone } from "./mask.js";

test("phone, email, address and date of birth are partly masked", () => {
  assert.equal(maskPhone("9876543210"), "98******10");
  assert.equal(maskPhone("+91 98765-43210"), "98******10");
  assert.equal(maskPhone("12"), "****");
  assert.equal(maskEmail("ravi.patidar@gmail.com"), "ra****@gmail.com");
  assert.equal(maskEmail("a@x.in"), "a****@x.in");
  assert.equal(maskEmail("not-an-email"), "******");
  assert.equal(maskAddress("12 MG Road, Vijay Nagar"), "****, Vijay Nagar");
  assert.equal(maskAddress("House 5"), "****");
  assert.equal(maskDob("1989-12-02"), "1989-**-**");
});

test("maskPersonal masks nested members (also a JSON members list) and leaves everything else", () => {
  const row = {
    applicationId: "NPSI-APP-1",
    familyHeadName: "Ravi Patidar",
    mobile: "9876543210",
    email: "ravi@gmail.com",
    address: "12 MG Road, Indore",
    village: "Borawan",
    submittedDate: new Date("2026-01-02T00:00:00Z"),
    membersData: JSON.stringify([{ name: "Neha", dob: "2001-05-06", mobile: "9000000001" }]),
    family: { contactNumber: "9123456789", members: [{ name: "Sita", dob: "1990-01-01", email: "sita@x.in", guardianMobile: "9988776655" }] },
  };
  const masked = maskPersonal(row);
  assert.deepEqual(
    [masked.mobile, masked.email, masked.address, masked.village, masked.familyHeadName],
    ["98******10", "ra****@gmail.com", "****, Indore", "Borawan", "Ravi Patidar"],
  );
  assert.equal((masked.submittedDate as Date).toISOString(), "2026-01-02T00:00:00.000Z");
  assert.deepEqual(JSON.parse(masked.membersData), [{ name: "Neha", dob: "2001-**-**", mobile: "90******01" }]);
  assert.deepEqual(masked.family, {
    contactNumber: "91******89",
    members: [{ name: "Sita", dob: "1990-**-**", email: "si****@x.in", guardianMobile: "99******55" }],
  });
  assert.equal(row.mobile, "9876543210", "the original is not changed");
  assert.equal(maskPersonal({ mobile: null, email: "" }).mobile, null);
  assert.equal(forViewer(true, row), row);
  assert.equal(forViewer(false, row).mobile, "98******10");
});
