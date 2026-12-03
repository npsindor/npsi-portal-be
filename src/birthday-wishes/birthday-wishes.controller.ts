import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { Response } from "express";
import { ClientIp } from "../common/decorators/client-ip.decorator.js";
import { CurrentUser, OptionalUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, OptionalUserGuard, UserGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { BirthdayWishesService } from "./birthday-wishes.service.js";
import { BirthdayWishListQueryDto, CreateBirthdayWishDto, ModerateBirthdayWishDto } from "./dto/birthday-wishes.dto.js";
import { AdminBirthdayWishVo, FamilyBirthdayWishesVo, SentBirthdayWishVo } from "./vo/birthday-wishes.vo.js";

@ApiTags("birthday-wishes")
@Controller()
export class BirthdayWishesController {
  constructor(private readonly wishes: BirthdayWishesService) {}

  @Post("birthday-wishes")
  @UseGuards(OptionalUserGuard)
  @ApiOperation({
    summary: "Send a birthday or anniversary wish to someone on today's home page list",
    description:
      "Public. Logged in: sent under the account's name. Public visitor: senderName and reCAPTCHA required; the IP address is kept for spam checks (super admin only). The same clientRequestId (or the same message again) returns the saved wish with 200.",
  })
  @ApiCreatedResponse({ type: SentBirthdayWishVo })
  @ApiOkResponse({ type: SentBirthdayWishVo, description: "Already sent (same request or same message)" })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Not on today's birthday list, missing name or message, reCAPTCHA failed" })
  @ApiConflictResponse({ type: ErrorVo, description: "clientRequestId already used for another member" })
  @ApiTooManyRequestsResponse({ type: ErrorVo, description: "Too many wishes from this sender" })
  async create(
    @Body() body: CreateBirthdayWishDto,
    @OptionalUser() user: UserRow | null,
    @ClientIp() ip: string | null,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SentBirthdayWishVo> {
    const { status, wish } = await this.wishes.create(body, user, ip);
    response.status(status);
    return wish;
  }

  @Get("me/birthday-wishes")
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Birthday Wishes received by the members of the logged-in account's family (visible ones, newest first)" })
  @ApiOkResponse({ type: FamilyBirthdayWishesVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  mine(@CurrentUser() user: UserRow): Promise<FamilyBirthdayWishesVo> {
    return this.wishes.forMyFamily(user);
  }

  @Get("birthday-wishes")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "All birthday wishes with sender details and public visitors' IP addresses", description: "Super admin only." })
  @ApiOkResponse({ type: AdminBirthdayWishVo, isArray: true })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  list(@Query() query: BirthdayWishListQueryDto): Promise<AdminBirthdayWishVo[]> {
    return this.wishes.list(query);
  }

  @Patch("birthday-wishes/:id")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Hide a birthday wish (spam, abuse) or show it again", description: "Super admin only. Recorded in the audit log." })
  @ApiParam({ name: "id", description: "Wish id" })
  @ApiOkResponse({ type: AdminBirthdayWishVo })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo })
  moderate(@Param("id") id: string, @Body() body: ModerateBirthdayWishDto, @CurrentUser() user: UserRow): Promise<AdminBirthdayWishVo> {
    return this.wishes.moderate(id, body, user);
  }

  @Delete("birthday-wishes/:id")
  @HttpCode(204)
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Delete a birthday wish", description: "Super admin only. A copy is kept in the audit log." })
  @ApiParam({ name: "id", description: "Wish id" })
  @ApiNoContentResponse({ description: "Deleted (also when the id did not exist)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  remove(@Param("id") id: string): Promise<void> {
    return this.wishes.remove(id);
  }
}
