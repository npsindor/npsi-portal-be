import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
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
import { AdminAreaGuard, AdminAreaRoute, CurrentAdminScope } from "../common/admin-access/admin-area.guard.js";
import { type AdminScope } from "../common/admin-access/admin-scope.js";
import { OptionalUser } from "../common/decorators/current-user.decorator.js";
import { ReviewDto } from "../common/dto/review.dto.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, OptionalUserGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { forViewer } from "../common/utils/mask.js";
import { ApplicationReviewService } from "./application-review.service.js";
import { ApplicationsService } from "./applications.service.js";
import { ApplicationListQueryDto, CreateApplicationDto, UpdateApplicationDto } from "./dto/applications.dto.js";
import { ApplicationReviewVo } from "./vo/application-review.vo.js";
import { ApplicationVo } from "./vo/applications.vo.js";

@ApiTags("applications")
@ApiBearerAuth()
@Controller("applications")
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly reviews: ApplicationReviewService,
  ) {}

  @Get()
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("REGISTRATIONS")
  @ApiOperation({ summary: "List applications", description: "Admin only." })
  @ApiOkResponse({ type: ApplicationVo, isArray: true })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid order, limit or filter" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  async list(@Query() query: ApplicationListQueryDto, @CurrentAdminScope() scope: AdminScope): Promise<ApplicationVo[]> {
    return forViewer(scope.superAdmin, await this.applications.list(query, scope));
  }

  @Post()
  @UseGuards(OptionalUserGuard)
  @ApiOperation({ summary: "Create a application", description: "Public." })
  @ApiCreatedResponse({ type: ApplicationVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  create(@Body() body: CreateApplicationDto, @OptionalUser() user: UserRow | null): Promise<ApplicationVo> {
    return this.applications.create(body, user);
  }

  @Post(":id/review")
  @HttpCode(200)
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("REGISTRATIONS")
  @ApiOperation({
    summary: "Approve, reject or ask for a correction",
    description:
      "Admin only. Approving creates the ACTIVE family and its members from the application, notifies the family and invites the applicant; " +
      "rejecting or asking for a correction (remarks required) notifies the applicant. All in one transaction.",
  })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: ApplicationReviewVo })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid decision, or remarks missing" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Application not found" })
  @ApiConflictResponse({ type: ErrorVo, description: "Already approved" })
  async review(@Param("id") id: string, @Body() body: ReviewDto, @CurrentAdminScope() scope: AdminScope): Promise<ApplicationReviewVo> {
    return forViewer(scope.superAdmin, await this.reviews.review(id, body, scope));
  }

  @Patch(":id")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update a application", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: ApplicationVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Record not found" })
  update(@Param("id") id: string, @Body() body: UpdateApplicationDto): Promise<ApplicationVo> {
    return this.applications.update(id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Delete a application", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiNoContentResponse({ description: "Deleted (also when the id did not exist)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  remove(@Param("id") id: string): Promise<void> {
    return this.applications.remove(id);
  }
}
