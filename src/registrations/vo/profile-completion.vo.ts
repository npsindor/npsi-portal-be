import { ApiProperty } from "@nestjs/swagger";

// GET /profile-completions (super admin): one member account and how complete its profile is.
export class ProfileCompletionRowVo {
  @ApiProperty() userId!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ description: "A mobile number proven with a code sent to it" }) phoneVerified!: boolean;
  @ApiProperty({ type: String, nullable: true }) accountStatus!: string | null;
  @ApiProperty({ enum: ["FAMILY", "STUDENT", "NONE"], description: "Approved family head, student, or not approved yet (by the latest application)" })
  type!: string;
  @ApiProperty({ type: String, nullable: true }) familyId!: string | null;
  @ApiProperty({ type: String, nullable: true }) familyName!: string | null;
  @ApiProperty({ type: String, nullable: true }) studentId!: string | null;
  @ApiProperty({ type: String, nullable: true }) village!: string | null;
  @ApiProperty({ example: 80 }) percent!: number;
  @ApiProperty({ type: [String], example: ["email", "photo"], description: "Steps not done yet (optional ones included)" }) missing!: string[];
  @ApiProperty({ type: String, nullable: true, example: "email", description: "The next required step, null when 100%" }) next!: string | null;
  @ApiProperty({ format: "date-time" }) createdAt!: string;
}
