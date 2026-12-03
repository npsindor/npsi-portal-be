import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { AppConfigService } from "../../config/app-config.service.js";
import { MessagingService } from "./messaging.service.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const service = (msg91: Record<string, unknown>) => new MessagingService({ msg91: { language: "en", ...msg91 } } as unknown as AppConfigService);

test("registration certificates go out by WhatsApp from the certificate number (+91 91798 56878)", async () => {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ type: "success" }), { status: 200 });
  }) as unknown as typeof fetch;
  const m = service({ authKey: "k", whatsappNumber: "918888888888", certificateNumber: "919179856878", certificateTemplate: "npsi_certificate" });
  assert.equal(m.certificateReady(), true);
  assert.equal(m.certificateSender(), "+91 91798 56878");
  assert.equal(await m.sendCertificate("9811100003", "Suresh Mukati", "https://api.example/cert.pdf", "c.pdf"), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.integrated_number, "919179856878", "not the general WhatsApp number");
  const template = (sent[0].body.payload as { template: { name: string; to_and_components: { to: string[] }[] } }).template;
  assert.equal(template.name, "npsi_certificate");
  assert.deepEqual(template.to_and_components[0].to, ["919811100003"]);
});

test("without the template (or MSG91 key) nothing is sent", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("{}");
  }) as unknown as typeof fetch;
  const m = service({ authKey: "k", certificateNumber: "919179856878" });
  assert.equal(m.certificateReady(), false);
  assert.equal(await m.sendCertificate("9811100003", "A", "u", "f"), false);
  assert.equal(calls, 0);
});
