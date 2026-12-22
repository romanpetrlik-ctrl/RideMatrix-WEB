import assert from "node:assert/strict";
import test from "node:test";
import {
  renderSmsTemplate,
  SMS_MAX_LENGTH,
  SMS_STATUS_CORRECTION_TEMPLATE,
  sendFiretextSms,
  smsRecipientNumber,
  validateSmsSender,
  validateSmsTemplate
} from "./firetext-sms";

test("SMS templates must use known placeholders and fit in one 160-character message", () => {
  assert.equal(validateSmsTemplate("  Driver arriving for {{reference}}.  "), "Driver arriving for {{reference}}.");
  assert.throws(() => validateSmsTemplate("Hello {{driverName}}"), /Unknown SMS placeholder/);
  assert.throws(() => validateSmsTemplate("x".repeat(161)), /at most 160 characters/);
  assert.throws(() => validateSmsTemplate("   "), /Enter a message template/);
  assert.equal(renderSmsTemplate("Ref {{reference}}", { reference: "RMB-1" }), "Ref RMB-1");
});

test("only UK mobile numbers are accepted for passenger SMS, in Firetext format", () => {
  assert.equal(smsRecipientNumber("07911 123456"), "447911123456");
  assert.equal(smsRecipientNumber("+447911123456"), "447911123456");
  assert.equal(smsRecipientNumber("01202 000000"), null, "landline numbers are not texted");
  assert.equal(smsRecipientNumber(""), null);
  assert.throws(() => validateSmsSender("RideMatrix!"), TypeError);
});

test("Firetext send posts the form and returns the X-Message identifier", async () => {
  let seen: { url: string; body: string } | null = null;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body) };
    return new Response("", { status: 200, headers: { "X-Message": "1652211" } });
  }) as unknown as typeof fetch;
  const id = await sendFiretextSms({ apiKey: "k", from: "RideMatrix", to: "447911123456", message: "Hi" }, fakeFetch);
  assert.equal(id, "1652211");
  assert.equal(seen!.url, "https://www.firetext.co.uk/api/sendsms");
  const params = new URLSearchParams(seen!.body);
  assert.equal(params.get("to"), "447911123456");
  assert.equal(params.get("message"), "Hi");
});

test("Firetext rejection surfaces only the HTTP status, never the API key", async () => {
  const fakeFetch = (async () => new Response("apiKey=secret-key invalid", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    sendFiretextSms({ apiKey: "secret-key", from: "RideMatrix", to: "447911123456", message: "Hi" }, fakeFetch),
    (error: Error) => /HTTP 401/.test(error.message) && !error.message.includes("secret-key")
  );
});

test("status correction SMS fills the operator and first name and stays within one SMS", () => {
  const message = renderSmsTemplate(SMS_STATUS_CORRECTION_TEMPLATE, { operatorName: "Example Airport Transfers", customerName: "Alain" });
  assert.equal(message, "Example Airport Transfers: Hi Alain, we apologise for the SMS sent to you in previous booking status - it was sent by mistake. Please ignore it.");
  assert.ok(message.length <= SMS_MAX_LENGTH);
});
