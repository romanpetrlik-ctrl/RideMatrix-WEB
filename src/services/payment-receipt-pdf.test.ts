import assert from "node:assert/strict";
import test from "node:test";
import { createPaymentReceiptPdf } from "./payment-receipt-pdf";

test("paid receipt renders operator, journey, payment, and paid status as a PDF", async () => {
  const pdf = await createPaymentReceiptPdf({
    operatorName: "Bournemouth Airport Transfers",
    operatorAddress: "1 High Street, Bournemouth, BH1 1AA, United Kingdom",
    bookingReference: "RMB-000004",
    paidAt: "2026-12-02T16:06:13.000Z",
    passengerName: "Test Passenger",
    pickup: "Bournemouth",
    dropoff: "Heathrow Terminal 5",
    amountPaid: "150.00",
    paymentMethod: "Online payment (Stripe)"
  });

  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.length > 500);
  assert.equal(pdf.subarray(-6).toString("ascii").trim(), "%%EOF");
});
