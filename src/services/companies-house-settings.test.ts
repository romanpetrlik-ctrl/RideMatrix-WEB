import assert from "node:assert/strict";
import test from "node:test";
import { saveCompaniesHouseApiKey } from "./companies-house-settings";

test("a Companies House key must be one line without spaces before anything is stored", async () => {
  const actor = { actorId: "superuser-1", actorEmail: "owner@example.test" };
  await assert.rejects(saveCompaniesHouseApiKey({ apiKey: "abc def", ...actor }), TypeError);
  await assert.rejects(saveCompaniesHouseApiKey({ apiKey: "x".repeat(201), ...actor }), TypeError);
});
