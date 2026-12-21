import assert from "node:assert/strict";
import test from "node:test";
import { serverMonitorUrlFromEnv } from "./system-status-bar";

test("server health link is shown only for a valid http(s) Beszel dashboard URL", () => {
  assert.equal(serverMonitorUrlFromEnv("http://203.0.113.10:8090"), "http://203.0.113.10:8090/");
  assert.equal(serverMonitorUrlFromEnv("https://monitor.example.test/dashboard"), "https://monitor.example.test/dashboard");
  assert.equal(serverMonitorUrlFromEnv("javascript:alert(1)"), null);
  assert.equal(serverMonitorUrlFromEnv("not a url"), null);
  assert.equal(serverMonitorUrlFromEnv("   "), null);
  assert.equal(serverMonitorUrlFromEnv(undefined), null);
});
