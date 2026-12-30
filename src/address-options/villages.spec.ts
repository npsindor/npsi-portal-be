import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaService } from "../database/prisma.service.js";
import { as } from "../testing/fakes.js";
import { activeVillages, matchVillage } from "./villages.js";

const LIST = [
  { value: "Bagwa", labelHi: "बगवा" },
  { value: "Aghawan-Khedi", labelHi: "अघावन-खेड़ी" },
  { value: "New Gaon", labelHi: null },
];

test("matchVillage: the listed name for any spelling of the English or Hindi name; null for anything else", () => {
  assert.equal(matchVillage(LIST, "Bagwa"), "Bagwa");
  assert.equal(matchVillage(LIST, "  aghawan khedi "), "Aghawan-Khedi");
  assert.equal(matchVillage(LIST, "बगवा"), "Bagwa", "the Hindi name is saved in English");
  assert.equal(matchVillage(LIST, "new-gaon"), "New Gaon", "a village the super admin added");
  assert.equal(matchVillage(LIST, "Vijay Nagar"), null);
  assert.equal(matchVillage(LIST, ""), null);
  assert.equal(matchVillage([], "Bagwa"), null);
});

test("activeVillages: the active VILLAGE rows; the built-in 63 only when the list is empty", async () => {
  const calls: unknown[] = [];
  const db = (rows: unknown[]) =>
    as<PrismaService>({
      addressOption: {
        findMany: async (args: unknown) => {
          calls.push(args);
          return rows;
        },
      },
    });
  assert.deepEqual(await activeVillages(db([{ value: "Only One", labelHi: null }])), [{ value: "Only One", labelHi: null }]);
  assert.deepEqual((calls[0] as { where: unknown }).where, { kind: "VILLAGE", city: "", active: true });
  const fallback = await activeVillages(db([]));
  assert.equal(fallback.length, 63);
  assert.ok(fallback.some((village) => village.value === "Bagwa"));
});
