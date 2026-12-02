import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GREETING, fill, renderGreetingEmail, renderGreetingSms, SANGATHAN } from "./birthday-greeting.template.js";

test("placeholders: the birthday member's name, first name and the Sangathan", () => {
  assert.equal(fill("{name} / {firstName} / {sangathan}", "  Drashti   Patidar "), `Drashti Patidar / Drashti / ${SANGATHAN}`);
});

test("the email carries the logo, the member's name, the admin's paragraphs, and escapes any markup", () => {
  const { subject, html, text } = renderGreetingEmail(
    { ...DEFAULT_GREETING, emailBody: "Dear {name},\n\nLine one\nline two <script>x</script>" },
    "Krishna <b>Patidar</b>",
    "https://npsindore.org/assets/logo-BlIkw541.png",
  );
  assert.match(subject, /Krishna <b>Patidar<\/b>/, "the subject is plain text (mail clients don't render it)");
  assert.ok(html.includes('src="https://npsindore.org/assets/logo-BlIkw541.png"'));
  assert.ok(html.includes("Happy Birthday, Krishna &lt;b&gt;Patidar&lt;/b&gt;!"));
  assert.ok(html.includes("Line one<br/>line two &lt;script&gt;x&lt;/script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.equal((html.match(/<p style/g) || []).length, 2, "a blank line starts a new paragraph");
  assert.ok(text.startsWith("Dear Krishna <b>Patidar</b>,"));
});

test("the SMS text is filled and kept to 500 characters", () => {
  assert.equal(renderGreetingSms({ ...DEFAULT_GREETING, smsText: "Happy Birthday {firstName}!" }, "Neha Patidar"), "Happy Birthday Neha!");
  assert.equal(renderGreetingSms({ ...DEFAULT_GREETING, smsText: "x".repeat(600) }, "A").length, 500);
});
