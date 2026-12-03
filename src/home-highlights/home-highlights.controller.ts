import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AdminAreaGuard, AdminAreaRoute, ManagesArea, OptionalAdminScopeGuard } from "../common/admin-access/admin-area.guard.js";
import { OptionalUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import type { UserRow } from "../common/session/session.service.js";
import { CreateHomeHighlightDto, HomeHighlightListQueryDto, UpdateHomeHighlightDto } from "./dto/home-highlights.dto.js";
import { HomeHighlightsService } from "./home-highlights.service.js";
import { HomeHighlightVo } from "./vo/home-highlights.vo.js";

@ApiTags("home-highlights")
@ApiBearerAuth()
@Controller("home-highlights")
export class HomeHighlightsController {
  constructor(private readonly highlights: HomeHighlightsService) {}

  @Get()
  @UseGuards(OptionalAdminScopeGuard)
  @ApiOperation({ summary: "Homepage highlight slides", description: "Public: active slides inside their date window; its managers see all." })
  @ApiOkResponse({ type: HomeHighlightVo, isArray: true })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Unknown slider" })
  list(
    @Query() query: HomeHighlightListQueryDto,
    @OptionalUser() user: UserRow | null,
    @ManagesArea("HOME_HIGHLIGHTS") manager: boolean,
  ): Promise<HomeHighlightVo[]> {
    return this.highlights.list(query, user, manager);
  }

  @Get("hidden-media")
  @ApiOperation({
    summary: "Built-in ad images switched off by an admin",
    description: "Public. Paths under /advertising/ whose slide is inactive or outside its dates; the homepage leaves them out.",
  })
  @ApiOkResponse({ schema: { type: "object", properties: { urls: { type: "array", items: { type: "string" } } } } })
  hiddenMedia(): Promise<{ urls: string[] }> {
    return this.highlights.hiddenMedia();
  }

  @Post()
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("HOME_HIGHLIGHTS")
  @ApiOperation({
    summary: "Add a highlight slide (text, image, video or ad)",
    description: 'Super admin, or a member given "Ads & home slider" (Admin → Assign roles).',
  })
  @ApiCreatedResponse({ type: HomeHighlightVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  create(@Body() body: CreateHomeHighlightDto): Promise<HomeHighlightVo> {
    return this.highlights.create(body);
  }

  @Patch(":id")
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("HOME_HIGHLIGHTS")
  @ApiOperation({
    summary: "Edit, re-order or (de)activate a highlight slide",
    description: 'Super admin, or a member given "Ads & home slider" (Admin → Assign roles).',
  })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: HomeHighlightVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Record not found" })
  update(@Param("id") id: string, @Body() body: UpdateHomeHighlightDto): Promise<HomeHighlightVo> {
    return this.highlights.update(id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("HOME_HIGHLIGHTS")
  @ApiOperation({ summary: "Delete a highlight slide", description: 'Super admin, or a member given "Ads & home slider" (Admin → Assign roles).' })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiNoContentResponse({ description: "Deleted (also when the id did not exist)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  remove(@Param("id") id: string): Promise<void> {
    return this.highlights.remove(id);
  }
}
