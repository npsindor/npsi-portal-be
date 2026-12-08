import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import { FUNDING_AMOUNTS } from "./npsi-funding.rules.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const blankToUndefined = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || undefined : value);

export const AMOUNT_ERROR = "Choose ₹500 or ₹1,000.";
export const PERIOD_ERROR = "Choose a month that is not in the future (this year or last year).";
export const REASON_REQUIRED = "Enter the reason for rejecting this payment.";
export const ADJUSTMENT_REASON_REQUIRED = "Enter the reason for this refund or reversal.";

export const APPROVAL_FILTERS = ["ALL", "PENDING", "APPROVED", "REJECTED", "NOT_REQUIRED"] as const;
export const PAYMENT_FILTERS = ["ALL", "CREATED", "PAID", "FAILED", "ABANDONED", "REFUNDED", "PARTIALLY_REFUNDED"] as const;
export const KIND_FILTERS = ["ALL", "PAYMENT", "REFUND", "REVERSAL"] as const;
export const SORT_FIELDS = ["createdAt", "paidAt", "amount", "memberName", "period", "reference"] as const;

export class CreateOrderDto {
  @ApiProperty({ enum: FUNDING_AMOUNTS, example: 500 }) @Type(() => Number) @IsIn([...FUNDING_AMOUNTS], { message: AMOUNT_ERROR }) amount!: number;
  @ApiPropertyOptional({ example: 2026, description: "Default: the current month (India time)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: PERIOD_ERROR })
  year?: number;
  @ApiPropertyOptional({ example: 12, minimum: 1, maximum: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: PERIOD_ERROR })
  @Min(1, { message: PERIOD_ERROR })
  @Max(12, { message: PERIOD_ERROR })
  month?: number;
  @ApiPropertyOptional({ description: "Idempotency key (a UUID per click): the same key returns the same order" })
  @Transform(blankToUndefined)
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{8,64}$/, { message: "idempotencyKey must be 8–64 letters, digits or dashes." })
  idempotencyKey?: string;
}

export class VerifyPaymentDto {
  @ApiProperty({ description: "razorpay_payment_id from Checkout" })
  @Transform(trim)
  @IsString({ message: "The payment id is missing." })
  @Matches(/^[A-Za-z0-9_]{6,64}$/, { message: "The payment id is not valid." })
  gatewayPaymentId!: string;
  @ApiProperty({ description: "razorpay_signature from Checkout" })
  @Transform(trim)
  @IsString({ message: "The payment signature is missing." })
  @Matches(/^[a-f0-9]{64}$/, { message: "The payment signature is not valid." })
  gatewaySignature!: string;
}

export class PaymentFailureDto {
  @ApiPropertyOptional({ example: "Payment cancelled by the member." })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
  @ApiPropertyOptional({ description: "razorpay_payment_id of the failed attempt, if any" })
  @Transform(blankToUndefined)
  @IsOptional()
  @Matches(/^[A-Za-z0-9_]{6,64}$/)
  gatewayPaymentId?: string;
}

export class HistoryQueryDto {
  @ApiPropertyOptional({ example: 2026 }) @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year?: number;
}

export class AdminPaymentsQueryDto {
  @ApiPropertyOptional({ enum: APPROVAL_FILTERS }) @IsOptional() @IsIn(APPROVAL_FILTERS) approval?: (typeof APPROVAL_FILTERS)[number];
  @ApiPropertyOptional({ enum: PAYMENT_FILTERS }) @IsOptional() @IsIn(PAYMENT_FILTERS) payment?: (typeof PAYMENT_FILTERS)[number];
  @ApiPropertyOptional({ enum: KIND_FILTERS, description: "Default PAYMENT" }) @IsOptional() @IsIn(KIND_FILTERS) kind?: (typeof KIND_FILTERS)[number];
  @ApiPropertyOptional({ example: 2026 }) @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100) year?: number;
  @ApiPropertyOptional({ example: 12 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
  @ApiPropertyOptional({ enum: FUNDING_AMOUNTS }) @IsOptional() @Type(() => Number) @IsIn([...FUNDING_AMOUNTS]) amount?: number;
  @ApiPropertyOptional({ description: "Name, mobile, email, member / family id, reference or gateway id" })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
  @ApiPropertyOptional({ enum: SORT_FIELDS }) @IsOptional() @IsIn(SORT_FIELDS) sort?: (typeof SORT_FIELDS)[number];
  @ApiPropertyOptional({ enum: ["asc", "desc"] }) @IsOptional() @IsIn(["asc", "desc"]) direction?: "asc" | "desc";
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 25, maximum: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize?: number;
}

export class ReportQueryDto {
  @ApiProperty({ example: 2026 }) @Type(() => Number) @IsInt({ message: "Choose a year." }) @Min(2020) @Max(2100) year!: number;
}

export class ReviewPaymentDto {
  @ApiProperty({ enum: ["APPROVED", "REJECTED"] }) @IsIn(["APPROVED", "REJECTED"], { message: "Choose approve or reject." }) decision!: "APPROVED" | "REJECTED";
  @ApiPropertyOptional({ description: "Required when rejecting" }) @Transform(blankToUndefined) @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional({ enum: ["en", "hi"] }) @IsOptional() @IsIn(["en", "hi"]) lang?: "en" | "hi";
}

export class AdjustmentDto {
  @ApiProperty({ enum: ["REFUND", "REVERSAL"], description: "REFUND: money sent back through the gateway; REVERSAL: recorded only (e.g. a bank chargeback)" })
  @IsIn(["REFUND", "REVERSAL"], { message: "Choose refund or reversal." })
  type!: "REFUND" | "REVERSAL";
  @ApiPropertyOptional({ description: "Rupees; default: everything not yet refunded" })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "Enter the amount in whole rupees." })
  @Min(1, { message: "Enter the amount in whole rupees." })
  amount?: number;
  @ApiProperty() @Transform(blankToUndefined) @IsString({ message: ADJUSTMENT_REASON_REQUIRED }) @MaxLength(500) reason!: string;
}

export class FundingSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ type: [Number], enum: FUNDING_AMOUNTS })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: "Keep at least one amount." })
  @ArrayMaxSize(2)
  @IsIn([...FUNDING_AMOUNTS], { each: true, message: AMOUNT_ERROR })
  amounts?: number[];
  @ApiPropertyOptional({ enum: ["CORE_TEAM", "ALL_MEMBERS"], description: "Who may pay: Core Team members only, or every registered family member" })
  @IsOptional()
  @IsIn(["CORE_TEAM", "ALL_MEMBERS"])
  eligibility?: "CORE_TEAM" | "ALL_MEMBERS";
  @ApiPropertyOptional() @Transform(trim) @IsOptional() @IsString() @MaxLength(150) purpose?: string;
  @ApiPropertyOptional() @Transform(trim) @IsOptional() @IsString() @MaxLength(300) receiptNote?: string;
}

export class AuditQueryDto {
  @ApiPropertyOptional() @Transform(blankToUndefined) @IsOptional() @IsString() @MaxLength(64) paymentId?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
}
