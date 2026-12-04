import { ApiProperty } from "@nestjs/swagger";
import type { BirthdayWish } from "../../generated/prisma/client.js";

// What the sender gets back after "Submit Wish": the wish as it will be shown, never ids or the IP address.
export class SentBirthdayWishVo {
  @ApiProperty({ type: "string" }) id!: string;
  @ApiProperty({ type: "string" }) recipientName!: string;
  @ApiProperty({ type: "string", enum: ["BIRTHDAY", "ANNIVERSARY"] }) occasion!: string;
  @ApiProperty({ type: "string" }) senderName!: string;
  @ApiProperty({ type: "string", enum: ["MEMBER", "PUBLIC"] }) senderType!: string;
  @ApiProperty({ type: "string" }) message!: string;
  @ApiProperty({ type: "string", format: "date-time" }) createdAt!: Date;
}

// A wish as the birthday family sees it in Birthday Wishes: who sent it (the name only), what and when.
export class FamilyBirthdayWishVo {
  @ApiProperty({ type: "string" }) id!: string;
  @ApiProperty({ type: "string" }) recipientMemberId!: string;
  @ApiProperty({ type: "string" }) recipientName!: string;
  @ApiProperty({ type: "string", nullable: true }) recipientMembershipId!: string | null;
  @ApiProperty({ type: "string", enum: ["BIRTHDAY", "ANNIVERSARY"] }) occasion!: string;
  @ApiProperty({ type: "string" }) senderName!: string;
  @ApiProperty({ type: "string", enum: ["MEMBER", "PUBLIC"] }) senderType!: string;
  @ApiProperty({ type: "string" }) message!: string;
  @ApiProperty({ type: "string", format: "date" }) birthdayDate!: string;
  @ApiProperty({ type: "string", format: "date-time" }) createdAt!: Date;
}

export class FamilyBirthdayWishMemberVo {
  @ApiProperty({ type: "string" }) memberId!: string;
  @ApiProperty({ type: "string" }) name!: string;
  @ApiProperty({ type: "string", nullable: true }) membershipId!: string | null;
  @ApiProperty({ type: "integer" }) total!: number;
}

export class FamilyBirthdayWishesVo {
  @ApiProperty({ type: "integer" }) total!: number;
  @ApiProperty({ type: FamilyBirthdayWishMemberVo, isArray: true }) members!: FamilyBirthdayWishMemberVo[];
  @ApiProperty({ type: FamilyBirthdayWishVo, isArray: true }) wishes!: FamilyBirthdayWishVo[];
}

// Super admin: everything, including the visitor's IP address and the moderation trail.
export class AdminBirthdayWishVo {
  @ApiProperty({ type: "string" }) id!: string;
  @ApiProperty({ type: "string" }) recipientMemberId!: string;
  @ApiProperty({ type: "string" }) recipientFamilyId!: string;
  @ApiProperty({ type: "string", nullable: true }) recipientName!: string | null;
  @ApiProperty({ type: "string", nullable: true }) recipientMembershipId!: string | null;
  @ApiProperty({ type: "string", format: "date" }) birthdayDate!: string;
  @ApiProperty({ type: "string", enum: ["BIRTHDAY", "ANNIVERSARY"] }) occasion!: string;
  @ApiProperty({ type: "string", enum: ["MEMBER", "PUBLIC"] }) senderType!: string;
  @ApiProperty({ type: "string" }) senderName!: string;
  @ApiProperty({ type: "string", nullable: true }) senderUserId!: string | null;
  @ApiProperty({ type: "string", nullable: true }) senderMemberId!: string | null;
  @ApiProperty({ type: "string", nullable: true }) senderFamilyId!: string | null;
  @ApiProperty({ type: "string" }) message!: string;
  @ApiProperty({ type: "string", nullable: true }) ipAddress!: string | null;
  @ApiProperty({ type: "string", enum: ["VISIBLE", "HIDDEN"] }) moderationStatus!: string;
  @ApiProperty({ type: "string", nullable: true }) moderatedById!: string | null;
  @ApiProperty({ type: "string", format: "date-time", nullable: true }) moderatedAt!: Date | null;
  @ApiProperty({ type: "string", nullable: true }) moderationNote!: string | null;
  @ApiProperty({ type: "string", format: "date-time" }) createdAt!: Date;
}

export type WishWithRecipient = BirthdayWish & { recipient: { name: string; membershipId: string | null } | null };

export const dateOnly = (value: Date): string => value.toISOString().slice(0, 10);

export const toSentWishVo = (row: BirthdayWish, recipientName: string): SentBirthdayWishVo => ({
  id: row.id,
  recipientName,
  occasion: row.occasion,
  senderName: row.senderName,
  senderType: row.senderType,
  message: row.message,
  createdAt: row.createdAt,
});

export const toFamilyWishVo = (row: WishWithRecipient): FamilyBirthdayWishVo => ({
  id: row.id,
  recipientMemberId: row.recipientMemberId,
  recipientName: row.recipient?.name?.replace(/\s+/g, " ").trim() || "",
  recipientMembershipId: row.recipient?.membershipId ?? null,
  occasion: row.occasion,
  senderName: row.senderName,
  senderType: row.senderType,
  message: row.message,
  birthdayDate: dateOnly(row.birthdayDate),
  createdAt: row.createdAt,
});

export const toAdminWishVo = (row: WishWithRecipient): AdminBirthdayWishVo => ({
  id: row.id,
  recipientMemberId: row.recipientMemberId,
  recipientFamilyId: row.recipientFamilyId,
  recipientName: row.recipient?.name?.replace(/\s+/g, " ").trim() || null,
  recipientMembershipId: row.recipient?.membershipId ?? null,
  birthdayDate: dateOnly(row.birthdayDate),
  occasion: row.occasion,
  senderType: row.senderType,
  senderName: row.senderName,
  senderUserId: row.senderUserId,
  senderMemberId: row.senderMemberId,
  senderFamilyId: row.senderFamilyId,
  message: row.message,
  ipAddress: row.ipAddress,
  moderationStatus: row.moderationStatus,
  moderatedById: row.moderatedById,
  moderatedAt: row.moderatedAt,
  moderationNote: row.moderationNote,
  createdAt: row.createdAt,
});
