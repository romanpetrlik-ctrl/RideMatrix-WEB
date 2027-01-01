import assert from "node:assert/strict";
import test from "node:test";
import { bookingEmailAttachments } from "./booking-delivery";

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
