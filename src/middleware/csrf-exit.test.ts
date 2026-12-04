import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createCsrfProtection } from "./csrf";

test("logout POST is not blocked by a missing CSRF token", async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(createCsrfProtection({ skipPaths: ["/exit", "/setup/exit"] }));
  app.post("/exit", (_req, res) => res.redirect("/access"));
  app.post("/bookings", (_req, res) => res.send("saved"));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const exit = await fetch(`http://127.0.0.1:${port}/exit`, { method: "POST", redirect: "manual" });
    assert.equal(exit.status, 302);
    assert.equal(exit.headers.get("location"), "/access");
    const other = await fetch(`http://127.0.0.1:${port}/bookings`, { method: "POST" });
    assert.equal(other.status, 403);
  } finally {
    server.close();
  }
});
