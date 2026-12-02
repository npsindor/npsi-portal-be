import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { UserGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { EventRegistrationVo } from "../event-registrations/vo/event-registrations.vo.js";
import { FeedbackVo } from "../feedback/vo/feedback.vo.js";
import { MyHomeVisibilityDto } from "./dto/me.dto.js";
import { MeService } from "./me.service.js";
import { FamilyInvitationVo, MyFamilyVo, MyHomeVisibilityVo, MyOpenTransferRequestVo } from "./vo/me.vo.js";

@ApiTags("me")
@ApiBearerAuth()
@UseGuards(UserGuard)
@Controller("me")
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get("family")
  @ApiOperation({ summary: "The logged-in member's family, its members and their student record" })
  @ApiOkResponse({ type: MyFamilyVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  family(@CurrentUser() user: UserRow): Promise<MyFamilyVo> {
    return this.me.family(user);
  }

  @Get("feedback")
  @ApiOperation({ summary: "Feedback submitted with the logged-in member's email (latest 100)" })
  @ApiOkResponse({ type: FeedbackVo, isArray: true })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  feedback(@CurrentUser() user: UserRow): Promise<FeedbackVo[]> {
    return this.me.feedback(user);
  }

  @Get("transfer-requests")
  @ApiOperation({ summary: "Transfer requests the logged-in member filed that are still open (PENDING / CORRECTION_REQUIRED)" })
  @ApiOkResponse({ type: MyOpenTransferRequestVo, isArray: true })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  transferRequests(@CurrentUser() user: UserRow): Promise<MyOpenTransferRequestVo[]> {
    return this.me.openTransferRequests(user);
  }

  @Get("event-registrations")
  @ApiOperation({ summary: "The logged-in member's family's event registrations, cancelled ones included (newest first)" })
  @ApiOkResponse({ type: EventRegistrationVo, isArray: true })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  eventRegistrations(@CurrentUser() user: UserRow): Promise<EventRegistrationVo[]> {
    return this.me.eventRegistrations(user);
  }

  @Get("family-invitations")
  @ApiOperation({ summary: "Families that added this account's verified mobile / email to a member and wait for it to accept" })
  @ApiOkResponse({ type: FamilyInvitationVo, isArray: true })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  familyInvitations(@CurrentUser() user: UserRow): Promise<FamilyInvitationVo[]> {
    return this.me.familyInvitations(user);
  }

  @Post("family-invitations/:memberId/acceptance")
  @HttpCode(200)
  @ApiOperation({ summary: "Accept: the account joins that family through the member record (returns the account's family)" })
  @ApiOkResponse({ type: MyFamilyVo })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo, description: "Administrator accounts" })
  @ApiNotFoundResponse({ type: ErrorVo, description: "No invitation for this account" })
  @ApiConflictResponse({ type: ErrorVo, description: "The account already belongs to another family (use a transfer request)" })
  acceptFamilyInvitation(@Param("memberId") memberId: string, @CurrentUser() user: UserRow): Promise<MyFamilyVo> {
    return this.me.acceptFamilyInvitation(user, memberId);
  }

  @Delete("family-invitations/:memberId")
  @HttpCode(204)
  @ApiOperation({ summary: "Decline (\"this isn't me\"): this account's mobile / email is taken off the member; the member stays" })
  @ApiNoContentResponse()
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo, description: "No invitation for this account" })
  async declineFamilyInvitation(@Param("memberId") memberId: string, @CurrentUser() user: UserRow): Promise<void> {
    await this.me.declineFamilyInvitation(user, memberId);
  }

  @Put("home-visibility")
  @ApiOperation({ summary: "The head shows or hides the family on the home page (family heads, birthday wishes); on by default" })
  @ApiOkResponse({ type: MyHomeVisibilityVo })
  @ApiBadRequestResponse({ type: ErrorVo, description: "showOnHome missing or not true / false" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo, description: "Not the head's login" })
  setHomeVisibility(@Body() body: MyHomeVisibilityDto, @CurrentUser() user: UserRow): Promise<MyHomeVisibilityVo> {
    return this.me.setHomeVisibility(user, body.showOnHome);
  }
}
