import {
  Body,
  Controller,
  Get,
  HttpCode,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Param,
  Patch,
  Post,
  Query,
  RequestMethod,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, UserGuard } from "../common/guards/auth.guards.js";
import { roomSubmitLimiter } from "../common/rate-limit/limiters.js";
import type { UserRow } from "../common/session/session.service.js";
import { BloodDonationDto, CertificateWhatsappDto, CourierDto, DonationListDto, DonationReviewDto } from "./blood-donations.dto.js";
import { BloodDonationsService } from "./blood-donations.service.js";

const sendPdf = (response: Response, file: { filename: string; content: Buffer }) => {
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
  response.setHeader("Cache-Control", "no-store");
  response.end(file.content);
};

@ApiTags("Blood donations")
@Controller("blood-donations")
@ApiBearerAuth()
export class BloodDonationsController {
  constructor(private readonly service: BloodDonationsService) {}

  @Get("me")
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Member: the form's starting values (name, mobile, email, group, postal address) and my reported donations" })
  @ApiForbiddenResponse({ type: ErrorVo, description: "BLOOD_MEMBERS_ONLY: not a registered community member" })
  mine(@CurrentUser() user: UserRow) {
    return this.service.mine(user);
  }

  @Post()
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Member: report a blood donation (I donated); the admin confirms it and the certificate is issued" })
  @ApiCreatedResponse({ description: "The report, PENDING" })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Missing or invalid field, date not within the last 180 days" })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo, description: "A donation on this date was already reported" })
  report(@CurrentUser() user: UserRow, @Body() dto: BloodDonationDto) {
    return this.service.report(user, dto);
  }

  @Get()
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Admin: all reported donations (optionally by status) with counts" })
  @ApiForbiddenResponse({ type: ErrorVo })
  list(@Query() query: DonationListDto) {
    return this.service.list(query);
  }

  @Post(":id/review")
  @UseGuards(AdminGuard)
  @HttpCode(200)
  @ApiOperation({ summary: "Admin: confirm (certificate number, email / WhatsApp) or reject (reason required)" })
  @ApiOkResponse({ description: "{ donation, email, whatsapp }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo })
  review(@Param("id") id: string, @Body() dto: DonationReviewDto, @CurrentUser() admin: UserRow) {
    return this.service.review(id, dto, admin);
  }

  @Patch(":id/courier")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Admin: printed / dispatched / delivered, courier name, tracking number, postal address" })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo, description: "Not confirmed yet" })
  courier(@Param("id") id: string, @Body() dto: CourierDto) {
    return this.service.courier(id, dto);
  }

  @Get(":id/certificate")
  @UseGuards(UserGuard)
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "The Blood Donation Certificate (PDF): the admin, or the donor for their own confirmed donation" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo, description: "Not confirmed yet" })
  async certificate(@Param("id") id: string, @CurrentUser() user: UserRow, @Res() response: Response) {
    sendPdf(response, await this.service.pdf(id, user));
  }

  @Post(":id/certificate-emails")
  @UseGuards(AdminGuard)
  @HttpCode(200)
  @ApiOperation({ summary: "Admin: email the certificate (PDF attached) now" })
  @ApiOkResponse({ description: "{ sent, to, detail }" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo })
  email(@Param("id") id: string) {
    return this.service.email(id);
  }

  @Post(":id/certificate-whatsapp")
  @UseGuards(AdminGuard)
  @HttpCode(200)
  @ApiOperation({ summary: "Admin: send by WhatsApp (API, when set up), or record that it was shared by hand (manual: true)" })
  @ApiOkResponse({ description: "{ sent, detail }" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo })
  whatsapp(@Param("id") id: string, @Body() body: CertificateWhatsappDto) {
    return this.service.whatsapp(id, body.manual === true);
  }
}

// The certificate PDF behind its unguessable link (WhatsApp document messages fetch it from here).
@ApiTags("Blood donations")
@Controller("blood-donation-files")
export class BloodDonationFilesController {
  constructor(private readonly service: BloodDonationsService) {}

  @Get(":token")
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "Public: a blood donation certificate PDF by its random link token" })
  @ApiNotFoundResponse({ type: ErrorVo })
  async file(@Param("token") token: string, @Res() response: Response) {
    sendPdf(response, await this.service.pdfByToken(token.replace(/\.pdf$/, "")));
  }
}

@Module({ controllers: [BloodDonationsController, BloodDonationFilesController], providers: [BloodDonationsService] })
export class BloodDonationsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(roomSubmitLimiter).forRoutes({ path: "blood-donations", method: RequestMethod.POST });
  }
}
