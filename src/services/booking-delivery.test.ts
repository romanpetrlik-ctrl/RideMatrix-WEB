import assert from "node:assert/strict";
import test from "node:test";
import { bookingEmailAttachments, renderBookingEmailHtml } from "./booking-delivery";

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

test("payment confirmation email includes a receipt PDF while other emails do not", async () => {
  const receipt = {
    filename: "Receipt-RMB-000004.pdf",
    content: Buffer.from("%PDF-test"),
    contentType: "application/pdf" as const
  };
  let generatedFor = "";
  const createReceipt = async (bookingId: string) => {
    generatedFor = bookingId;
    return receipt;
  };

  assert.deepEqual(await bookingEmailAttachments("payment_paid", "booking-1", createReceipt), [receipt]);
  assert.equal(generatedFor, "booking-1");
  assert.deepEqual(await bookingEmailAttachments("payment_link", "booking-1", createReceipt), []);
});
