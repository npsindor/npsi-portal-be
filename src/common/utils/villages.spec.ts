import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { plainToInstance } from "class-transformer";
import { EventContributionDto } from "../../event-finance/event-finance.dto.js";
import { CreateFamilyDto } from "../../families/dto/families.dto.js";
import { RegistrationDto } from "../../registrations/dto/registrations.dto.js";
import { canonicalVillage, OFFICIAL_VILLAGES, villageCorrections } from "./villages.js";

test("canonicalVillage: other spellings of Ghegawa (any case or spacing, English or Hindi) become the correct one", () => {
  for (const typed of ["Ghegaon", "Ghegoan", "Ghegone", "Ghegava", "Gheghav", "GHEGAWA", " ghegoan ", "Ghe gaon", "Ghegaav"])
    assert.equal(canonicalVillage(typed), "Ghegawa", typed);
  for (const typed of ["घेगाव", "घेघाव", "घेगांव", "घेगावा"]) assert.equal(canonicalVillage(typed), "घेगावा", typed);
});

test("canonicalVillage: other official villages too; unknown villages and non-text stay as they are", () => {
  assert.equal(canonicalVillage("Aghawan (KHEDI)"), "Aghawan-Khedi");
  assert.equal(canonicalVillage("nandgaon bagud"), "Nandgaon-Bagud");
  assert.equal(canonicalVillage("Pipari"), "Pipri");
  assert.equal(canonicalVillage("ghugahri"), "Ghughari");
  assert.equal(canonicalVillage("Ghughri"), "Ghughari");
  assert.equal(canonicalVillage("Likhhi"), "Likkhi");
  assert.equal(canonicalVillage("Dongargaon"), "Dongargoan");
  assert.equal(canonicalVillage("Dongargav"), "Dongargoan");
  assert.equal(canonicalVillage("Mengav"), "Mengoan");
  assert.equal(canonicalVillage("Gaonsan"), "Gavsan");
  assert.equal(canonicalVillage("गांवसन"), "गवसन");
  assert.equal(canonicalVillage("Pandhana"), "Pandhana", "a different place is not merged");
  assert.equal(canonicalVillage("Baghwa"), "Bagwa");
  assert.equal(canonicalVillage("Bangwa"), "Bangwa", "Bangwa is a different village");
  assert.equal(canonicalVillage("gavson"), "Gavsan");
  assert.equal(canonicalVillage("GopalPura"), "Gopalpura");
  assert.equal(canonicalVillage("Kamtwada"), "Kamtwada");
  assert.equal(canonicalVillage("Kamodwada"), "Kamodwada");
  assert.equal(canonicalVillage("Borawan"), "Borawan");
  assert.equal(canonicalVillage(""), "");
  assert.equal(canonicalVillage(null), null);
  assert.equal(OFFICIAL_VILLAGES.length, 63);
  const names = OFFICIAL_VILLAGES.map(([en]) => en);
  assert.deepEqual(
    names,
    [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
    "alphabetical",
  );
  // No spelling points at two villages, and every official name stays itself.
  for (const [en, hi] of OFFICIAL_VILLAGES) assert.deepEqual([canonicalVillage(en), canonicalVillage(hi)], [en, hi]);
  assert.ok(villageCorrections().length > 124);
});

test("request bodies: registration, family and event entries save the correct village", () => {
  assert.equal(plainToInstance(RegistrationDto, { nativeVillage: " Ghegone " }).nativeVillage, "Ghegawa");
  assert.equal(plainToInstance(CreateFamilyDto, { village: "ghegoan" }).village, "Ghegawa");
  assert.equal(plainToInstance(CreateFamilyDto, { village: "Borawan" }).village, "Borawan");
  assert.equal(plainToInstance(EventContributionDto, { village: "Gheghav" }).village, "Ghegawa");
});
