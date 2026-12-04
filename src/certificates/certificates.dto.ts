import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export const CERTIFICATE_KINDS = ["FAMILY", "STUDENT"] as const;

// The texts printed on the certificate (the member's name, number and date come from the registration).
export class CertificateTextsDto {
  @ApiProperty() @IsString() @MinLength(3, { message: "Write the first line." }) @MaxLength(200) certifyLine!: string;
  @ApiProperty() @IsString() @MinLength(3, { message: "Write the certificate text." }) @MaxLength(300) bodyLine1!: string;
  @ApiProperty() @IsString() @MaxLength(300) bodyLine2!: string;
  @ApiProperty() @IsString() @MinLength(2, { message: "Write the signatory's title." }) @MaxLength(120) signatoryTitle!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) signatoryName?: string;
}

export class CertificateSettingsDto extends CertificateTextsDto {
  @ApiProperty({ description: "Email the certificate to every newly approved member" }) @IsBoolean() autoEmail!: boolean;
}

export class CertificatePreviewDto extends CertificateTextsDto {
  @ApiPropertyOptional({ description: "Sample name" }) @IsOptional() @IsString() @MaxLength(120) name?: string;
}

export class CertificateParamsDto {
  @ApiProperty({ enum: CERTIFICATE_KINDS }) @IsIn(CERTIFICATE_KINDS) kind!: (typeof CERTIFICATE_KINDS)[number];
  @ApiProperty({ description: "Family id (NPSI-FAM-…) or student id" }) @IsString() @MaxLength(64) number!: string;
}

export class CertificateWhatsappDto {
  @ApiPropertyOptional({ description: "true: the admin shared it by hand (only the time is recorded)" }) @IsOptional() @IsBoolean() manual?: boolean;
}
