import {
  Body,
  Controller,
  Get,
  HttpCode,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Param,
  Post,
  Query,
  RequestMethod,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../common/decorators/current-user.decorator.js";
import { ErrorVo } from "../common/filters/error.vo.js";
import { AdminGuard, UserGuard } from "../common/guards/auth.guards.js";
import { roomSubmitLimiter } from "../common/rate-limit/limiters.js";
import type { UserRow } from "../common/session/session.service.js";
import { TravelListDto, TravelRequestDto, TravelStatusDto } from "./travel-requests.dto.js";
import { TravelRequestsService } from "./travel-requests.service.js";

@ApiTags("Travel help")
@Controller("travel-requests")
@ApiBearerAuth()
export class TravelRequestsController {
  constructor(private readonly service: TravelRequestsService) {}

  @Get("me")
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Member: the form's starting values (name, mobile) and my travel requests" })
  @ApiForbiddenResponse({ type: ErrorVo, description: "TRAVEL_MEMBERS_ONLY: not a registered family member or student" })
  mine(@CurrentUser() user: UserRow) {
    return this.service.mine(user);
  }

  @Post()
  @UseGuards(UserGuard)
  @ApiOperation({ summary: "Member: ask for travel help; every family head gets it by email and SMS / WhatsApp" })
  @ApiCreatedResponse({ description: "{ request, alert: { recipients, mode } }" })
  @ApiBadRequestResponse({ type: ErrorVo })
  @ApiForbiddenResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo, description: "Too many open requests" })
  @ApiTooManyRequestsResponse({ type: ErrorVo, description: "More than 3 requests in 24 hours" })
  create(@CurrentUser() user: UserRow, @Body() dto: TravelRequestDto) {
    return this.service.create(user, dto);
  }

  @Post(":id/status")
  @UseGuards(UserGuard)
  @HttpCode(200)
  @ApiOperation({ summary: "Member: close my request (found a ride) or cancel it" })
  @ApiNotFoundResponse({ type: ErrorVo })
  @ApiConflictResponse({ type: ErrorVo })
  setStatus(@CurrentUser() user: UserRow, @Param("id") id: string, @Body() dto: TravelStatusDto) {
    return this.service.setStatus(user, id, dto);
  }

  @Get()
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Admin: all travel requests" })
  @ApiForbiddenResponse({ type: ErrorVo })
  list(@Query() query: TravelListDto) {
    return this.service.list(query);
  }
}

@Module({ controllers: [TravelRequestsController], providers: [TravelRequestsService] })
export class TravelRequestsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(roomSubmitLimiter).forRoutes({ path: "travel-requests", method: RequestMethod.POST });
  }
}
