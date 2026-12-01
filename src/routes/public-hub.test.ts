import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createPublicHubRouter } from "./public-hub";

const appCss = readFileSync(path.join(process.cwd(), "public/css/app.css"), "utf8");

async function withHub(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(process.cwd(), "src/views"));
  app.use(createPublicHubRouter({
    appTitle: "RideMatrix",
    loadBranding: async () => ({
      operatorName: "Example Cars",
      contactEmail: "support@example.test",
      contactPhone: "+44 7700 900000",
      websiteUrl: "",
      logoMimeType: null,
      logoUpdatedAt: null
    })
  }));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("public app hub links to login, full booking, helpdesk and the future website", async () => {
  await withHub(async (baseUrl) => {
    const response = await fetch(baseUrl);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /href="\/login"/);
    assert.match(html, /href="\/booking"/);
    assert.match(html, /href="\/helpdesk"/);
    assert.match(html, /href="\/main-website"/);
    assert.match(html, /<h2 class="workspace-tile__title"><a href="\/login">Login<\/a><\/h2>/);
    assert.match(html, /<p class="workspace-tile__description">Sign in and open your workspace\.<\/p>/);
    assert.match(html, /<a class="workspace-tile__action" href="\/login">Go to login<\/a>/);
  });
});

test("public hub is centered in the viewport with a centered responsive tile grid", () => {
  assert.match(appCss, /\.public-hub\s*\{[^}]*min-height:\s*100vh;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/s);
  assert.match(appCss, /\.public-hub \.workspace-tile-grid\s*\{[^}]*max-width:\s*62rem;[^}]*margin-inline:\s*auto;/s);
});

test("helpdesk shows configured contact routes", async () => {
  await withHub(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/helpdesk`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /mailto:support@example\.test/);
    assert.match(html, /tel:%2B44%207700%20900000/);
  });
});

test("the unfinished main website has a clear placeholder instead of a dead link", async () => {
  await withHub(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/main-website`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /coming soon/i);
  });
});
