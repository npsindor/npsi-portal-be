// The Sangathan's birthday greeting: built-in texts (Admin → Birthday Greetings can replace them), the placeholders
// they may use, and the branded email (logo, festive banner, the admin's text). The admin edits plain text, never
// HTML: every value is escaped, blank lines start a new paragraph.

export const SANGATHAN = "निमाड़ पाटीदार संगठन, इंदौर";
const TAGLINE = "एकता • सहयोग • सम्मान • पारदर्शिता";

export const DEFAULT_GREETING = {
  emailSubject: "🎂 जन्मदिन की हार्दिक शुभकामनाएँ, {name} जी!",
  emailBody: [
    "प्रिय {name} जी,",
    "",
    "{sangathan} परिवार की ओर से आपको जन्मदिन की हार्दिक बधाई एवं अनंत शुभकामनाएँ! 🎉",
    "",
    "ईश्वर आपको उत्तम स्वास्थ्य, सुख, समृद्धि और सफलता प्रदान करे। आपका जीवन खुशियों से भरा रहे और आप सदैव प्रगति के पथ पर अग्रसर रहें।",
    "",
    "आपका यह विशेष दिन मंगलमय हो।",
    "",
    "सादर शुभकामनाओं सहित,",
    "{sangathan}",
  ].join("\n"),
  smsText: "जन्मदिन की हार्दिक शुभकामनाएँ {name} जी! {sangathan} परिवार की ओर से आपको सुख, स्वास्थ्य और समृद्धि की कामना। 🎂",
};

export const PLACEHOLDERS = ["{name}", "{firstName}", "{sangathan}"] as const;

const esc = (value: unknown): string =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }) as Record<string, string>)[ch]);

const tidy = (value: string): string => value.replace(/\s+/g, " ").trim();

// {name} → the birthday member's name; {firstName} → its first word; {sangathan} → the Sangathan's name.
export const fill = (template: string, name: string): string => {
  const full = tidy(name);
  return template
    .replace(/\{name\}/g, full)
    .replace(/\{firstName\}/g, full.split(" ")[0] || full)
    .replace(/\{sangathan\}/g, SANGATHAN);
};

export interface GreetingTexts {
  emailSubject: string;
  emailBody: string;
  smsText: string;
}

export const renderGreetingEmail = (texts: GreetingTexts, name: string, logoUrl: string): { subject: string; html: string; text: string } => {
  const subject = tidy(fill(texts.emailSubject, name)).slice(0, 200);
  const body = fill(texts.emailBody, name);
  const paragraphs = body
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p style="margin:0 0 14px;">${esc(block).replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
  const html = `
<div style="background:#F7F3EA;padding:28px 12px;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E6C86E;">
    <div style="background:#102A43;padding:22px 20px 18px;text-align:center;">
      <img src="${esc(logoUrl)}" width="96" height="96" alt="${esc(SANGATHAN)}" style="display:block;margin:0 auto 10px;width:96px;height:96px;border-radius:12px;border:2px solid #D4AF37;" />
      <div style="color:#D4AF37;font-size:19px;font-weight:bold;">${esc(SANGATHAN)}</div>
      <div style="color:#E6C86E;font-size:12px;margin-top:4px;">${esc(TAGLINE)}</div>
    </div>
    <div style="background:linear-gradient(135deg,#7A1F2B,#B23A48);background-color:#8E2A36;padding:26px 20px;text-align:center;color:#ffffff;">
      <div style="font-size:34px;line-height:1;">🎂 🎉 🎈</div>
      <div style="font-size:24px;font-weight:bold;margin-top:10px;color:#FFE7A3;">जन्मदिन की हार्दिक शुभकामनाएँ</div>
      <div style="font-size:15px;margin-top:6px;color:#ffffff;">Happy Birthday, ${esc(tidy(name))}!</div>
    </div>
    <div style="padding:26px 24px 8px;color:#102A43;font-size:15px;line-height:1.8;">
      ${paragraphs}
    </div>
    <div style="padding:0 24px 24px;text-align:center;font-size:26px;">✨ 🙏 ✨</div>
    <div style="background:#F7F9FC;padding:14px 20px;text-align:center;color:#6b7280;font-size:12px;">
      ${esc(SANGATHAN)} • ${esc(TAGLINE)}
    </div>
  </div>
</div>`;
  return { subject, html, text: `${body}\n\n— ${SANGATHAN}` };
};

export const renderGreetingSms = (texts: GreetingTexts, name: string): string => tidy(fill(texts.smsText, name)).slice(0, 500);
