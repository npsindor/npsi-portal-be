import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsArray, IsIn, IsOptional, IsString, ValidateNested } from "class-validator";
import { ListQueryDto, orderValues } from "../../common/dto/list-query.dto.js";
import { OptionalAnniversaryDate, OptionalBirthDate, OptionalChoice, OptionalEmail, OptionalText, RequiredText } from "../../common/validation/fields.js";

export const FAMILY_MEMBER_STATUSES = ["PENDING", "ACTIVE", "INACTIVE"] as const;
// SINGLE is "not married" like UNMARRIED (Shagun Bandhan stays open to them); only MARRIED closes it.
export const MARITAL_STATUSES = ["MARRIED", "UNMARRIED", "SINGLE"] as const;

export class CreateFamilyMemberDto {
  @RequiredText("Family id is required.", 64)
  familyId!: string;

  @RequiredText("Name is required.")
  name!: string;

  @RequiredText("Relationship is required.", 255)
  relationship!: string;

  @OptionalText(255)
  gender?: string | null;

  @OptionalBirthDate()
  dob?: string | null;

  @OptionalAnniversaryDate({ description: "Marriage anniversary (married members), YYYY-MM-DD" })
  anniversaryDate?: string | null;

  @OptionalText(255)
  mobile?: string | null;

  @OptionalEmail()
  email?: string | null;

  @OptionalText(255)
  education?: string | null;

  @OptionalText(255)
  occupation?: string | null;

  @OptionalText(255, { description: "School / college name" })
  schoolCollege?: string | null;

  @OptionalText(255, { description: "Company name" })
  companyName?: string | null;

  @OptionalChoice(MARITAL_STATUSES)
  maritalStatus?: string | null;

  @OptionalText()
  address?: string | null;

  @OptionalText()
  photoUrl?: string | null;

  @OptionalChoice(FAMILY_MEMBER_STATUSES)
  status?: string | null;

  @OptionalText(255)
  linkedStudentId?: string | null;
}

export class FamilyMemberBatchDto {
  @ApiProperty({ type: CreateFamilyMemberDto, isArray: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateFamilyMemberDto)
  records?: CreateFamilyMemberDto[];
}

export class UpdateFamilyMemberDto extends PartialType(CreateFamilyMemberDto) {}

export const FAMILYMEMBER_ORDERS = orderValues([
  "id",
  "familyId",
  "membershipId",
  "name",
  "relationship",
  "gender",
  "dob",
  "mobile",
  "email",
  "education",
  "occupation",
  "schoolCollege",
  "companyName",
  "maritalStatus",
  "address",
  "photoUrl",
  "status",
  "linkedStudentId",
  "createdAt",
  "updatedAt",
] as const);

export class FamilyMemberListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({ enum: FAMILYMEMBER_ORDERS, default: "-createdAt" })
  @IsOptional()
  @IsIn(FAMILYMEMBER_ORDERS, { message: "Invalid sort field." })
  order?: (typeof FAMILYMEMBER_ORDERS)[number];

  @ApiPropertyOptional({ description: "Exact match" })
  @IsOptional()
  @IsString()
  familyId?: string;
}
