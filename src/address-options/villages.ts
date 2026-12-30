import { OFFICIAL_VILLAGES, villageSpellingKey } from "../common/utils/villages.js";
import type { PrismaService } from "../database/prisma.service.js";

// The community's villages in Khargone district (owner, 2026-12-30): the active VILLAGE rows of the managed list, which
// the super admin adds to, renames and switches off (Admin → Khargone Villages). Seeded with the 63 official villages;
// if the list is somehow empty the built-in names stand in, so registration never loses every village.
export type Village = { value: string; labelHi: string | null };

export const activeVillages = async (db: Pick<PrismaService, "addressOption">): Promise<Village[]> => {
  const rows = await db.addressOption.findMany({
    where: { kind: "VILLAGE", city: "", active: true },
    select: { value: true, labelHi: true },
    orderBy: [{ sortOrder: "asc" }, { value: "asc" }],
  });
  return rows.length ? rows : OFFICIAL_VILLAGES.map(([value, labelHi]) => ({ value, labelHi }));
};

// The village's name as listed (English), for any spelling of the English or Hindi name that differs only in case,
// spaces, hyphens or brackets; null when it isn't one of the listed villages.
export const matchVillage = (villages: readonly Village[], input: string | null | undefined): string | null => {
  const key = villageSpellingKey(String(input ?? ""));
  if (!key) return null;
  const hit = villages.find((village) => villageSpellingKey(village.value) === key || (village.labelHi && villageSpellingKey(village.labelHi) === key));
  return hit?.value ?? null;
};
