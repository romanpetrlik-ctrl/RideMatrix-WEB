import test from "node:test";
import assert from "node:assert/strict";
import { createAeroDataBoxClient, type AeroDataBoxClient } from "./aerodatabox-client";
import { createIntelliFlightModule } from "./index";
import { resetModulesForTests, registerModule, resolveFlightBadges } from "../registry";

const request = {
  bookingId: "b1",
  flightNumber: "LS3624",
  pickupAirportLabel: "Bournemouth Airport (BOH)",
  serviceDate: "2026-12-26",
  serviceTime: "10:00"
};

function countingClient(): AeroDataBoxClient & { calls: number } {
  return {
    calls: 0,
    async flightStatus() {
      this.calls += 1;
      return [];
    }
  };
}

test("free mode makes no AeroDataBox calls and links to PlaneFinder", async () => {
  const client = countingClient();
  const mod = createIntelliFlightModule({
    operatorId: async () => "op1",
    isEnabled: async () => false,
    client: () => client
  });
  const views = await mod.flightBadges!([request]);
  assert.equal(client.calls, 0);
  assert.equal(views.get("b1")?.mode, "free");
  assert.equal(views.get("b1")?.href, "https://planefinder.net/flight/LS3624");
  assert.match(await mod.runJob!(new Date()) as string, /off/);
  assert.equal(client.calls, 0);
});

test("job reports missing credentials when licensed", async () => {
  const mod = createIntelliFlightModule({
    operatorId: async () => "op1",
    isEnabled: async () => true,
    client: () => null
  });
  assert.match(await mod.runJob!(new Date()) as string, /credentials missing/);
});

test("AeroDataBox client sends the expected request and degrades on errors", async () => {
  let seen: { url: string; headers: Record<string, string> } | null = null;
  const ok = createAeroDataBoxClient({
    key: "k", host: "h.example",
    fetchImpl: (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string> };
      return new Response(JSON.stringify([{ number: "LS 3624" }]), { status: 200 });
    }) as unknown as typeof fetch
  });
  assert.equal((await ok.flightStatus("ls 3624", "2026-12-26")).length, 1);
  assert.equal(seen!.url, "https://h.example/flights/number/LS3624/2026-12-26");
  assert.equal(seen!.headers["x-rapidapi-key"], "k");
  assert.equal(seen!.headers["x-rapidapi-host"], "h.example");

  const respond = (status: number, body = "[]") => createAeroDataBoxClient({
    key: "k", host: "h", fetchImpl: (async () => new Response(body, { status })) as unknown as typeof fetch
  });
  assert.deepEqual(await respond(404).flightStatus("LS3624", "2026-12-26"), []);
  await assert.rejects(respond(500).flightStatus("LS3624", "2026-12-26"));
  await assert.rejects(respond(200, "{}").flightStatus("LS3624", "2026-12-26"));
  await assert.rejects(respond(200).flightStatus("bad number!", "2026-12-26"));
});

test("registry never throws when an extension fails", async () => {
  resetModulesForTests();
  registerModule({ key: "broken", flightBadges: async () => { throw new Error("boom"); } });
  const views = await resolveFlightBadges([request]);
  assert.equal(views.size, 0);
  resetModulesForTests();
});
