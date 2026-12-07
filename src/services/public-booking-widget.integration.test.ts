import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import {
  beginPublicBookingFlow,
  createPublicBookingWidgetDraft,
  getPublicBookingFlow,
  storePublicBookingSubmission
} from "./public-booking-widget";

let context: TestDatabaseContext | undefined;

before(async () => {
  context = await createTestDatabaseContext("test_public_booking_widget");
  await context.createAuthTables();
  await initializeDatabase();
});

after(async () => safeCleanupTestDatabase(context));

const journey = {
  serviceDate: "2027-03-10",
  serviceTime: "12:05",
  stops: {
    pickup: { kind: "airport", managedId: "airport-x", placeId: "", label: "", houseNameNumber: "" },
    dropoff: { kind: "address", managedId: "", placeId: "place-y", label: "Main Road", houseNameNumber: "" }
  },
  estimate: { minimum: "20.00", maximum: "30.00" }
};

test("a widget token starts a flow once, from any address", async () => {
  const widgetToken = await createPublicBookingWidgetDraft(journey, "203.0.113.20");
  assert.ok(await beginPublicBookingFlow(widgetToken));
  assert.equal(await beginPublicBookingFlow(widgetToken), null);
});

test("a submitted form is held on the flow until the email is confirmed and survives reloads", async () => {
  const widgetToken = await createPublicBookingWidgetDraft(journey, "203.0.113.20");
  const sessionToken = await beginPublicBookingFlow(widgetToken);
  assert.ok(sessionToken);
  const submission = { newCustomerEmail: "guest@example.test", passengerName: "Guest", paymentMethod: "payment-link" };

  assert.equal(await storePublicBookingSubmission(sessionToken, submission), true);
  const flow = await getPublicBookingFlow(sessionToken);
  assert.deepEqual(flow?.pendingSubmission, submission);
  assert.equal(flow?.email, null);
});

test("a submission cannot be stored on an expired flow", async () => {
  const widgetToken = await createPublicBookingWidgetDraft(journey, "203.0.113.21");
  const sessionToken = await beginPublicBookingFlow(widgetToken);
  assert.ok(sessionToken);
  await query("UPDATE public_booking_widget_drafts SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE flow_token_hash IS NOT NULL AND created_ip = $1", ["203.0.113.21"]);

  assert.equal(await storePublicBookingSubmission(sessionToken, { passengerName: "Late" }), false);
});
