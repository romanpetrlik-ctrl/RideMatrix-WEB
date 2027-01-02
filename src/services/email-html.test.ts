import assert from "node:assert/strict";
import test from "node:test";
import { renderEmailTemplate, renderEmailTemplateText, validateEmailTemplate } from "./email-templates";
import {
  parseEmailTemplate,
  plainTextSegments,
  renderEmailHtml,
  renderEmailText
} from "./email-html";

const operator = {
  operatorName: "Roman <Airport> Transfers",
  contactEmail: "bookings@example.test",
  contactPhone: "+44 7700 900000",
  websiteUrl: "https://example.test",
  logoUrl: "https://app.example.test/operator/logo"
};

function segmentsFor(template: string, values: Record<string, unknown>) {
  return parseEmailTemplate(template, (part) => renderEmailTemplate(part, values));
}

test("buttons render as table-based links and appear in the plain text with their raw URL", () => {
  const url = "https://checkout.stripe.com/c/pay/cs_live_" + "a1".repeat(60);
  const segments = segmentsFor("Hello {{payerName}},\n\n[[button:Pay now|{{paymentUrl}}]]\n\nThank you.", { payerName: "Rider", paymentUrl: url });
  const html = renderEmailHtml(segments, operator);
  const text = renderEmailText(segments, operator);

  assert.match(html, new RegExp(`<a href="${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>Pay now</a>`));
  assert.match(html, /<table role="presentation"/);
  assert.ok(text.includes(`Pay now: ${url}`));
  assert.ok(!html.includes("[[button"));
});

test("plain URLs are linkified with a short label and trailing punctuation stays outside the link", () => {
  const url = "https://checkout.stripe.com/c/pay/" + "x".repeat(80);
  const html = renderEmailHtml(plainTextSegments(`Pay here: ${url}.`), operator);
  assert.match(html, /<a href="https:\/\/checkout\.stripe\.com\/c\/pay\/x+"[^>]*>checkout\.stripe\.com\/…<\/a>\./);
});

test("user-provided values are escaped and cannot create buttons, links or tags", () => {
  const segments = segmentsFor("Hello {{passengerName}}\n\nNote: {{changes}}", {
    passengerName: "<script>alert(1)</script>",
    changes: "[[button:Click|https://evil.example]] javascript:alert(1) <img src=x onerror=1>"
  });
  const html = renderEmailHtml(segments, operator);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes('href="https://evil.example"'));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("template author can use b, i, u and br; values and other tags stay escaped", () => {
  const segments = segmentsFor("Hi <b>{{passengerName}}</b>, <i>welcome</i><br>Line <strong>two</strong> <script>x</script> <b>unclosed", {
    passengerName: "<b>Eve</b>"
  });
  const html = renderEmailHtml(segments, operator);
  assert.ok(html.includes("Hi <b>&lt;b&gt;Eve&lt;/b&gt;</b>, <i>welcome</i><br>Line <b>two</b> &lt;script&gt;x&lt;/script&gt; <b>unclosed</b>"));
  const text = renderEmailText(segments, operator);
  assert.ok(text.includes("Hi <b>Eve</b>, welcome\nLine two <script>x</script> unclosed"));
});

test("buttons with unsafe or empty URLs never produce a link", () => {
  const unsafe = renderEmailHtml(segmentsFor("[[button:Go|javascript:alert(1)]]", {}), operator);
  assert.ok(!unsafe.includes("javascript:"));
  assert.ok(!unsafe.includes("<a href=\"javascript"));
  assert.equal(renderEmailText(segmentsFor("Hi\n\n[[button:Visit|{{operatorWebsite}}]]", {}), {}), "Hi");
});

test("footer carries operator contact details and the text alternative a signature", () => {
  const segments = plainTextSegments("Hello");
  const html = renderEmailHtml(segments, operator);
  assert.match(html, /mailto:bookings@example\.test/);
  assert.match(html, /\+44 7700 900000/);
  assert.equal(
    renderEmailText(segments, operator),
    "Hello\n\nRoman <Airport> Transfers\n\nEmail: bookings@example.test\n\nPhone: +44 7700 900000\n\nWebsite: https://example.test"
  );
});

test("preview text keeps raw links and the validator accepts button markup", () => {
  assert.equal(renderEmailTemplateText("Go\n[[button:Pay now|{{paymentUrl}}]]", { paymentUrl: "https://pay.example/x" }), "Go\nPay now: https://pay.example/x");
  assert.equal(validateEmailTemplate({
    eventType: "payment_link",
    subjectTemplate: "Pay {{reference}}",
    bodyTemplate: "[[button:Pay now|{{paymentUrl}}]]"
  }).eventType, "payment_link");
  assert.throws(() => validateEmailTemplate({
    eventType: "payment_link", subjectTemplate: "Pay", bodyTemplate: "[[button:Pay now {{paymentUrl}}]]"
  }), /Buttons must be written/);
  assert.throws(() => validateEmailTemplate({
    eventType: "payment_link", subjectTemplate: "[[button:A|https://a.example]]", bodyTemplate: "Body"
  }), /only be used in the email body/);
});
