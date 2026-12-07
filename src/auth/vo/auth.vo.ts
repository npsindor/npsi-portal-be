import { ApiProperty } from "@nestjs/swagger";
import type { LoginAccount } from "../../common/eligibility/login-account.js";
import type { UserRow } from "../../common/session/session.service.js";

// The only user fields the API ever returns.
export class PublicUserVo {
  @ApiProperty({ example: "5f0c…" }) id: string;
  @ApiProperty({ example: "member@example.com", nullable: true }) email: string | null;
  @ApiProperty({ type: "string", example: "Ram Patidar", nullable: true }) fullName: string | null;
  @ApiProperty({ example: "9876543210", nullable: true }) phone: string | null;
  @ApiProperty({ description: "The mobile number was proven with a code sent to it (WhatsApp / SMS)" }) phoneVerified: boolean;
  @ApiProperty({ example: "user", enum: ["user", "admin"], nullable: true }) role: string | null;
  @ApiProperty({ type: "string", nullable: true, description: "Profile photo URL" }) photoUrl: string | null;
  @ApiProperty({ description: "false for an account created with a code only: Settings sets a first password without a current one" })
  hasPassword: boolean;

  static from(user: UserRow): PublicUserVo {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      phoneVerified: Boolean(user.phone && user.phoneVerified),
      role: user.role,
      photoUrl: user.photoUrl,
      hasPassword: Boolean(user.passwordHash),
    };
  }
}

// Which portal the account belongs to, decided by the server from the registration records.
export class AccountVo {
  @ApiProperty({ enum: ["ADMIN", "FAMILY", "STUDENT", "NONE"], description: "NONE: no family or student registration yet" }) type: string;
  @ApiProperty({ enum: ["ACTIVE", "PENDING", "CORRECTION_REQUIRED", "REJECTED", "SUSPENDED", "INACTIVE", "NONE"] }) status: string;

  static from(account: LoginAccount): AccountVo {
    return { type: account.type, status: account.status };
  }
}

// The admin work this account may do (super admin: everything); null for an ordinary member.
export class AdminAccessSummaryVo {
  @ApiProperty() superAdmin: boolean;
  @ApiProperty({ type: String, isArray: true, example: ["REGISTRATIONS", "FAMILIES"] }) areas: string[];
  @ApiProperty() allVillages: boolean;
  @ApiProperty({ type: String, isArray: true }) villages: string[];
}

export class MeVo extends PublicUserVo {
  @ApiProperty({ type: AccountVo }) account: AccountVo;
  @ApiProperty({ type: AdminAccessSummaryVo, nullable: true }) adminAccess: AdminAccessSummaryVo | null;
}

// GET /auth/sessions/current: always 200, so a visitor who is not logged in is not an error.
export class CurrentSessionVo {
  @ApiProperty({ type: MeVo, nullable: true, description: "The logged-in user, or null when there is no valid session" }) user: MeVo | null;
}

export class RegistrationVo {
  @ApiProperty({ type: PublicUserVo }) user: PublicUserVo;
  @ApiProperty({ example: true }) requiresOtp: true;
}

// The session token travels only in the httpOnly `npsi_session` cookie (30 days), never in the body,
// so no script on the page can read it.
export class SessionVo {
  @ApiProperty({ type: PublicUserVo }) user: PublicUserVo;
  @ApiProperty({ type: AccountVo, required: false, description: "Password and email-code sign-in: the account's portal and status" }) account?: AccountVo;
}

// What the service hands the controller: the session plus its token, which the controller puts in the cookie.
export type IssuedSession = SessionVo & { accessToken: string };

// POST /auth/signups: the session, and for a mobile sign-up whether the code to confirm the email was sent.
export class SignUpSessionVo extends SessionVo {
  @ApiProperty({ required: false, description: "Mobile sign-up: a code went to the email; confirm it with POST /auth/email-changes/confirmations" })
  emailCodeSent?: boolean;
}

export class InvitationVo {
  @ApiProperty({ example: true }) ok: true;
  @ApiProperty({ example: "new.member@example.com" }) username: string;
  @ApiProperty({
    example: "NPS@a1B2c3D4!",
    description: "Temporary password, also emailed; null when the account already had its own password",
    nullable: true,
    type: String,
  })
  password: string | null;
}

export class EmailChangeVo {
  @ApiProperty({ example: true }) ok: true;
  @ApiProperty({ example: 600 }) expiresInSeconds: number;
}

export class MobileOtpVo {
  @ApiProperty({ example: true }) ok: true;
  @ApiProperty({ enum: ["WHATSAPP", "SMS", "EMAIL", "DEV"], description: "Where the code was sent" }) channel: string;
  @ApiProperty({ example: 600 }) expiresInSeconds: number;
}

export class MobileVerificationVo {
  @ApiProperty({ description: "Single-use token for registration or password reset, valid 15 minutes" }) verificationToken: string;
}

export class LoginCodeVo {
  @ApiProperty({ example: true }) ok: true;
  @ApiProperty({ enum: ["WHATSAPP", "SMS", "EMAIL", "DEV"], description: "Where the code was sent" }) channel: string;
  @ApiProperty({ example: 600 }) expiresInSeconds: number;
  @ApiProperty({
    required: false,
    enum: ["MOBILE", "EMAIL"],
    isArray: true,
    description: "Both mobile and email asked for: where a code went (each has its own code)",
  })
  sentTo?: ("MOBILE" | "EMAIL")[];
}

// The code was right: an existing account is logged in (session cookie set), or a new mobile number may create one.
export class LoginCodeResultVo {
  @ApiProperty({ enum: ["LOGGED_IN", "NEW_ACCOUNT"] }) status: "LOGGED_IN" | "NEW_ACCOUNT";
  @ApiProperty({ type: PublicUserVo, required: false }) user?: PublicUserVo;
  @ApiProperty({ type: AccountVo, required: false }) account?: AccountVo;
  @ApiProperty({ required: false, description: "NEW_ACCOUNT: send it to POST /auth/signups with the name (valid 15 minutes)" })
  verificationToken?: string;
  @ApiProperty({ required: false, enum: ["MOBILE", "EMAIL"], description: "Which contact's code was entered (send it to POST /auth/signups)" })
  verifiedWith?: "MOBILE" | "EMAIL";
}
export type LoginCodeResult = LoginCodeResultVo & { accessToken?: string };
