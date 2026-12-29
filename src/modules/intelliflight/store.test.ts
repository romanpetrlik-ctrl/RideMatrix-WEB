import test from "node:test";
import assert from "node:assert/strict";
import { refreshFlightStatuses, type QueryFn } from "./store";
import type { AeroDataBoxClient } from "./aerodatabox-client";

const now = new Date("2026-12-26T08:00:00Z");

function fakeDb(minutes: number) {
  const writes: Array<{ text: string; params: unknown[] }> = [];
  const run: QueryFn = async (text, params = []) => {
    if (text.includes("FROM customer_bookings")) {
      return { rows: [{ flight_number: "LS3624", service_date: "2026-12-26", service_time: "10:00", label: "Bournemouth Airport (BOH)", minutes_to_pickup: minutes }] };
    }
    if (text.startsWith("SELECT")) return { rows: [] };
    writes.push({ text, params });
    return { rows: [] };
  };
  return { run, writes };
}

test("refresh polls due flights, stores the state and logs usage per operator", async () => {
  const db = fakeDb(60);
  const client: AeroDataBoxClient = {
    async flightStatus() {
      return [{
        number: "LS 3624", status: "Expected",
        arrival: {
          airport: { iata: "BOH" },
          scheduledTime: { utc: "2026-12-26 09:00Z" },
          revisedTime: { utc: "2026-12-26 09:20Z" }
        }
      }];
    }
  };
  const result = await refreshFlightStatuses({ operatorId: "op1", client, now, run: db.run });
  assert.deepEqual(result, { polled: 1, failed: 0 });
  const usage = db.writes.find((w) => w.text.includes("intelliflight_api_usage"))!;
  assert.equal(usage.params[0], "op1");
  assert.equal(usage.params[4], "ok");
  const status = db.writes.find((w) => w.text.includes("INTO intelliflight_flight_status"))!;
  assert.equal(status.params[4], "delayed");
  assert.equal(status.params[6], 20);
});

test("API errors are logged and never thrown", async () => {
  const db = fakeDb(60);
  const client: AeroDataBoxClient = { async flightStatus() { throw new Error("HTTP 429"); } };
  const result = await refreshFlightStatuses({ operatorId: "op1", client, now, run: db.run });
  assert.deepEqual(result, { polled: 1, failed: 1 });
  assert.equal(db.writes.find((w) => w.text.includes("intelliflight_api_usage"))!.params[4], "error");
});

test("bookings more than 24 hours away are not polled", async () => {
  const db = fakeDb(30 * 60);
  let calls = 0;
  const client: AeroDataBoxClient = { async flightStatus() { calls += 1; return []; } };
  const result = await refreshFlightStatuses({ operatorId: "op1", client, now, run: db.run });
  assert.equal(result.polled, 0);
  assert.equal(calls, 0);
});
