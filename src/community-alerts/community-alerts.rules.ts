import { EMAIL_PATTERN, normalizeMobile } from "../common/utils/text.js";

// Community alerts (owner, 2026-12-30): who gets a blood requirement or a travel request, and the messages.
export const ALERT_KINDS = ["BLOOD_REQUEST", "TRAVEL_REQUEST"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export type AlertRecipient = { name: string | null; email: string | null; mobile: string | null };
export type AlertMessage = {
  subject: string;
  html: string;
  text: string;
  // The WhatsApp notice (one variable: the whole text) when no DLT SMS flow is set up.
  whatsapp: string;
  smsTemplateId?: string;
  smsVars: Record<string, string>;
};

// How many requests a member may send in 24 hours (each one reaches every family head).
export const ALERTS_PER_DAY = 3;
export const ALERTS_PER_DAY_ERROR = `You can send at most ${ALERTS_PER_DAY} requests in 24 hours. Please wait, or call the Sangathan.`;

const cleanEmail = (value: string | null | undefined) => {
  const email = String(value ?? "")
    .trim()
    .toLowerCase();
  return EMAIL_PATTERN.test(email) ? email : null;
};
const cleanMobile = (value: string | null | undefined) => {
  const mobile = normalizeMobile(value);
  return /^[6-9]\d{9}$/.test(mobile) ? mobile : null;
};

// One message per person: contacts are cleaned (a 10-digit Indian mobile, a valid email), and a mobile or email seen
// before is not used again (a head who is also a donor gets one email and one SMS). Excluded contacts (the person who
// asked) are left out. Rows with neither contact are dropped.
export function uniqueRecipients(rows: AlertRecipient[], exclude: { emails?: (string | null)[]; mobiles?: (string | null)[] } = {}): AlertRecipient[] {
  const seenEmails = new Set((exclude.emails ?? []).map(cleanEmail).filter(Boolean) as string[]);
  const seenMobiles = new Set((exclude.mobiles ?? []).map(cleanMobile).filter(Boolean) as string[]);
  const out: AlertRecipient[] = [];
  for (const row of rows) {
    let email = cleanEmail(row.email);
    let mobile = cleanMobile(row.mobile);
    if (email && seenEmails.has(email)) email = null;
    if (mobile && seenMobiles.has(mobile)) mobile = null;
    if (!email && !mobile) continue;
    if (email) seenEmails.add(email);
    if (mobile) seenMobiles.add(mobile);
    out.push({ name: row.name?.trim() || null, email, mobile });
  }
  return out;
}

const esc = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

// A simple bilingual alert email: a heading, the details as a table, a call to action and the footer.
export function alertEmail(input: { title: string; intro: string; rows: [string, string][]; action: string; link: string; linkLabel: string }) {
  const rows = input.rows
    .filter(([, value]) => value)
    .map(
      ([label, value]) =>
        `<tr><td style="padding:6px 12px;color:#555;white-space:nowrap">${esc(label)}</td><td style="padding:6px 12px;font-weight:600">${esc(value)}</td></tr>`,
    )
    .join("");
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #eadfc8;border-radius:12px;overflow:hidden">` +
    `<div style="background:#7a1f2b;color:#fff;padding:16px 20px;font-size:18px;font-weight:700">${esc(input.title)}</div>` +
    `<div style="padding:16px 20px"><p style="margin:0 0 12px">${esc(input.intro)}</p><table style="border-collapse:collapse;width:100%;background:#fffaf0">${rows}</table>` +
    `<p style="margin:16px 0 8px">${esc(input.action)}</p><p><a href="${esc(input.link)}" style="display:inline-block;background:#7a1f2b;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none">${esc(input.linkLabel)}</a></p></div>` +
    `<div style="padding:10px 20px;background:#f7f1e3;color:#777;font-size:12px">Nimad Patidar Sangathan, Indore · निमाड़ पाटीदार संगठन, इंदौर</div></div>`;
  const text = [
    input.title,
    "",
    input.intro,
    "",
    ...input.rows.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`),
    "",
    input.action,
    input.link,
  ].join("\n");
  return { html, text };
}
