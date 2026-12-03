import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { plainToInstance } from "class-transformer";
import { EventContributionDto } from "../../event-finance/event-finance.dto.js";
import { CreateFamilyDto } from "../../families/dto/families.dto.js";
import { RegistrationDto } from "../../registrations/dto/registrations.dto.js";
import { canonicalVillage, OFFICIAL_VILLAGES, villageCorrections } from "./villages.js";

test("canonicalVillage: other spellings of Ghegaon (any case or spacing, English or Hindi) become the correct one", () => {
  for (const typed of ["Ghegoan", "Ghegone", "Ghegava", "Gheghav", "GHEGAON", " ghegoan ", "Ghe gaon"]) assert.equal(canonicalVillage(typed), "Ghegaon", typed);
  for (const typed of ["घेगाव", "घेघाव", "घेगांव"]) assert.equal(canonicalVillage(typed), "घेगांव", typed);
});

test("canonicalVillage: other official villages too; unknown villages and non-text stay as they are", () => {
  assert.equal(canonicalVillage("Aghawan (KHEDI)"), "Aghawan-Khedi");
  assert.equal(canonicalVillage("nandgaon bagud"), "Nandgaon-Bagud");
  assert.equal(canonicalVillage("Pipari"), "Pipri");
  assert.equal(canonicalVillage("ghugahri"), "Ghughri");
  assert.equal(canonicalVillage("Likhhi"), "Likkhi");
  assert.equal(canonicalVillage("Dongargoan"), "Dongargaon");
  assert.equal(canonicalVillage("Pandhana"), "Pandhana", "a different place is not merged");
  assert.equal(canonicalVillage("Bagwa"), "Baghwa");
  assert.equal(canonicalVillage("gavson"), "Gavsan");
  assert.equal(canonicalVillage("GopalPura"), "Gopalpura");
  assert.equal(canonicalVillage("Kamtwada"), "Kamtwada");
  assert.equal(canonicalVillage("Kamodwada"), "Kamodwada");
  assert.equal(canonicalVillage("Borawan"), "Borawan");
  assert.equal(canonicalVillage(""), "");
  assert.equal(canonicalVillage(null), null);
  assert.equal(OFFICIAL_VILLAGES.length, 62);
  // No spelling points at two villages, and every official name stays itself.
  for (const [en, hi] of OFFICIAL_VILLAGES) assert.deepEqual([canonicalVillage(en), canonicalVillage(hi)], [en, hi]);
  assert.ok(villageCorrections().length > 124);
});

test("request bodies: registration, family and event entries save the correct village", () => {
  assert.equal(plainToInstance(RegistrationDto, { nativeVillage: " Ghegone " }).nativeVillage, "Ghegaon");
  assert.equal(plainToInstance(CreateFamilyDto, { village: "ghegoan" }).village, "Ghegaon");
  assert.equal(plainToInstance(CreateFamilyDto, { village: "Borawan" }).village, "Borawan");
  assert.equal(plainToInstance(EventContributionDto, { village: "Gheghav" }).village, "Ghegaon");
});
