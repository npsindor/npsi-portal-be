import path from "node:path";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvironmentVariables } from "./env.validation.js";
import { PROJECT_ROOT } from "./project-root.js";

// Typed accessors with exactly the legacy defaults. Values are read on every
// call (not cached) so tests can change process.env between cases.
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService<EnvironmentVariables, true>) {}

  private get(key: keyof EnvironmentVariables): string | undefined {
    return this.config.get(key, { infer: true }) ?? process.env[key];
  }

  get port(): number {
    return Number(this.get("API_PORT") || 4000);
  }
  // The daily birthday greeting job sends real emails / SMS to members, so it runs only on the live server
  // (APP_ENV=production) unless BIRTHDAY_GREETINGS_JOB says otherwise: "true" turns it on elsewhere, "false" turns it
  // off. A laptop or the test server (often a copy of real member data) never greets members by itself.
  get birthdayGreetingsJob(): boolean {
    const flag = this.get("BIRTHDAY_GREETINGS_JOB");
    if (flag === "true") return true;
    if (flag === "false") return false;
    return this.appEnv === "production";
  }
  // The API's public address (links in WhatsApp messages to the certificate PDF), e.g. https://api.npsindore.org.
  get publicApiUrl(): string | undefined {
    return this.get("PUBLIC_API_URL")?.replace(/\/$/, "");
  }
  get frontendUrl(): string {
    return (this.get("FRONTEND_URL") || "http://localhost:5173").replace(/\/+$/, "");
  }
  get adminEmails(): string[] {
    return (this.get("ADMIN_NOTIFICATION_EMAILS") || "info@npsindore.org,npsindor@gmail.com")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);
  }
  get uploadsDir(): string {
    const dir = this.get("UPLOADS_DIR");
    return dir ? path.resolve(dir) : path.join(PROJECT_ROOT, "uploads");
  }
  get trustProxy(): number | string {
    const value = this.get("TRUST_PROXY") || "1";
    return /^\d+$/.test(value) ? Number(value) : value;
  }
  get appEnv(): string {
    return this.get("APP_ENV") || "development";
  }
  // Administrators sign in with password + a code emailed to them. ADMIN_LOGIN_CODE=false turns the second step off
  // (automated tests; an emergency switch if email is down) — never leave it off on a live server.
  get adminLoginCode(): boolean {
    return this.get("ADMIN_LOGIN_CODE") !== "false";
  }
  get recaptchaSecret(): string | undefined {
    return this.get("RECAPTCHA_SECRET_KEY");
  }
  get database() {
    return {
      name: this.get("MYSQL_DATABASE") || "patidar_samaj",
      user: this.get("MYSQL_USER") || "root",
      password: this.get("MYSQL_PASSWORD") || "cdn123",
      host: this.get("MYSQL_HOST") || "localhost",
      port: Number(this.get("MYSQL_PORT") || 3306),
    };
  }
  get msg91() {
    return {
      authKey: this.get("MSG91_AUTH_KEY"),
      whatsappNumber: this.get("MSG91_WHATSAPP_NUMBER"),
      namespace: this.get("MSG91_WHATSAPP_NAMESPACE"),
      language: this.get("MSG91_WHATSAPP_LANGUAGE") || "en",
      otpTemplate: this.get("MSG91_WHATSAPP_OTP_TEMPLATE"),
      // Authentication templates with a "copy code" button need the code as a button parameter too.
      otpButton: this.get("MSG91_WHATSAPP_OTP_BUTTON") === "true",
      noticeTemplate: this.get("MSG91_WHATSAPP_NOTICE_TEMPLATE"),
      smsOtpTemplateId: this.get("MSG91_SMS_OTP_TEMPLATE_ID"),
      smsOtpVar: this.get("MSG91_SMS_OTP_VAR") || "otp",
      // OTP widget with the default template: SMS without our own DLT registration (MSG91 generates and checks the code).
      widgetId: this.get("MSG91_WIDGET_ID"),
      // Birthday SMS: a DLT-approved MSG91 flow (Indian operators deliver only registered templates); the member's name
      // goes in the variable MSG91_SMS_BIRTHDAY_VAR (default "name").
      smsBirthdayTemplateId: this.get("MSG91_SMS_BIRTHDAY_TEMPLATE_ID"),
      smsBirthdayVar: this.get("MSG91_SMS_BIRTHDAY_VAR") || "name",
      // Community alerts by SMS: DLT-approved MSG91 flows. Blood: variables group, hospital, city, phone, ref.
      // Travel: variables name, to, date, pickup, phone. Without them the alert goes by WhatsApp (notice template).
      smsBloodTemplateId: this.get("MSG91_SMS_BLOOD_TEMPLATE_ID"),
      smsTravelTemplateId: this.get("MSG91_SMS_TRAVEL_TEMPLATE_ID"),
      // WhatsApp template (document header + the member's name) for sending the registration certificate.
      certificateTemplate: this.get("MSG91_WHATSAPP_CERTIFICATE_TEMPLATE"),
      // The WhatsApp business number registration certificates are sent from (Sangathan's choice: +91 91798 56878);
      // it must be an integrated number in MSG91. Digits only, with the country code.
      certificateNumber: (this.get("MSG91_WHATSAPP_CERTIFICATE_NUMBER") || "919179856878").replace(/\D/g, ""),
    };
  }
  // Community alerts (blood requirement, travel request) to every family head / donor. Off unless the server sets
  // COMMUNITY_ALERTS_ENABLED=true, so local and test servers only count who would get them (DRY_RUN).
  get communityAlertsEnabled(): boolean {
    return this.get("COMMUNITY_ALERTS_ENABLED") === "true";
  }
  // Payment screenshots hold bank details: kept outside the public uploads folder.
  get paymentsDir(): string {
    const dir = this.get("PAYMENTS_PRIVATE_DIR");
    return dir ? path.resolve(dir) : path.join(path.dirname(this.uploadsDir), `${path.basename(this.uploadsDir)}-payments-private`);
  }
  // NPSI Funding's payment gateway. Test keys (rzp_test_…) take test payments only; live keys are added on the server
  // when the Sangathan's Razorpay account is approved. No keys: the module offers no online payment, except on a
  // developer machine / test server, where a built-in simulated gateway stands in (never in production).
  get razorpay() {
    return {
      keyId: this.get("RAZORPAY_KEY_ID") || undefined,
      keySecret: this.get("RAZORPAY_KEY_SECRET") || undefined,
      webhookSecret: this.get("RAZORPAY_WEBHOOK_SECRET") || undefined,
    };
  }
  get smtp() {
    const port = Number(this.get("SMTP_PORT") || 587);
    return {
      host: this.get("SMTP_HOST"),
      port,
      secure: port === 465,
      user: this.get("SMTP_USER"),
      pass: this.get("SMTP_PASS"),
      from: this.get("SMTP_FROM") || this.get("SMTP_USER"),
    };
  }
}
