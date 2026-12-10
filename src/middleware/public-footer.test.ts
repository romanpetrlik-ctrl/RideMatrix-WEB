import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { createPublicFooterMiddleware } from "./public-footer";
import type { OperatorBrandingSettings } from "../services/operator-branding";

const branding: OperatorBrandingSettings = {
  operatorName: "Test Cars",
  contactEmail: "hello@example.test",
  contactPhone: "01202 000000",
  websiteUrl: "https://example.test",
  logoMimeType: null,
  logoUpdatedAt: null
};

function run(path: string, loadBranding: () => Promise<OperatorBrandingSettings | null>) {
  const res = { locals: {} as Record<string, unknown> };
  let calls = 0;
  return new Promise<{ locals: Record<string, unknown>; calls: number; error?: unknown }>((resolve) => {
    const middleware = createPublicFooterMiddleware(async () => { calls += 1; return loadBranding(); }, () => new Date("2026-12-10T12:00:00Z"));
    middleware({ path } as Request, res as unknown as Response, (error?: unknown) => resolve({ locals: res.locals, calls, error }));
  });
}

test("public pages get the operator contact details and current year for the footer", async () => {
  const result = await run("/public-hub", async () => branding);
  assert.deepEqual(result.locals.publicFooter, {
    operatorName: "Test Cars",
    contactEmail: "hello@example.test",
    contactPhone: "01202 000000",
    websiteUrl: "https://example.test",
    year: 2026
  });
});

test("the footer falls back to no details when branding is missing or cannot be loaded", async () => {
  assert.equal((await run("/public-hub", async () => null)).locals.publicFooter, null);
  assert.equal((await run("/public-hub", async () => { throw new Error("database unavailable"); })).locals.publicFooter, null);
});

test("static assets skip the branding lookup", async () => {
  const result = await run("/css/app.css", async () => branding);
  assert.equal(result.calls, 0);
  assert.equal(result.locals.publicFooter, undefined);
});
