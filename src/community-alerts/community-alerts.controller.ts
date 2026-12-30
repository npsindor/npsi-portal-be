import { Controller, Get, Global, Module, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard } from "../common/guards/auth.guards.js";
import { ALERT_KINDS } from "./community-alerts.rules.js";
import { CommunityAlertsService } from "./community-alerts.service.js";

export class AlertListDto {
  @ApiPropertyOptional({ enum: ALERT_KINDS })
  @IsOptional()
  @IsIn(ALERT_KINDS)
  kind?: string;

  @ApiPropertyOptional({ description: "Only the alerts of one blood / travel request" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

// Admin: what each blood requirement / travel request alert reached (counts only, no contacts).
@ApiTags("Community alerts")
@Controller("community-alerts")
@UseGuards(AdminGuard)
@ApiBearerAuth()
export class CommunityAlertsController {
  constructor(private readonly service: CommunityAlertsService) {}

  @Get()
  @ApiOperation({ summary: "Latest community alerts: kind, request, recipients, emails / mobiles sent and failed, DRY_RUN when sending is off" })
  @ApiOkResponse({ description: "{ enabled, alerts }" })
  @ApiForbiddenResponse({ type: ErrorVo })
  list(@Query() query: AlertListDto) {
    return this.service.list(query);
  }
}

@Global()
@Module({ controllers: [CommunityAlertsController], providers: [CommunityAlertsService], exports: [CommunityAlertsService] })
export class CommunityAlertsModule {}
