import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";

export class MyHomeVisibilityDto {
  @ApiProperty({ description: "true shows the family on the home page (the head in the family heads, members' birthday wishes)" })
  @IsBoolean({ message: "showOnHome must be true or false." })
  showOnHome!: boolean;
}
