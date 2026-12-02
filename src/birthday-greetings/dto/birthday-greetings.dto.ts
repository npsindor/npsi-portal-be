import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from "class-validator";

// The texts of the greeting (with {name}, {firstName}, {sangathan}); plain text, no HTML.
export class PreviewDto {
  @ApiProperty() @IsString() @MinLength(3, { message: "Write an email subject." }) @MaxLength(200) emailSubject!: string;
  @ApiProperty() @IsString() @MinLength(10, { message: "Write the email message." }) @MaxLength(5000) emailBody!: string;
  @ApiProperty() @IsString() @MinLength(5, { message: "Write the SMS text." }) @MaxLength(500) smsText!: string;
  @ApiPropertyOptional({ description: "Sample name for the preview / test" }) @IsOptional() @IsString() @MaxLength(120) name?: string;
}

export class GreetingSettingsDto extends PreviewDto {
  @ApiProperty() @IsBoolean() emailEnabled!: boolean;
  @ApiProperty() @IsBoolean() smsEnabled!: boolean;
  @ApiProperty({ minimum: 0, maximum: 23, description: "India-time hour from which the day's greetings are sent" })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  sendHour!: number;
}

export class GreetingDayQueryDto {
  @ApiPropertyOptional({ format: "date", description: "YYYY-MM-DD (India date); today by default" })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "Use a date as YYYY-MM-DD." })
  date?: string;
}
