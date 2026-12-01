import assert from "node:assert/strict";
import { test } from "node:test";
import { maritalStatus } from "./members-data.js";

test("marital status from an application: Married, Unmarried or Single (any case, trimmed); anything else is left empty", () => {
  assert.deepEqual(["MARRIED", " unmarried ", "Single", "SINGLE", "single?", "divorced", "", null, 3].map(maritalStatus), [
    "MARRIED",
    "UNMARRIED",
    "SINGLE",
    "SINGLE",
    null,
    null,
    null,
    null,
    null,
  ]);
});
