import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { CanonicalVillage } from "../common/utils/villages.js";

const trim = ({ value }: { value: unknown }): unknown => (typeof value === "string" ? value.trim() : value);

export class CreateContactInfoDto {
  @ApiProperty({ maxLength: 150 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({ description: "Indian mobile number, optionally prefixed with +91", example: "9876543210" })
  @Transform(({ value }) =>
    typeof value === "string"
      ? value
          .trim()
          .replace(/[\s()-]/g, "")
          .replace(/^(?:\+91|91)(?=\d{10}$)/, "")
      : value,
  )
  @Matches(/^[6-9]\d{9}$/)
  contactNumber!: string;

  @ApiPropertyOptional({ format: "email", maxLength: 254 })
  @Transform(({ value }) => (typeof value === "string" ? value.trim().toLowerCase() || undefined : value))
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiProperty({ maxLength: 150, description: "Selected Indore area or the entered Other value" })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  indoreArea!: string;

  @ApiProperty({ maxLength: 150, description: "Selected Nimad village or the entered Other value" })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @CanonicalVillage()
  nativeVillage!: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  isStudent: boolean = false;

  @ApiPropertyOptional({ enum: ["en", "hi"], default: "en" })
  @IsIn(["en", "hi"])
  lang: "en" | "hi" = "en";

  @ApiPropertyOptional({ description: "reCAPTCHA v3 token (required when reCAPTCHA is configured)" })
  @IsOptional()
  @IsString()
  recaptchaToken?: string;
}

export class ContactInfoThanksVo {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: "Thank you! Your details have been saved." })
  message!: string;
}

export class ContactInfoVo {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() contactNumber!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty() indoreArea!: string;
  @ApiProperty() nativeVillage!: string;
  @ApiProperty() isStudent!: boolean;
  @ApiProperty({ format: "date-time" }) createdAt!: string;
}

export class ContactInfoPageVo {
  @ApiProperty({ type: ContactInfoVo, isArray: true }) items!: ContactInfoVo[];
  @ApiProperty() total!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() offset!: number;
}
