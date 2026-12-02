import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from "@nestjs/common";
import { birthdayWishLimiter } from "../common/rate-limit/limiters.js";
import { HomeMembersModule } from "../home-members/home-members.controller.js";
import { MembershipModule } from "../membership/membership.module.js";
import { BirthdayWishesController } from "./birthday-wishes.controller.js";
import { BirthdayWishesRepository } from "./birthday-wishes.repository.js";
import { BirthdayWishesService } from "./birthday-wishes.service.js";

@Module({
  imports: [MembershipModule, HomeMembersModule],
  controllers: [BirthdayWishesController],
  providers: [BirthdayWishesService, BirthdayWishesRepository],
})
export class BirthdayWishesModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(birthdayWishLimiter).forRoutes({ path: "birthday-wishes", method: RequestMethod.POST });
  }
}
