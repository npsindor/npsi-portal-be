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
import { ClientIp } from "../common/decorators/client-ip.decorator.js";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, UserGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { CreateFeedbackDto, FeedbackListQueryDto, UpdateFeedbackDto } from "./dto/feedback.dto.js";
import { PublicMessageDto } from "./dto/public-message.dto.js";
import { FeedbackService } from "./feedback.service.js";
import { FeedbackVo } from "./vo/feedback.vo.js";

@ApiTags("feedback")
@ApiBearerAuth()
@Controller("feedback")
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Get()
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "List feedback", description: "Admin only. Includes the IP address each was sent from (`submitterIp`)." })
  @ApiOkResponse({ type: FeedbackVo, isArray: true })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid order, limit or filter" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  list(@Query() query: FeedbackListQueryDto): Promise<FeedbackVo[]> {
    return this.feedback.list(query);
  }

  @Post("public")
  @ApiOperation({ summary: "Public Contact Us / Feedback message", description: "No login; reCAPTCHA and rate limit. Reaches Admin → Feedback." })
  @ApiCreatedResponse({ description: "{ reference: 'FB-…' }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  createPublic(@Body() body: PublicMessageDto, @ClientIp() ip: string | null): Promise<{ reference: string }> {
    return this.feedback.createPublic(body, ip);
  }

  @Post()
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Create a feedback", description: "Any logged-in user." })
  @ApiCreatedResponse({ type: FeedbackVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  create(@Body() body: CreateFeedbackDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null): Promise<FeedbackVo> {
    return this.feedback.create(body, user, ip);
  }

  @Patch(":id")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update a feedback", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiOkResponse({ type: FeedbackVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Record not found" })
  update(@Param("id") id: string, @Body() body: UpdateFeedbackDto): Promise<FeedbackVo> {
    return this.feedback.update(id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Delete a feedback", description: "Admin only." })
  @ApiParam({ name: "id", description: "Record id" })
  @ApiNoContentResponse({ description: "Deleted (also when the id did not exist)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  remove(@Param("id") id: string): Promise<void> {
    return this.feedback.remove(id);
  }
}
