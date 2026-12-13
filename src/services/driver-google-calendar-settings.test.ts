import assert from "node:assert/strict";
import test from "node:test";
import { saveDriverGoogleCalendarCredentials } from "./driver-google-calendar-settings";

test("Google driver calendar client ID with spaces is rejected before any database write", async () => {
  await assert.rejects(
    () => saveDriverGoogleCalendarCredentials({
      clientId: "bad id",
      clientSecret: "secret",
      actorId: "actor-1",
      actorEmail: "admin@example.test"
    }),
    (error: Error) => error instanceof TypeError && /client ID/.test(error.message)
  );
});
