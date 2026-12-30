import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Param,
  Post,
  Put,
  Query,
  Req,
  RequestMethod,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import type { Request, Response } from "express";
import { ClientIp } from "../common/decorators/client-ip.decorator.js";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, UserGuard } from "../common/guards/auth.guards.js";
import { fundingPayLimiter, fundingWebhookLimiter } from "../common/rate-limit/limiters.js";
import type { UserRow } from "../common/session/session.service.js";
import {
  AdjustmentDto,
  AdminPaymentsQueryDto,
  AuditQueryDto,
  CreateOrderDto,
  FundingSettingsDto,
  HistoryQueryDto,
  PaymentFailureDto,
  ReportQueryDto,
  ReviewPaymentDto,
  VerifyPaymentDto,
} from "./npsi-funding.dto.js";
import { FundingGateway } from "./npsi-funding.gateway.js";
import { FUNDING_ORDERS_PATH, FUNDING_ROUTE, FUNDING_WEBHOOK_PATH } from "./npsi-funding.routes.js";
import { NpsiFundingService } from "./npsi-funding.service.js";

const sendPdf = (response: Response, { file, name }: { file: Buffer; name: string }) => {
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  response.setHeader("Cache-Control", "no-store");
  response.send(file);
};

@ApiTags("NPSI Funding")
@Controller(FUNDING_ROUTE)
export class NpsiFundingController {
  constructor(private readonly service: NpsiFundingService) {}

  // ---- Member ----

  @Get("me")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "My NPSI Funding: whether I may pay, the amounts, the year's months (approved / pending / rejected / not paid) and my payments",
  })
  @ApiOkResponse({ description: "{ eligible, reason, enabled, amounts, gateway, member, currentPeriod, year, months[], payments[] }" })
  mine(@CurrentUser() user: UserRow, @Query() query: HistoryQueryDto) {
    return this.service.overview(user, query.year);
  }

  @Post("orders")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Start a contribution (₹500 or ₹1,000) for a month: creates the gateway order and returns what Checkout needs",
    description: "The member, member id and family id come from the login, never from the request. Same idempotencyKey → same order.",
  })
  @ApiOkResponse({ description: "{ payment, checkout: { gateway, keyId, orderId, amountPaise, currency, name, description, prefill } }" })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Amount or month not allowed" })
  @ApiForbiddenResponse({ type: ErrorVo, description: "Not a Core Team member (or not a registered member, per the settings)" })
  @ApiConflictResponse({ type: ErrorVo, description: "This month is already paid, or contributions are paused" })
  @ApiServiceUnavailableResponse({ type: ErrorVo, description: "No payment gateway configured" })
  createOrder(@Body() dto: CreateOrderDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.createOrder(user, dto, ip);
  }

  @Post("orders/:id/verifications")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @HttpCode(200)
  @ApiOperation({
    summary: "Checkout's answer: the signature and the gateway's own record are checked server-side; the payment becomes PAID (awaiting approval)",
  })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Signature invalid, or the payment does not match the order" })
  @ApiNotFoundResponse({ type: ErrorVo })
  verify(@Param("id") id: string, @Body() dto: VerifyPaymentDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.verify(user, id, dto, ip);
  }

  @Post("orders/:id/failures")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @HttpCode(200)
  @ApiOperation({ summary: "Checkout failed or was closed: the unpaid order is closed so the month can be paid again" })
  @ApiNotFoundResponse({ type: ErrorVo })
  fail(@Param("id") id: string, @Body() dto: PaymentFailureDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.reportFailure(user, id, dto, ip);
  }

  @Post("orders/:id/simulated-payments")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @HttpCode(200)
  @ApiOperation({
    summary: "Development / test servers without Razorpay keys only: the simulated gateway's successful payment (then sent to verifications)",
  })
  @ApiNotFoundResponse({ type: ErrorVo, description: "Not the simulated gateway" })
  simulated(@Param("id") id: string, @CurrentUser() user: UserRow) {
    return this.service.simulatedPayment(user, id);
  }

  @Get("payments/:id/receipt")
  @UseGuards(UserGuard)
  @ApiBearerAuth()
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "PDF receipt of my approved contribution" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo, description: "Not approved yet" })
  async receipt(@Param("id") id: string, @CurrentUser() user: UserRow, @Res() response: Response) {
    sendPdf(response, await this.service.receipt(user, id));
  }

  // ---- Gateway ----

  @Post("webhooks/razorpay")
  @HttpCode(200)
  @ApiOperation({
    summary: "Razorpay webhook (payment.captured, order.paid, payment.failed, refund.processed), signed with RAZORPAY_WEBHOOK_SECRET",
    description: "Each event id is acted on once. Not for clients.",
  })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Invalid signature" })
  webhook(
    @Req() request: Request & { rawBody?: Buffer },
    @Headers("x-razorpay-signature") signature: string | undefined,
    @Headers("x-razorpay-event-id") eventId: string | undefined,
    @ClientIp() ip: string | null,
  ) {
    return this.service.webhook(request.rawBody, signature, eventId, ip);
  }

  // ---- Super admin ----

  @Get("admin/dashboard")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: the year's totals, this month, pending verification and recent payments" })
  @ApiForbiddenResponse({ type: ErrorVo })
  dashboard(@Query() query: HistoryQueryDto) {
    return this.service.dashboard(query.year);
  }

  @Get("admin/payments")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: payments, searchable, sortable and filterable (approval, payment status, kind, year, month, amount)" })
  @ApiOkResponse({ description: "{ rows[], total, page, pageSize, totalAmount, totalRefunded }" })
  @ApiForbiddenResponse({ type: ErrorVo })
  payments(@Query() query: AdminPaymentsQueryDto) {
    return this.service.list(query);
  }

  @Get("admin/payments/:id")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: one payment with its refunds / reversals, audit log and the member's history" })
  @ApiNotFoundResponse({ type: ErrorVo })
  payment(@Param("id") id: string) {
    return this.service.detail(id);
  }

  @Post("admin/payments/:id/reviews")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @HttpCode(200)
  @ApiOperation({ summary: "Super admin: approve a verified payment, or reject it (reason required); the member is notified" })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Rejection reason missing" })
  @ApiConflictResponse({ type: ErrorVo, description: "Not in a state that can be approved / rejected" })
  review(@Param("id") id: string, @Body() dto: ReviewPaymentDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.review(id, dto, user, ip);
  }

  @Post("admin/payments/:id/adjustments")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Super admin: refund (through the gateway) or record a reversal; an adjustment record with a negative amount is added",
  })
  @ApiBadRequestResponse({ type: ErrorVo, description: "Reason missing or amount too high" })
  @ApiConflictResponse({ type: ErrorVo, description: "Not a paid payment" })
  adjust(@Param("id") id: string, @Body() dto: AdjustmentDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.adjust(id, dto, user, ip);
  }

  @Post("admin/payments/:id/reconciliations")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @HttpCode(200)
  @ApiOperation({ summary: "Super admin: check an open order's payment with the gateway (by its razorpay_payment_id) and record it if captured" })
  @ApiNotFoundResponse({ type: ErrorVo })
  reconcile(@Param("id") id: string, @Body() dto: PaymentFailureDto, @CurrentUser() user: UserRow, @ClientIp() ip: string | null) {
    return this.service.reconcile(id, user, dto.gatewayPaymentId, ip);
  }

  @Get("admin/payments/:id/receipt")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "Super admin: a member's receipt" })
  @ApiNotFoundResponse({ type: ErrorVo })
  async adminReceipt(@Param("id") id: string, @CurrentUser() user: UserRow, @Res() response: Response) {
    sendPdf(response, await this.service.receipt(user, id, true));
  }

  @Get("admin/reports")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: monthly and yearly totals, amount-wise collection and member-wise history for a year" })
  report(@Query() query: ReportQueryDto) {
    return this.service.report(query.year);
  }

  @Get("admin/reports/pdf")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiProduces("application/pdf")
  @ApiOperation({ summary: "Super admin: the year's report as a PDF" })
  async reportPdf(@Query() query: ReportQueryDto, @Res() response: Response) {
    sendPdf(response, await this.service.reportFile(query.year));
  }

  @Get("admin/audit-logs")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: the audit log (all, or one payment's)" })
  audit(@Query() query: AuditQueryDto) {
    return this.service.audit(query);
  }

  @Get("admin/settings")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: funding settings and the gateway's state (test / live, webhook)" })
  settings() {
    return this.service.adminSettings();
  }

  @Put("admin/settings")
  @UseGuards(AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Super admin: turn contributions on / off, the amounts offered, who may pay, purpose and receipt note" })
  @ApiBadRequestResponse({ type: ErrorVo })
  updateSettings(@Body() dto: FundingSettingsDto, @CurrentUser() user: UserRow) {
    return this.service.updateSettings(dto, user);
  }
}

@Module({ controllers: [NpsiFundingController], providers: [NpsiFundingService, FundingGateway] })
export class NpsiFundingModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(fundingPayLimiter).forRoutes(
      ...["", "/:id/verifications", "/:id/failures", "/:id/simulated-payments"].map((tail) => ({
        path: `${FUNDING_ORDERS_PATH}${tail}`,
        method: RequestMethod.POST,
      })),
    );
    consumer.apply(fundingWebhookLimiter).forRoutes({ path: FUNDING_WEBHOOK_PATH, method: RequestMethod.POST });
  }
}
