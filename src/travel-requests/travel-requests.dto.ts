import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import { RequiredChoice, RequiredText } from "../common/validation/fields.js";
import { OWNER_STATUSES, TRAVEL_STATUSES } from "./travel-requests.rules.js";

const blankToUndefined = ({ value }: { value: unknown }) =>
  typeof value === "string" && !value.trim() ? undefined : typeof value === "string" ? value.trim() : value;

export class TravelRequestDto {
  @RequiredText("Name is required.", 150)
  name!: string;

  @RequiredText("Contact number is required.", 20)
  phone!: string;

  @ApiProperty({ example: "2027-01-05", description: "YYYY-MM-DD, today up to 60 days ahead" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "Travel date must be YYYY-MM-DD." })
  travelDate!: string;

  @ApiPropertyOptional({ example: "07:30", description: "HH:MM (24-hour), optional" })
  @Transform(blankToUndefined)
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "Time must be HH:MM." })
  travelTime?: string;

  @RequiredText("From (village / city) is required.", 150)
  fromPlace!: string;

  @RequiredText("Where to (village / city) is required.", 150)
  toPlace!: string;

  @RequiredText("Pickup location is required.", 150)
  pickupArea!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: "Persons must be a whole number." })
  @Min(1, { message: "At least 1 person." })
  @Max(10, { message: "At most 10 persons." })
  persons?: number;

  @ApiPropertyOptional({ maxLength: 500 })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: "Notes can be at most 500 characters." })
  notes?: string;
}

export class TravelStatusDto {
  @RequiredChoice(OWNER_STATUSES, "Choose Closed (found a ride) or Cancelled.")
  status!: string;
}

export class TravelListDto {
  @ApiPropertyOptional({ enum: TRAVEL_STATUSES })
  @Transform(blankToUndefined)
  @IsOptional()
  @IsIn(TRAVEL_STATUSES)
  status?: string;
}
