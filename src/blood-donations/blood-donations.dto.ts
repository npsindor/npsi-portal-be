import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import { BLOOD_GROUPS } from "../blood-help/blood-help.rules.js";
import { RequiredChoice, RequiredText } from "../common/validation/fields.js";
import { COURIER_STATUSES, DONATION_STATUSES, PINCODE_ERROR, REVIEW_DECISIONS } from "./blood-donations.rules.js";

const blankToUndefined = ({ value }: { value: unknown }) =>
  typeof value === "string" && !value.trim() ? undefined : typeof value === "string" ? value.trim() : value;

export class BloodDonationDto {
  @RequiredText("Name is required.", 150)
  donorName!: string;

  @RequiredText("Mobile number is required.", 20)
  mobile!: string;

  @ApiPropertyOptional({ description: "Where the certificate is emailed" })
  @Transform(blankToUndefined)
  @IsOptional()
  @Matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: "Enter a valid email address." })
  @MaxLength(255)
  email?: string;

  @RequiredChoice(BLOOD_GROUPS, "Blood group is required.")
  bloodGroup!: string;

  @ApiProperty({ example: "2026-12-28", description: "YYYY-MM-DD, today or up to 180 days back" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "Donation date must be YYYY-MM-DD." })
  donatedOn!: string;

  @RequiredText("Hospital / blood bank / camp is required.", 200)
  place!: string;

  @RequiredText("Village / City is required.", 150)
  city!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 4, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "Units must be a whole number." })
  @Min(1, { message: "At least 1 unit." })
  @Max(4, { message: "At most 4 units." })
  units?: number;

  @ApiPropertyOptional({ description: "The community blood request this donation answered (its id)" })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  bloodRequestId?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: "Notes can be at most 500 characters." })
  notes?: string;

  @RequiredText("Postal address is required (the printed certificate is couriered here).", 500)
  postalAddress!: string;

  @ApiProperty({ example: "452001" })
  @Matches(/^[1-9]\d{5}$/, { message: PINCODE_ERROR })
  pincode!: string;
}

export class DonationListDto {
  @ApiPropertyOptional({ enum: DONATION_STATUSES })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsIn(DONATION_STATUSES)
  status?: string;
}

export class DonationReviewDto {
  @RequiredChoice(REVIEW_DECISIONS, "Choose Confirm or Reject.")
  decision!: string;

  @ApiPropertyOptional({ maxLength: 500, description: "Required when rejecting" })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class CourierDto {
  @RequiredChoice(COURIER_STATUSES, "Choose the courier status.")
  courierStatus!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  courierName?: string;

  @ApiPropertyOptional({ maxLength: 60 })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(60)
  trackingNumber?: string;

  @ApiPropertyOptional({ maxLength: 500, description: "Corrected postal address" })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  postalAddress?: string;

  @ApiPropertyOptional({ example: "452001" })
  @Transform(blankToUndefined)
  @IsOptional()
  @Matches(/^[1-9]\d{5}$/, { message: PINCODE_ERROR })
  pincode?: string;
}

export class CertificateWhatsappDto {
  @ApiPropertyOptional({ description: "true: the admin shared it by hand; only record when" })
  @IsOptional()
  @IsBoolean()
  manual?: boolean;
}
