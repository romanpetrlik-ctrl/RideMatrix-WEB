import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { calendarApiRequest } from "./booking-calendars";

const payload = {
  subject: "RideMatrix booking RM-1",
  body: { contentType: "text", content: "Pickup: A\nDestination: B" },
  start: { dateTime: "2026-12-14T10:00:00.000Z", timeZone: "UTC" },
  end: { dateTime: "2026-12-14T11:00:00.000Z", timeZone: "UTC" },
  showAs: "busy"
};

test("Google event update recreates the event when it was deleted in Google Calendar", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PATCH") return new Response('{"error":"gone"}', { status: 404 });
    return Response.json({ id: "new-event-id" });
  });
  try {
    const id = await calendarApiRequest("google", "token", "old-event", "PATCH", payload, "driver");
    assert.equal(id, "new-event-id");
    const calls = fetchMock.mock.calls.map((call) => ({ url: String(call.arguments[0]), method: call.arguments[1]?.method }));
    assert.deepEqual(calls, [
      { url: "https://www.googleapis.com/calendar/v3/calendars/primary/events/old-event", method: "PATCH" },
      { url: "https://www.googleapis.com/calendar/v3/calendars/primary/events", method: "POST" }
    ]);
  } finally {
    fetchMock.mock.restore();
  }
});

test("Google treats an already deleted event (410 Gone) as removed", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response("", { status: 410 }));
  try {
    assert.equal(await calendarApiRequest("google", "token", "old-event", "DELETE", undefined, "driver"), null);
  } finally {
    fetchMock.mock.restore();
  }
});
