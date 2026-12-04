import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";
import { ListQueryDto, orderValues } from "../../common/dto/list-query.dto.js";
import { OptionalText } from "../../common/validation/fields.js";

export const WISH_OCCASIONS = ["BIRTHDAY", "ANNIVERSARY"] as const;
export const WISH_SENDER_TYPES = ["MEMBER", "PUBLIC"] as const;
export const WISH_STATUSES = ["VISIBLE", "HIDDEN"] as const;
export const WISH_MESSAGE_MAX = 500;
export const WISH_NAME_MAX = 80;

const trimmed = ({ value }: { value: unknown }) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value);
// Messages keep their line breaks (a short poem), only trimmed at the ends.
const trimmedMessage = ({ value }: { value: unknown }) => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : value);

// A wish from the home page "Today Birthday" card. A logged-in sender's name comes from their account (senderName is
// ignored); a public visitor types it and needs reCAPTCHA.
export class CreateBirthdayWishDto {
  @ApiProperty({ description: "The birthday member's id, as listed by GET /home-members/birthdays" })
  @IsString({ message: "Choose whose birthday to wish." })
  @MaxLength(64)
  recipientMemberId!: string;

  @ApiPropertyOptional({
    enum: WISH_OCCASIONS,
    default: "BIRTHDAY",
    description: "ANNIVERSARY: a card of GET /home-members/anniversaries (recipientMemberId is that card's id)",
  })
  @IsOptional()
  @IsIn(WISH_OCCASIONS, { message: "Choose BIRTHDAY or ANNIVERSARY." })
  occasion?: (typeof WISH_OCCASIONS)[number];

  @ApiPropertyOptional({ description: "Public visitors: the name shown with the wish (2–80 characters). Ignored when logged in." })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(WISH_NAME_MAX, { message: `Your name can be at most ${WISH_NAME_MAX} characters.` })
  senderName?: string;

  @ApiProperty({ description: `The wish, 2–${WISH_MESSAGE_MAX} characters` })
  @Transform(trimmedMessage)
  @IsString({ message: "Please write your message." })
  @MinLength(2, { message: "Please write your message." })
  @MaxLength(WISH_MESSAGE_MAX, { message: `The message can be at most ${WISH_MESSAGE_MAX} characters.` })
  message!: string;

  @ApiProperty({ description: "A new UUID for each press of Submit: a repeated click or retry returns the same wish" })
  @IsUUID("all", { message: "Invalid request id." })
  clientRequestId!: string;

  @ApiPropertyOptional({ description: "Required for public visitors" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  recaptchaToken?: string;
}

export const WISH_ORDERS = orderValues(["createdAt", "senderName", "moderationStatus"] as const);

export class BirthdayWishListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: WISH_ORDERS, default: "-createdAt" })
  @IsOptional()
  @IsIn(WISH_ORDERS, { message: "Invalid sort field." })
  order?: (typeof WISH_ORDERS)[number];

  @ApiPropertyOptional({ description: "Exact recipient member id" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  recipientMemberId?: string;

  @ApiPropertyOptional({ enum: WISH_OCCASIONS })
  @IsOptional()
  @IsIn(WISH_OCCASIONS)
  occasion?: (typeof WISH_OCCASIONS)[number];

  @ApiPropertyOptional({ enum: WISH_SENDER_TYPES })
  @IsOptional()
  @IsIn(WISH_SENDER_TYPES)
  senderType?: (typeof WISH_SENDER_TYPES)[number];

  @ApiPropertyOptional({ enum: WISH_STATUSES })
  @IsOptional()
  @IsIn(WISH_STATUSES)
  status?: (typeof WISH_STATUSES)[number];
}

// Super admin moderation: hide (spam, abuse) or show again, with an optional note kept on the wish and in the audit log.
export class ModerateBirthdayWishDto {
  @ApiProperty({ enum: WISH_STATUSES })
  @IsIn(WISH_STATUSES, { message: "Choose VISIBLE or HIDDEN." })
  moderationStatus!: (typeof WISH_STATUSES)[number];

  @OptionalText(500, { description: "Why it was hidden (kept for the audit log)" })
  moderationNote?: string | null;
}
