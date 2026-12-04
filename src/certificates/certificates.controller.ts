import { Body, Controller, Get, Global, HttpCode, Module, Param, Post, Put, Res, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard } from "../common/guards/auth.guards.js";
import type { UserRow } from "../common/session/session.service.js";
import { CertificateParamsDto, CertificatePreviewDto, CertificateSettingsDto, CertificateWhatsappDto } from "./certificates.dto.js";
import { CertificatesService } from "./certificates.service.js";

const sendPdf = (response: Response, file: { filename: string; content: Buffer }, inline = true) => {
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${file.filename}"`);
  response.setHeader("Cache-Control", "no-store");
  response.end(file.content);
};

// Admin → Registration Certificates (super admin only).
@ApiTags("certificates")
@Controller("certificates")
@UseGuards(AdminGuard)
@ApiUnauthorizedResponse({ type: ErrorVo })
@ApiForbiddenResponse({ type: ErrorVo })
export class CertificatesController {
  constructor(private readonly certificates: CertificatesService) {}

  @Get()
  @ApiOperation({ summary: "Every approved family (head) and student with their certificate's email / WhatsApp status" })
  @ApiOkResponse({ description: "[{ kind, number, name, date, email, mobile, village, emailedAt, emailStatus, whatsappAt, … }]" })
  list() {
    return this.certificates.list();
  }

  @Get("settings")
  @ApiOperation({ summary: "The certificate texts and whether new members get it by email" })
  settings() {
    return this.certificates.settings();
  }

  @Put("settings")
  @ApiOperation({ summary: "Save the certificate texts and the automatic email option" })
  @ApiBadRequestResponse({ type: ErrorVo })
  save(@Body() body: CertificateSettingsDto, @CurrentUser() user: UserRow) {
    return this.certificates.saveSettings(body, user);
  }

  @Post("previews")
  @HttpCode(200)
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "A sample certificate (PDF) with these texts" })
  @ApiBadRequestResponse({ type: ErrorVo })
  async preview(@Body() body: CertificatePreviewDto, @Res() response: Response) {
    sendPdf(response, { filename: "certificate-preview.pdf", content: await this.certificates.preview(body) });
  }

  @Get(":kind/:number/pdf")
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "One member's certificate (PDF)" })
  @ApiNotFoundResponse({ type: ErrorVo })
  async pdf(@Param() params: CertificateParamsDto, @Res() response: Response) {
    sendPdf(response, await this.certificates.pdf(params.kind, params.number));
  }

  @Post(":kind/:number/emails")
  @HttpCode(200)
  @ApiOperation({ summary: "Email the certificate (PDF attached) to the member now" })
  @ApiOkResponse({ description: "{ sent, to, detail }" })
  @ApiNotFoundResponse({ type: ErrorVo })
  email(@Param() params: CertificateParamsDto) {
    return this.certificates.email(params.kind, params.number);
  }

  @Post(":kind/:number/whatsapp")
  @HttpCode(200)
  @ApiOperation({ summary: "Send by WhatsApp (API, when set up), or record that it was shared by hand (manual: true)" })
  @ApiOkResponse({ description: "{ sent, detail }" })
  @ApiNotFoundResponse({ type: ErrorVo })
  whatsapp(@Param() params: CertificateParamsDto, @Body() body: CertificateWhatsappDto) {
    return this.certificates.whatsapp(params.kind, params.number, body.manual === true);
  }
}

// The certificate PDF behind its unguessable link (WhatsApp document messages fetch it from here).
@ApiTags("certificates")
@Controller("certificate-files")
export class CertificateFilesController {
  constructor(private readonly certificates: CertificatesService) {}

  @Get(":token")
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "Public: a certificate PDF by its random link token" })
  @ApiNotFoundResponse({ type: ErrorVo })
  async file(@Param("token") token: string, @Res() response: Response) {
    sendPdf(response, await this.certificates.pdfByToken(token.replace(/\.pdf$/, "")));
  }
}

@Global()
@Module({ controllers: [CertificatesController, CertificateFilesController], providers: [CertificatesService], exports: [CertificatesService] })
export class CertificatesModule {}
