import assert from "node:assert/strict";
import test from "node:test";
import { parseWidgetAllowedOrigins } from "./widget-cors";

test("only https origins without paths are accepted from the allowed-origins setting", () => {
  assert.deepEqual(
    parseWidgetAllowedOrigins("https://partner.example, http://insecure.example, https://other.example/path, not a url, https://ok.example/"),
    ["https://partner.example", "https://ok.example"]
  );
  assert.deepEqual(parseWidgetAllowedOrigins(""), []);
  assert.deepEqual(parseWidgetAllowedOrigins(undefined), []);
});
