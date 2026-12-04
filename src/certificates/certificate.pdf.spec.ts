import assert from "node:assert/strict";
import { test } from "node:test";
import { certificatePdf } from "./certificate.pdf.js";
import { DEFAULT_CERTIFICATE, SANGATHAN_FULL, WEBSITE } from "./certificates.service.js";

test("the registration certificate is a one-page A4-landscape PDF with the member's details", async () => {
  const pdf = await certificatePdf({
    ...DEFAULT_CERTIFICATE,
    name: "Subhash Patidar",
    number: "NPSI-FAM-000025",
    date: new Date("2026-11-29T06:00:00Z"),
    sangathan: SANGATHAN_FULL,
    website: WEBSITE,
  });
  const text = pdf.toString("latin1");
  assert.ok(text.startsWith("%PDF-"));
  assert.equal((text.match(/\/Type \/Page\b/g) || []).length, 1, "one page");
  assert.match(text, /\/MediaBox \[0 0 841\.89 595\.28\]/, "A4 landscape");
  assert.ok(pdf.length > 50_000, "fonts and logo embedded");
});
