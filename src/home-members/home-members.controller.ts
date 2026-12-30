import { Controller, Get, type MiddlewareConsumer, Module, type NestModule, RequestMethod } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags, ApiTooManyRequestsResponse } from "@nestjs/swagger";
import { homeListLimiter } from "../common/rate-limit/limiters.js";
import { HomeMembersService } from "./home-members.service.js";

@ApiTags("Home page")
@Controller("home-members")
export class HomeMembersController {
  constructor(private readonly service: HomeMembersService) {}

  @Get("family-heads")
  @ApiOperation({ summary: "Public: name, village and photo of the family heads shown on the home page, A to Z by name (no ids or contacts)" })
  @ApiOkResponse({ description: "[{ id, name, place, photoUrl }]" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  familyHeads() {
    return this.service.familyHeads();
  }

  @Get("khargone-family-heads")
  @ApiOperation({
    summary: "Public: name, village and photo of the heads of families living in Khargone district (its 63 community villages), A to Z (no ids or contacts)",
  })
  @ApiOkResponse({ description: "[{ id, name, place, photoUrl }]" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  khargoneFamilyHeads() {
    return this.service.khargoneFamilyHeads();
  }

  @Get("birthdays")
  @ApiOperation({ summary: "Public: today's birthdays (India time) of members of the families shown on the home page" })
  @ApiOkResponse({ description: "[{ id, name, place, photoUrl }] — no birth date or age" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  birthdays() {
    return this.service.birthdaysToday();
  }

  @Get("anniversaries")
  @ApiOperation({ summary: "Public: today's marriage anniversaries (India time) of the families shown on the home page; a couple is one card" })
  @ApiOkResponse({ description: "[{ id, name, names, place, photoUrl, partnerPhotoUrl }] — no dates or years" })
  @ApiTooManyRequestsResponse({ description: "Rate limit exceeded" })
  anniversaries() {
    return this.service.anniversariesToday();
  }
}

@Module({ controllers: [HomeMembersController], providers: [HomeMembersService], exports: [HomeMembersService] })
export class HomeMembersModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(homeListLimiter)
      .forRoutes(
        { path: "home-members/family-heads", method: RequestMethod.GET },
        { path: "home-members/khargone-family-heads", method: RequestMethod.GET },
        { path: "home-members/birthdays", method: RequestMethod.GET },
        { path: "home-members/anniversaries", method: RequestMethod.GET },
      );
  }
}
