import { Injectable } from "@nestjs/common";
import { AppConfigService } from "../../config/app-config.service.js";

const MSG91_BASE = "https://control.msg91.com/api/v5";
const WIDGET_BASE = "https://api.msg91.com/api/v5/widget";
const TIMEOUT_MS = 10_000;

export type OtpChannel = "WHATSAPP" | "SMS";

// WhatsApp (and SMS fallback) through MSG91. Templates must be approved in the MSG91 panel:
//  - OTP: one body variable (the code); with MSG91_WHATSAPP_OTP_BUTTON=true also a copy-code button;
//  - notice: one body variable (the whole message text);
//  - SMS OTP: a DLT-approved flow whose variable is named MSG91_SMS_OTP_VAR (default "otp");
//  - or, without DLT of our own, an OTP widget (MSG91_WIDGET_ID) with MSG91's default SMS template: MSG91 creates the
//    code and checks it (sendWidgetOtp / verifyWidgetOtp), so we never see that code.
// Nothing here throws for "not configured"; callers decide what to fall back to.
@Injectable()
export class MessagingService {
  constructor(private readonly config: AppConfigService) {}

  private get whatsappReady(): boolean {
    const m = this.config.msg91;
    return Boolean(m.authKey && m.whatsappNumber);
  }
  otpConfigured(): boolean {
    const m = this.config.msg91;
    return Boolean((this.whatsappReady && m.otpTemplate) || (m.authKey && m.smsOtpTemplateId) || this.widgetReady);
  }
  get widgetReady(): boolean {
    const m = this.config.msg91;
    return Boolean(m.authKey && m.widgetId);
  }

  // The channel that delivered the code, or null when none is configured or every channel failed.
  async sendOtp(mobile10: string, code: string): Promise<OtpChannel | null> {
    const m = this.config.msg91;
    if (this.whatsappReady && m.otpTemplate) {
      const components: Record<string, { type: string; value: string; subtype?: string }> = { body_1: { type: "text", value: code } };
      if (m.otpButton) components.button_1 = { subtype: "url", type: "text", value: code };
      if (await this.whatsappTemplate(mobile10, m.otpTemplate, components)) return "WHATSAPP";
    }
    if (m.authKey && m.smsOtpTemplateId) {
      const sent = await this.post("/flow/", {
        template_id: m.smsOtpTemplateId,
        short_url: "0",
        recipients: [{ mobiles: `91${mobile10}`, [m.smsOtpVar]: code }],
      });
      if (sent) return "SMS";
    }
    return null;
  }

  // MSG91's OTP widget sends its own code by SMS. Returns MSG91's request id (needed to check the code), or null.
  async sendWidgetOtp(mobile10: string): Promise<string | null> {
    if (!this.widgetReady) return null;
    const result = await this.widget("sendOtp", { widgetId: this.config.msg91.widgetId, identifier: `91${mobile10}` });
    return result.ok && typeof result.message === "string" && result.message ? result.message : null;
  }

  // Checks a code MSG91's widget sent: true when right, false when MSG91 refused it (wrong, expired or too many tries),
  // null when MSG91 could not be reached (the caller must not count that against the user).
  async verifyWidgetOtp(requestId: string, code: string): Promise<boolean | null> {
    if (!this.widgetReady) return null;
    const result = await this.widget("verifyOtp", { widgetId: this.config.msg91.widgetId, reqId: requestId, otp: code });
    if (result.unreachable) return null;
    return result.ok;
  }

  private async widget(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; unreachable: boolean; message?: unknown }> {
    try {
      const response = await fetch(`${WIDGET_BASE}/${path}`, {
        method: "POST",
        headers: { authkey: this.config.msg91.authKey as string, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const result = (await response.json().catch(() => ({}))) as { type?: string; message?: unknown; code?: unknown };
      const ok = response.ok && result.type === "success";
      // Never log the number, the code or the request id; the status and MSG91's error code are enough to diagnose.
      if (!ok) console.error(`[msg91] widget/${path} failed with HTTP ${response.status}${result.code ? ` (code ${result.code})` : ""}`);
      return { ok, unreachable: response.status >= 500, message: result.message };
    } catch (error) {
      console.error(`[msg91] widget/${path} failed:`, error instanceof Error ? error.message : error);
      return { ok: false, unreachable: true };
    }
  }

  // How a birthday greeting reaches a mobile: "SMS" (DLT-approved birthday flow; its text is fixed by the template),
  // "WHATSAPP" (the notice template with the admin's text), or null when neither is set up.
  birthdayChannel(): "SMS" | "WHATSAPP" | null {
    const m = this.config.msg91;
    if (m.authKey && m.smsBirthdayTemplateId) return "SMS";
    if (this.whatsappReady && m.noticeTemplate) return "WHATSAPP";
    return null;
  }

  // Sends the birthday greeting to a mobile: the DLT SMS flow with the name, else WhatsApp with the full text.
  async sendBirthday(mobile10: string, name: string, text: string): Promise<"SMS" | "WHATSAPP" | null> {
    if (!/^[6-9]\d{9}$/.test(mobile10)) return null;
    const m = this.config.msg91;
    const channel = this.birthdayChannel();
    if (channel === "SMS") {
      const sent = await this.post("/flow/", {
        template_id: m.smsBirthdayTemplateId,
        short_url: "0",
        recipients: [{ mobiles: `91${mobile10}`, [m.smsBirthdayVar]: name.slice(0, 30) }],
      });
      return sent ? "SMS" : null;
    }
    if (channel === "WHATSAPP") return (await this.sendNotice(mobile10, text)) ? "WHATSAPP" : null;
    return null;
  }

  // Community alerts (owner, 2026-12-30): how an alert reaches a mobile — "SMS" when its DLT flow is set up, else
  // "WHATSAPP" (the notice template with the full text), else null.
  alertChannel(smsTemplateId: string | undefined): "SMS" | "WHATSAPP" | null {
    const m = this.config.msg91;
    if (m.authKey && smsTemplateId) return "SMS";
    if (this.whatsappReady && m.noticeTemplate) return "WHATSAPP";
    return null;
  }

  // Sends one alert: the DLT flow with its variables (each cut to 30 characters, the usual DLT variable limit), or the
  // WhatsApp notice with the full text.
  async sendAlert(mobile10: string, smsTemplateId: string | undefined, vars: Record<string, string>, text: string): Promise<boolean> {
    if (!/^[6-9]\d{9}$/.test(mobile10)) return false;
    const channel = this.alertChannel(smsTemplateId);
    if (channel === "SMS") {
      const values = Object.fromEntries(Object.entries(vars).map(([key, value]) => [key, String(value).slice(0, 30)]));
      return this.post("/flow/", { template_id: smsTemplateId, short_url: "0", recipients: [{ mobiles: `91${mobile10}`, ...values }] });
    }
    if (channel === "WHATSAPP") return this.sendNotice(mobile10, text);
    return false;
  }

  // WhatsApp document message with the registration certificate (an approved MSG91 template with a document header,
  // MSG91_WHATSAPP_CERTIFICATE_TEMPLATE, body variable = the member's name). False when not set up or not delivered.
  certificateReady(): boolean {
    const m = this.config.msg91;
    return Boolean(m.authKey && m.certificateNumber && m.certificateTemplate);
  }
  // The number certificates go out from, as people see it: "+91 91798 56878".
  certificateSender(): string {
    const digits = this.config.msg91.certificateNumber;
    const local = digits.slice(-10);
    return `+${digits.slice(0, -10) || "91"} ${local.slice(0, 5)} ${local.slice(5)}`;
  }
  async sendCertificate(mobile10: string, name: string, pdfUrl: string, filename: string): Promise<boolean> {
    if (!/^[6-9]\d{9}$/.test(mobile10) || !this.certificateReady()) return false;
    return this.whatsappTemplate(
      mobile10,
      this.config.msg91.certificateTemplate as string,
      { header_1: { type: "document", value: pdfUrl, filename }, body_1: { type: "text", value: name.slice(0, 60) } },
      this.config.msg91.certificateNumber,
    );
  }

  // Best-effort WhatsApp notice (status updates). False when not configured or not delivered.
  async sendNotice(mobile10: string | null | undefined, text: string): Promise<boolean> {
    const m = this.config.msg91;
    if (!mobile10 || !/^[6-9]\d{9}$/.test(mobile10) || !this.whatsappReady || !m.noticeTemplate) return false;
    return this.whatsappTemplate(mobile10, m.noticeTemplate, { body_1: { type: "text", value: text.slice(0, 1000) } });
  }

  // from: the business number to send from (the certificate number); the general WhatsApp number otherwise.
  private whatsappTemplate(mobile10: string, name: string, components: Record<string, unknown>, from?: string): Promise<boolean> {
    const m = this.config.msg91;
    return this.post("/whatsapp/whatsapp-outbound-message/bulk/", {
      integrated_number: from || m.whatsappNumber,
      content_type: "template",
      payload: {
        messaging_product: "whatsapp",
        type: "template",
        template: {
          name,
          language: { code: m.language, policy: "deterministic" },
          ...(m.namespace ? { namespace: m.namespace } : {}),
          to_and_components: [{ to: [`91${mobile10}`], components }],
        },
      },
    });
  }

  private async post(path: string, body: unknown): Promise<boolean> {
    const authKey = this.config.msg91.authKey;
    if (!authKey) return false;
    try {
      const response = await fetch(`${MSG91_BASE}${path}`, {
        method: "POST",
        headers: { authkey: authKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const result = (await response.json().catch(() => ({}))) as { type?: string; status?: string; hasError?: boolean };
      const ok = response.ok && result.type !== "error" && result.status !== "fail" && result.hasError !== true;
      // Never log the message body or number (PII / OTP); the status is enough to diagnose.
      if (!ok) console.error(`[msg91] ${path} failed with HTTP ${response.status}`);
      return ok;
    } catch (error) {
      console.error(`[msg91] ${path} failed:`, error instanceof Error ? error.message : error);
      return false;
    }
  }
}
