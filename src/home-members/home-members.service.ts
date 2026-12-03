import { Injectable } from "@nestjs/common";
import { indiaDate } from "../common/validation/fields.js";
import { PrismaService } from "../database/prisma.service.js";
import { byName, isBirthdayOn, isHead } from "./home-members.rules.js";

// A member made inactive (removed from the family's active list) is not wished.
const HIDDEN_MEMBER = ["INACTIVE", "Inactive", "REJECTED"];
// Names typed with extra spaces ("Arvind   Patidar") are shown tidy.
const tidy = (value: string | null | undefined) => (value || "").replace(/\s+/g, " ").trim();
const tidyOrNull = (value: string | null | undefined) => tidy(value) || null;
const MAX_HEADS = 200;

@Injectable()
export class HomeMembersService {
  constructor(private readonly db: PrismaService) {}

  // The photo of a family's owner account, for heads without a member photo.
  private async ownerPhotos(ownerIds: (string | null)[]): Promise<Map<string, string>> {
    const ids = [...new Set(ownerIds.filter((id): id is string => Boolean(id)))];
    if (!ids.length) return new Map();
    const users = await this.db.user.findMany({ where: { id: { in: ids }, photoUrl: { not: null } }, select: { id: true, photoUrl: true } });
    return new Map(users.filter((u) => u.photoUrl).map((u) => [u.id, u.photoUrl as string]));
  }

  // "NPS Family Heads": the heads of the families shown on the home page, in alphabetical order of the head's name.
  // (The first MAX_HEADS families by registration are taken, so the list stays bounded; then sorted by name.)
  async familyHeads() {
    const families = await this.db.family.findMany({
      where: { status: "ACTIVE", showOnHome: true },
      orderBy: [{ registrationDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: MAX_HEADS,
      select: {
        id: true,
        headName: true,
        village: true,
        nativePlace: true,
        ownerUserId: true,
        members: { select: { name: true, relationship: true, photoUrl: true } },
      },
    });
    const photos = await this.ownerPhotos(families.map((family) => family.ownerUserId));
    return families
      .map((family) => {
        const head = family.members.find((member) => isHead(member.relationship));
        return {
          id: family.id,
          name: tidy(head?.name || family.headName),
          place: tidyOrNull(family.village || family.nativePlace),
          photoUrl: head?.photoUrl || (family.ownerUserId ? photos.get(family.ownerUserId) : null) || null,
        };
      })
      .filter((head) => head.name)
      .sort(byName);
  }

  // "Today Birthday": every member of the chosen families whose birthday is today (India time), any age, the head or a
  // member the family added (also one still PENDING); not a member made INACTIVE. The same person saved twice (same
  // name and birth date, in one family or two, e.g. a daughter also added by her in-laws) is wished once.
  async birthdaysToday(today = indiaDate()) {
    const members = await this.db.familyMember.findMany({
      where: {
        dob: { not: null },
        OR: [{ status: null }, { status: { notIn: HIDDEN_MEMBER } }],
        family: { status: "ACTIVE", showOnHome: true },
      },
      select: {
        id: true,
        name: true,
        dob: true,
        relationship: true,
        photoUrl: true,
        status: true,
        family: { select: { village: true, nativePlace: true, ownerUserId: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 20000,
    });
    const seen = new Map<string, (typeof members)[number]>();
    for (const member of members) {
      if (!member.dob || !isBirthdayOn(member.dob, today)) continue;
      const key = `${tidy(member.name).toLowerCase()}|${member.dob.toISOString().slice(0, 10)}`;
      const kept = seen.get(key);
      // Of two copies, the ACTIVE one (else the one with a photo) is kept.
      if (!kept || (kept.status !== "ACTIVE" && member.status === "ACTIVE") || (!kept.photoUrl && member.photoUrl && kept.status === member.status))
        seen.set(key, member);
    }
    const todays = [...seen.values()];
    const photos = await this.ownerPhotos(todays.filter((member) => isHead(member.relationship)).map((member) => member.family.ownerUserId));
    return todays
      .map((member) => ({
        id: member.id,
        name: tidy(member.name),
        place: tidyOrNull(member.family.village || member.family.nativePlace),
        photoUrl: member.photoUrl || (isHead(member.relationship) && member.family.ownerUserId ? photos.get(member.family.ownerUserId) : null) || null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // "Today Anniversary": members of the chosen families whose marriage anniversary is today (India time), not one made
  // INACTIVE. Husband and wife of one family with the same anniversary are one card ("Ramesh Patidar & Sita Patidar",
  // the head first); the wish goes to the first of them. No dates or years are shown.
  async anniversariesToday(today = indiaDate()) {
    const members = await this.db.familyMember.findMany({
      where: {
        anniversaryDate: { not: null },
        OR: [{ status: null }, { status: { notIn: HIDDEN_MEMBER } }],
        family: { status: "ACTIVE", showOnHome: true },
      },
      select: {
        id: true,
        name: true,
        anniversaryDate: true,
        relationship: true,
        photoUrl: true,
        familyId: true,
        createdAt: true,
        family: { select: { village: true, nativePlace: true, ownerUserId: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 20000,
    });
    const todays = members.filter((member) => member.anniversaryDate && isBirthdayOn(member.anniversaryDate, today));
    const photos = await this.ownerPhotos(todays.filter((member) => isHead(member.relationship)).map((member) => member.family.ownerUserId));
    const couples = new Map<string, typeof todays>();
    for (const member of todays) {
      const key = `${member.familyId}|${member.anniversaryDate?.toISOString().slice(0, 10)}`;
      couples.set(key, [...(couples.get(key) ?? []), member]);
    }
    return [...couples.values()]
      .map((group) => {
        const people = [...group].sort((a, b) => Number(isHead(b.relationship)) - Number(isHead(a.relationship))).slice(0, 2);
        const photoOf = (member: (typeof people)[number]) =>
          member.photoUrl || (isHead(member.relationship) && member.family.ownerUserId ? photos.get(member.family.ownerUserId) : null) || null;
        return {
          id: people[0].id,
          name: people.map((member) => tidy(member.name)).join(" & "),
          names: people.map((member) => tidy(member.name)),
          place: tidyOrNull(people[0].family.village || people[0].family.nativePlace),
          photoUrl: photoOf(people[0]),
          partnerPhotoUrl: people[1] ? photoOf(people[1]) : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
