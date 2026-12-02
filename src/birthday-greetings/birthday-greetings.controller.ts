import { Body, Controller, Get, HttpCode, Module, Post, Put, Query, UseGuards } from "@nestjs/common";
import { ApiBadRequestResponse, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from "@nestjs/swagger";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { BirthdayGreetingsService } from "./birthday-greetings.service.js";
import { GreetingDayQueryDto, GreetingSettingsDto, PreviewDto } from "./dto/birthday-greetings.dto.js";

// Admin → Birthday Greetings (super admin only): the texts of the Sangathan's automatic birthday email and SMS, a
// preview and a test email, the day's birthdays with what was sent, and "send now".
@ApiTags("birthday-greetings")
@Controller("birthday-greetings")
@UseGuards(AdminGuard)
@ApiUnauthorizedResponse({ type: ErrorVo })
@ApiForbiddenResponse({ type: ErrorVo })
export class BirthdayGreetingsController {
  constructor(private readonly greetings: BirthdayGreetingsService) {}

  @Get("settings")
  @ApiOperation({ summary: "Greeting texts, channels on/off, send hour, and whether email / SMS are set up on the server" })
  @ApiOkResponse({ description: "Settings with defaults, placeholders, emailConfigured, smsChannel (SMS | WHATSAPP | null)" })
  settings() {
    return this.greetings.settings();
  }

  @Put("settings")
  @ApiOperation({ summary: "Save the greeting texts and options" })
  @ApiOkResponse({ description: "The saved settings" })
  @ApiBadRequestResponse({ type: ErrorVo })
  save(@Body() body: GreetingSettingsDto, @CurrentUser() user: UserRow) {
    return this.greetings.saveSettings(body, user);
  }

  @Post("previews")
  @HttpCode(200)
  @ApiOperation({ summary: "Render the email (subject, HTML, text) and SMS for these texts and a sample name" })
  @ApiOkResponse({ description: "{ subject, html, text, sms }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  preview(@Body() body: PreviewDto) {
    return this.greetings.preview(body);
  }

  @Post("tests")
  @HttpCode(200)
  @ApiOperation({ summary: "Send a test greeting email (these texts) to the admin's own email" })
  @ApiOkResponse({ description: "{ to, sent, detail }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  test(@Body() body: PreviewDto, @CurrentUser() user: UserRow) {
    return this.greetings.sendTest(body, user);
  }

  @Get()
  @ApiOperation({ summary: "A day's birthdays (today by default): where each greeting goes and its email / SMS status" })
  @ApiOkResponse({ description: "{ date, sendHour, people: [...] }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  day(@Query() query: GreetingDayQueryDto) {
    return this.greetings.day(query.date);
  }

  @Post("runs")
  @HttpCode(200)
  @ApiOperation({ summary: "Send today's greetings now (only those not sent yet; never twice)" })
  @ApiOkResponse({ description: "{ date, due, sent, failed, skipped }" })
  run() {
    return this.greetings.runToday(true);
  }
}

@Module({ controllers: [BirthdayGreetingsController], providers: [BirthdayGreetingsService] })
export class BirthdayGreetingsModule {}
