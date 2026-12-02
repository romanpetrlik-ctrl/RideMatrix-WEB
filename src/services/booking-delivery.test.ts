import assert from "node:assert/strict";
import test from "node:test";
import { renderBookingEmailHtml } from "./booking-delivery";

test("booking email HTML uses inline modern system sans-serif fonts", () => {
  const html = renderBookingEmailHtml("Booking received", "");

  assert.match(html, /style="[^"]*font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Arial,sans-serif/);
  assert.match(html, /font-size:16px;line-height:1\.5/);
  assert.match(html, /<p>Booking received<\/p>/);
});

test("booking email HTML escapes message content and preserves a generated logo", () => {
  const logo = '<p><img src="https://app.example.test/logo" alt="Operator"></p>';
  const html = renderBookingEmailHtml("Hello <customer>\nBooking received", logo);

  assert.ok(html.includes(logo));
  assert.match(html, /Hello &lt;customer&gt;<br>Booking received/);
});
