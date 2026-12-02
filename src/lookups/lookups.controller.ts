import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, UserGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { ApplicationStatusQueryDto, CardTokenParamDto, EmailQueryDto, FamilyIdParamDto, MobileQueryDto } from "./dto/lookups.dto.js";
import { LOOKUP_ROUTES as R } from "./lookups.routes.js";
import { LookupsService } from "./lookups.service.js";
import { ApplicationStatusVo, AvailabilityVo, FamilyVerificationVo, StatsVo } from "./vo/lookups.vo.js";

@ApiTags("public lookups")
@Controller()
export class LookupsController {
  constructor(private readonly lookups: LookupsService) {}

  // Approved members only, 10 per 15 minutes: family ids are sequential, so this must not become a way to list families.
  @Get(R.verifyFamily)
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Look up a family by its id to confirm its name (transfer form; approved members only)" })
  @ApiUnauthorizedResponse({ type: ErrorVo, description: "Not logged in" })
  @ApiForbiddenResponse({ type: ErrorVo, description: "Not an approved family or student account" })
  @ApiOkResponse({ type: FamilyVerificationVo })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  verifyFamily(@Param() params: FamilyIdParamDto, @CurrentUser() user: UserRow): Promise<FamilyVerificationVo> {
    return this.lookups.verifyFamily(params.familyId, user);
  }

  @Get(R.verifyCard)
  @ApiOperation({ summary: "Verify a membership card by the random token in its QR code (public)" })
  @ApiOkResponse({ type: FamilyVerificationVo })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  verifyCard(@Param() params: CardTokenParamDto): Promise<FamilyVerificationVo> {
    return this.lookups.verifyCard(params.token);
  }

  @Get(R.applicationStatus)
  @ApiOperation({ summary: "Track a family application by its id and the applicant's mobile" })
  @ApiOkResponse({ type: ApplicationStatusVo })
  @ApiBadRequestResponse({ type: ErrorVo, description: "applicationId or mobile missing" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  applicationStatus(@Query() query: ApplicationStatusQueryDto): Promise<ApplicationStatusVo> {
    return this.lookups.applicationStatus(query);
  }

  // Admins only: the registration flow checks duplicates on the server when the form is sent, so the portal never needs
  // these; public, they told anyone whether a number or email is a member's (security finding 5, December 2026).
  @Get(R.mobileAvailability)
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Whether a mobile number is already registered anywhere on the portal (admins)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiOkResponse({ type: AvailabilityVo })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  @ApiInternalServerErrorResponse({ type: ErrorVo, description: "Unexpected server or database error" })
  mobileAvailability(@Query() query: MobileQueryDto): Promise<AvailabilityVo> {
    return this.lookups.mobileAvailability(query);
  }

  @Get(R.emailAvailability)
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Whether an email is already registered anywhere on the portal (admins)" })
  @ApiUnauthorizedResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiOkResponse({ type: AvailabilityVo })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  @ApiInternalServerErrorResponse({ type: ErrorVo, description: "Unexpected server or database error" })
  emailAvailability(@Query() query: EmailQueryDto): Promise<AvailabilityVo> {
    return this.lookups.emailAvailability(query);
  }

  @Get(R.stats)
  @ApiOperation({ summary: "Homepage counts: approved families, members, students and Shagun Bandhan profiles" })
  @ApiOkResponse({ type: StatsVo })
  @ApiInternalServerErrorResponse({ type: ErrorVo, description: "Unexpected server or database error" })
  stats(): Promise<StatsVo> {
    return this.lookups.stats();
  }
}
