import type { Db } from "../../database/prisma.service.js";
import type { UserRow } from "../session/session.service.js";
import { canonicalVillage } from "../utils/villages.js";

// The admin work the super admin can hand to a registered member (Admin → Assign roles). Each area opens only the
// API routes of its admin page. Approval areas: read + approve, for the member's villages; creating, editing and
// deleting records stay with the super admin. Website content areas (one admin page each): add, edit, hide and
// delete that page's content; they have no village limit.
export const APPROVAL_AREAS = ["REGISTRATIONS", "STUDENT_REGISTRATIONS", "PAYMENTS", "FAMILIES"] as const;
export const CONTENT_AREAS = ["HOME_HIGHLIGHTS", "PAGE_CONTENT", "NEWS", "COMMUNITY_SERVICES"] as const;
export const ADMIN_AREAS = [...APPROVAL_AREAS, ...CONTENT_AREAS] as const;
export type AdminArea = (typeof ADMIN_AREAS)[number];
export const isContentArea = (area: string): boolean => (CONTENT_AREAS as readonly string[]).includes(area);

// What the current account may do in the admin portal. superAdmin: everything, every village.
export interface AdminScope {
  superAdmin: boolean;
  areas: AdminArea[];
  allVillages: boolean;
  villages: string[];
}

export const SUPER_ADMIN_SCOPE: AdminScope = { superAdmin: true, areas: [...ADMIN_AREAS], allVillages: true, villages: [] };
export const OUTSIDE_VILLAGES = "This record belongs to a village outside your admin access.";

const key = (value: string | null | undefined) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];

// null: no admin access at all. A staff account must still be an active, verified login.
export async function adminScopeOf(db: Db, user: UserRow | null): Promise<AdminScope | null> {
  if (!user) return null;
  if (user.role === "admin") return SUPER_ADMIN_SCOPE;
  if (user.status !== "active" || !user.isVerified) return null;
  const row = await db.adminAccess.findUnique({ where: { userId: user.id } });
  if (!row?.active) return null;
  const areas = strings(row.areas).filter((area): area is AdminArea => (ADMIN_AREAS as readonly string[]).includes(area));
  if (!areas.length) return null;
  // Read in their correct spelling, so a village saved as "Ghegoan" still matches the "Ghegawa" records.
  return { superAdmin: false, areas, allVillages: row.allVillages, villages: [...new Set(strings(row.villages).map((v) => String(canonicalVillage(v))))] };
}

// Whether a record's village (any of the given names, e.g. village and native place) is inside the scope.
export const villageAllowed = (scope: AdminScope, ...names: (string | null | undefined)[]): boolean =>
  scope.allVillages || names.some((name) => key(name) !== "" && scope.villages.some((village) => key(village) === key(name)));

// A Prisma filter for records whose village fields match the scope, case- and spacing-tolerant for the common
// spellings (the stored value, lower case, Title Case, UPPER CASE; trailing spaces already compare equal in these PAD SPACE collations). undefined: no filter (all villages).
export const villageWhere = (scope: AdminScope, fields: string[]): Record<string, unknown> | undefined => {
  if (scope.allVillages) return undefined;
  const title = (value: string) => value.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
  const names = [...new Set(scope.villages.flatMap((village) => [village.trim(), key(village), title(key(village)), key(village).toUpperCase()]))];
  if (!names.length) return { id: "__none__" };
  return { OR: fields.map((field) => ({ [field]: { in: names } })) };
};
