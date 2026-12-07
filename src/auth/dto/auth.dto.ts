import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional } from "class-validator";
import { OptionalText } from "../../common/validation/fields.js";

// Request DTOs for the auth endpoints. Every field is optional at the DTO
// level on purpose: the services validate them with the exact legacy error
// messages and status codes, so stricter DTO rules would change behavior.
// The DTOs document the contract and whitelist the accepted fields.

export class RegisterDto {
  @ApiPropertyOptional({ example: "member@example.com" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ example: "secret1", minLength: 8 }) @IsOptional() password?: string;
  @ApiPropertyOptional({ example: "Ram Patidar" }) @IsOptional() fullName?: string;
  @ApiPropertyOptional({ example: "9876543210", description: "10-digit Indian mobile starting 6-9" }) @IsOptional() phone?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token (required when the server has a secret configured)" }) @IsOptional() recaptchaToken?: string;
}

export class VerifyOtpDto {
  @ApiPropertyOptional({ example: "member@example.com", description: "The account's email (an administrator may give the mobile they logged in with)" })
  @IsOptional()
  email?: string;
  @ApiPropertyOptional({ example: "123456" }) @IsOptional() otpCode?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token (required when the server has a secret configured)" }) @IsOptional() recaptchaToken?: string;
  @ApiPropertyOptional({
    enum: ["FAMILY", "STUDENT"],
    default: "FAMILY",
    description: "Login portal. The server checks it against the account's own registration and refuses the other portal.",
  })
  @IsOptional()
  portal?: string;
}

export class EmailDto {
  @ApiPropertyOptional({ example: "member@example.com" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token (required when the server has a secret configured)" }) @IsOptional() recaptchaToken?: string;
}

export class LoginDto {
  @ApiPropertyOptional({ example: "member@example.com", description: "Email or mobile; `phone` or `username` are accepted too" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() phone?: string;
  @ApiPropertyOptional({ example: "member@example.com" }) @IsOptional() username?: string;
  @ApiPropertyOptional({ example: "secret1" }) @IsOptional() password?: string;
  @ApiPropertyOptional({
    enum: ["FAMILY", "STUDENT"],
    default: "FAMILY",
    description: "Login portal. The server checks it against the account's own registration and refuses the other portal.",
  })
  @IsOptional()
  portal?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token (required when the server has a secret configured)" }) @IsOptional() recaptchaToken?: string;
}

export class ResetPasswordDto {
  @ApiPropertyOptional({ description: "Token from the reset email" }) @IsOptional() resetToken?: string;
  @ApiPropertyOptional({ example: "9876543210", description: "Mobile reset: the verified mobile (with verificationToken instead of resetToken)" })
  @IsOptional()
  phone?: string;
  @ApiPropertyOptional({ description: "Mobile reset: token from POST /auth/mobile-otps/verifications (purpose RESET)" })
  @IsOptional()
  verificationToken?: string;
  @ApiPropertyOptional({ example: "newSecret1", minLength: 8 }) @IsOptional() newPassword?: string;
}

export class InviteDto {
  @ApiPropertyOptional({ example: "new.member@example.com" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ enum: ["user", "admin"], default: "user" }) @IsOptional() role?: string;
  @ApiPropertyOptional({ example: "Ram Patidar" }) @IsOptional() fullName?: string;
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() phone?: string;
}

// The logged-in user's own profile; omitted fields stay as they are.
export class UpdateMeDto {
  @OptionalText(255, { description: "Full name" })
  fullName?: string | null;

  @OptionalText(20, { description: "10-digit Indian mobile starting 6-9" })
  phone?: string | null;

  @OptionalText(255, { description: "Required to change the mobile: token from POST /auth/mobile-otps/verifications (purpose REGISTER) for the new number" })
  phoneVerificationToken?: string | null;

  @OptionalText(undefined, { description: "Profile photo: a URL returned by POST /uploads" })
  photoUrl?: string | null;
}

export class ChangePasswordDto {
  @ApiPropertyOptional({ example: "oldSecret1" }) @IsOptional() currentPassword?: string;
  @ApiPropertyOptional({ example: "newSecret1", minLength: 8 }) @IsOptional() newPassword?: string;
}

export class EmailChangeDto {
  @ApiPropertyOptional({ example: "new@example.com", description: "The new email; a code is sent to it" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ description: "The account's current password" }) @IsOptional() currentPassword?: string;
}

export class EmailChangeConfirmDto {
  @ApiPropertyOptional({ example: "123456", description: "The code sent to the new email" }) @IsOptional() code?: string;
}

export class MobileOtpDto {
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() mobile?: string;
  @ApiPropertyOptional({ enum: ["REGISTER", "RESET"], default: "REGISTER" }) @IsOptional() purpose?: string;
  @ApiPropertyOptional({ description: "Registration only: optional email, also used to deliver the code while WhatsApp/SMS is unavailable" })
  @IsOptional()
  email?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token (registration and password reset)" }) @IsOptional() recaptchaToken?: string;
}

export class VerifyMobileOtpDto {
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() mobile?: string;
  @ApiPropertyOptional({ enum: ["REGISTER", "RESET"], default: "REGISTER" }) @IsOptional() purpose?: string;
  @ApiPropertyOptional({ example: "123456" }) @IsOptional() code?: string;
}

export class MobileRegisterDto {
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() phone?: string;
  @ApiPropertyOptional({ description: "Token from POST /auth/mobile-otps/verifications (purpose REGISTER)" }) @IsOptional() verificationToken?: string;
  @ApiPropertyOptional({ example: "secret1", minLength: 8 }) @IsOptional() password?: string;
  @ApiPropertyOptional({ example: "member@example.com" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ example: "Ram Patidar" }) @IsOptional() fullName?: string;
}

// "Login or Sign up": a mobile number (default) or an email (existing accounts).
export class LoginCodeDto {
  @ApiPropertyOptional({ example: "9876543210", description: "The mobile number; leave out when using email" }) @IsOptional() mobile?: string;
  @ApiPropertyOptional({
    example: "member@example.com",
    description: "Instead of the mobile: an email. With the mobile too (Register as a Family / Student), a code goes to each.",
  })
  @IsOptional()
  email?: string;
  @ApiPropertyOptional({ description: "Google reCAPTCHA v3 token" }) @IsOptional() recaptchaToken?: string;
}

export class LoginCodeCheckDto {
  @ApiPropertyOptional({ example: "9876543210" }) @IsOptional() mobile?: string;
  @ApiPropertyOptional({ example: "member@example.com", description: "With the mobile too: the code may be either one's" }) @IsOptional() email?: string;
  @ApiPropertyOptional({ example: "123456" }) @IsOptional() code?: string;
}

export class SignUpDto {
  @ApiPropertyOptional({ example: "9876543210", description: "Required: the mobile number (both contacts are needed)" }) @IsOptional() mobile?: string;
  @ApiPropertyOptional({ example: "member@example.com", description: "Required: the email address (both contacts are needed)" }) @IsOptional() email?: string;
  @ApiPropertyOptional({
    enum: ["MOBILE", "EMAIL"],
    description: "Which contact the login code went to (default: EMAIL when an email is sent). The other one is verified with its own code later.",
  })
  @IsOptional()
  verifiedWith?: "MOBILE" | "EMAIL";
  @ApiPropertyOptional({ description: "verificationToken from POST /auth/login-codes/verifications (status NEW_ACCOUNT)" })
  @IsOptional()
  verificationToken?: string;
  @ApiPropertyOptional({ example: "Ram Patidar" }) @IsOptional() fullName?: string;
}
