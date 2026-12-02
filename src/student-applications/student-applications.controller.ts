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
import { CreateStudentApplicationDto, StudentApplicationListQueryDto, UpdateStudentApplicationDto } from "./dto/student-applications.dto.js";
import { StudentApplicationReviewService } from "./student-application-review.service.js";
import { StudentApplicationsService } from "./student-applications.service.js";
import { StudentApplicationReviewVo } from "./vo/student-application-review.vo.js";
import { StudentApplicationVo } from "./vo/student-applications.vo.js";

@ApiTags("student-applications")
@ApiBearerAuth()
@Controller("student-applications")
export class StudentApplicationsController {
  constructor(
    private readonly studentApplications: StudentApplicationsService,
    private readonly reviews: StudentApplicationReviewService,
  ) {}

  @Get()
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("STUDENT_REGISTRATIONS")
  @ApiOperation({ summary: "List student applications", description: "Admin only." })
  @ApiOkResponse({ type: StudentApplicationVo, isArray: true })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid order, limit or filter" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  async list(@Query() query: StudentApplicationListQueryDto, @CurrentAdminScope() scope: AdminScope): Promise<StudentApplicationVo[]> {
    return forViewer(scope.superAdmin, await this.studentApplications.list(query, scope));
  }

  @Post()
  @UseGuards(OptionalUserGuard)
  @ApiOperation({ summary: "Create a student application", description: "Public." })
  @ApiCreatedResponse({ type: StudentApplicationVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  create(@Body() body: CreateStudentApplicationDto, @OptionalUser() user: UserRow | null): Promise<StudentApplicationVo> {
    return this.studentApplications.create(body, user);
  }

  @Post(":id/review")
  @HttpCode(200)
  @UseGuards(AdminAreaGuard)
  @AdminAreaRoute("STUDENT_REGISTRATIONS")
  @ApiOperation({
    summary: "Approve, reject or ask for a correction",
    description:
      "Admin only. Approving creates the ACTIVE student record, notifies the student and invites them; " +
      "rejecting or asking for a correction (remarks required) notifies the applicant. All in one transaction.",
  })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: StudentApplicationReviewVo })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid decision, or remarks missing" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Application not found" })
  @ApiConflictResponse({ type: ErrorVo, description: "Already approved" })
  async review(@Param("id") id: string, @Body() body: ReviewDto, @CurrentAdminScope() scope: AdminScope): Promise<StudentApplicationReviewVo> {
    return forViewer(scope.superAdmin, await this.reviews.review(id, body, scope));
  }

  @Patch(":id")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update a student application", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: StudentApplicationVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Record not found" })
  update(@Param("id") id: string, @Body() body: UpdateStudentApplicationDto): Promise<StudentApplicationVo> {
    return this.studentApplications.update(id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Delete a student application", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiNoContentResponse({ description: "Deleted (also when the id did not exist)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  remove(@Param("id") id: string): Promise<void> {
    return this.studentApplications.remove(id);
  }
}
