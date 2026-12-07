import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsNumber, IsOptional, Matches, Max, Min } from "class-validator";
import { BLOOD_GROUPS } from "../../blood-help/blood-help.rules.js";
import { ListQueryDto } from "../../common/dto/list-query.dto.js";
import { CanonicalVillage } from "../../common/utils/villages.js";
import { OptionalAnniversaryDate, OptionalBoolean, OptionalChoice, OptionalText, RequiredChoice, RequiredText } from "../../common/validation/fields.js";
import { MARITAL_STATUSES } from "../../family-members/dto/family-members.dto.js";
import { LANGS, type Lang } from "../../notifications/notification-texts.js";
import { CITIES, GENDERS, PAYMENT_DECISIONS, REGISTRATION_TYPES } from "../registration.rules.js";

// The short account-first registration form (name, gender, birth date, current and native address)
// plus the uploaded UPI payment proof.
export class RegistrationDto {
  @RequiredChoice(REGISTRATION_TYPES, "Registration type is required.")
  type!: string;

  @RequiredText("First name is required.", 100)
  firstName!: string;

  @RequiredText("Last name is required.", 100)
  lastName!: string;

  @RequiredChoice(GENDERS, "Gender is required.")
  gender!: string;

  @RequiredText("Date of birth is required.", 10)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "Date of birth must be YYYY-MM-DD." })
  dob!: string;

  @OptionalChoice(MARITAL_STATUSES, { description: "Family registration: the head's marital status (asked by the form)" })
  maritalStatus?: string | null;

  @OptionalText(150, { description: 'Student registration: class or course, e.g. "12th" or "B.Tech (Computer Science)"' })
  education?: string | null;

  @RequiredChoice(BLOOD_GROUPS, "Blood group is required.", { description: "The applicant's blood group" })
  bloodGroup!: string;

  @OptionalAnniversaryDate({ description: "Family registration: the head's marriage anniversary (when married), YYYY-MM-DD" })
  anniversaryDate?: string | null;

  @OptionalText(16, { description: "The contact mobile for this registration when the account has none (an email sign-up); 10 digits" })
  mobile?: string | null;

  @OptionalText(255, {
    description:
      "The contact email for this registration when the account has none (a mobile sign-up). Required then; it gets a confirmation code and becomes the account email once confirmed",
  })
  email?: string | null;

  @OptionalBoolean({ description: '"I want to become a blood donor": on approval the applicant joins the Blood Donor list (name and mobile only)' })
  becomeDonor?: boolean | null;

  @RequiredChoice(CITIES, "City is required.")
  city!: string;

  @RequiredText("Area is required.", 150)
  area!: string;

  @RequiredText("Address is required.", 500)
  address!: string;

  @RequiredText("PIN code is required.", 6)
  @Matches(/^[1-9]\d{5}$/, { message: "A valid 6-digit PIN code is required." })
  pincode!: string;

  @RequiredText("Native village is required.", 150)
  @CanonicalVillage()
  nativeVillage!: string;

  @OptionalText(120, { description: "File id returned by POST /me/payment-screenshots (required for a new registration)" })
  screenshotFileId?: string | null;

  @OptionalText(40, { description: "UPI transaction reference (UTR), if the payer has it" })
  utr?: string | null;

  @ApiPropertyOptional({ enum: LANGS, default: "en", description: "Language for notifications to the applicant" })
  @IsOptional()
  @IsIn(LANGS)
  lang?: Lang;
}

export class PaymentReviewDto {
  @RequiredChoice(PAYMENT_DECISIONS, "Choose a valid payment or refund decision.")
  decision!: string;

  @OptionalText(1000, { description: "Required for rejection or refund decisions; sent to the applicant" })
  remarks?: string | null;

  @OptionalText(120, { description: "Required when confirming a completed refund" })
  refundReference?: string | null;

  @ApiPropertyOptional({ type: "number", minimum: 0.01, description: "Refund amount; required when confirming a completed refund" })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  refundAmount?: number;

  @ApiPropertyOptional({ enum: LANGS, default: "en" })
  @IsOptional()
  @IsIn(LANGS)
  lang?: Lang;
}

export class RegistrationPaymentsQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: ["PENDING", "SUBMITTED", "VERIFIED", "REJECTED", "REFUND_REQUESTED", "REFUND_PROCESSING", "REFUNDED", "REFUND_REJECTED"] })
  @IsOptional()
  @IsIn(["PENDING", "SUBMITTED", "VERIFIED", "REJECTED", "REFUND_REQUESTED", "REFUND_PROCESSING", "REFUNDED", "REFUND_REJECTED"])
  status?: string;
}

// Super admin: correct a registration payment's amount, UTR or remarks. The status only changes through the review.
export class PaymentEditDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100000, example: 500 })
  @IsOptional()
  @IsNumber({}, { message: "Amount must be a number." })
  @Min(1, { message: "Amount must be at least ₹1." })
  @Max(100000, { message: "Amount must be at most ₹1,00,000." })
  amount?: number;

  @OptionalText(40, { description: "UPI transaction reference (UTR)" })
  utr?: string | null;

  @OptionalText(1000, { description: "Admin remarks" })
  adminRemarks?: string | null;
}
