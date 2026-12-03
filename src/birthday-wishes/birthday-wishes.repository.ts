import { Injectable } from "@nestjs/common";
import { type Db, PrismaService } from "../database/prisma.service.js";
import type { BirthdayWish, Prisma } from "../generated/prisma/client.js";
import type { WishWithRecipient } from "./vo/birthday-wishes.vo.js";

const WITH_RECIPIENT = { recipient: { select: { name: true, membershipId: true } } } as const;

@Injectable()
export class BirthdayWishesRepository {
  constructor(private readonly prisma: PrismaService) {}

  byClientRequestId(clientRequestId: string): Promise<BirthdayWish | null> {
    return this.prisma.birthdayWish.findUnique({ where: { clientRequestId } });
  }

  findById(id: string, db: Db = this.prisma): Promise<WishWithRecipient | null> {
    return db.birthdayWish.findUnique({ where: { id }, include: WITH_RECIPIENT });
  }

  // Wishes this sender (account, else IP address) already sent this member for this birthday.
  fromSender(recipientMemberId: string, birthdayDate: Date, occasion: string, sender: { userId: string | null; ip: string | null }): Promise<BirthdayWish[]> {
    const who: Prisma.BirthdayWishWhereInput = sender.userId ? { senderUserId: sender.userId } : { senderUserId: null, ipAddress: sender.ip };
    return this.prisma.birthdayWish.findMany({ where: { recipientMemberId, birthdayDate, occasion, ...who }, orderBy: { createdAt: "asc" } });
  }

  create(data: Prisma.BirthdayWishUncheckedCreateInput): Promise<BirthdayWish> {
    return this.prisma.birthdayWish.create({ data });
  }

  // The family's VISIBLE wishes, newest first, for members who are in that family now.
  forFamily(familyId: string, take = 1000): Promise<WishWithRecipient[]> {
    return this.prisma.birthdayWish.findMany({
      where: { moderationStatus: "VISIBLE", recipient: { familyId } },
      include: WITH_RECIPIENT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
    });
  }

  list(where: Prisma.BirthdayWishWhereInput, orderBy: Prisma.BirthdayWishOrderByWithRelationInput[], take: number, skip = 0): Promise<WishWithRecipient[]> {
    return this.prisma.birthdayWish.findMany({ where, orderBy, take, skip, include: WITH_RECIPIENT });
  }

  update(id: string, data: Prisma.BirthdayWishUncheckedUpdateInput, db: Db = this.prisma): Promise<WishWithRecipient> {
    return db.birthdayWish.update({ where: { id }, data, include: WITH_RECIPIENT });
  }

  async delete(id: string): Promise<void> {
    await this.prisma.birthdayWish.deleteMany({ where: { id } });
  }
}
