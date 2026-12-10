import assert from "node:assert/strict";
import test from "node:test";
import { createBookingConfirmationPdf } from "./booking-confirmation-pdf";
import type { SavedNewBooking } from "./new-bookings";

const booking: SavedNewBooking = {
  serviceTimeChangeable: false,
  liveStatus: null,
  serviceTimeChanges: [],
  id: "00000000-0000-0000-0000-000000000001",
  customerId: "customer-1",
  reference: "RM-123",
  createdAt: "2099-01-01T00:00:00.000Z",
  createdByEmail: null,
  serviceDate: "2099-09-20",
  serviceTime: "22:45",
  serviceTimezone: "Europe/London",
  status: "Accepted",
  managerName: "Test Customer",
  managerPhone: null,
  managerEmail: "customer@example.test",
  vehicleClassKey: "standard",
  vehicleClassLabel: "Standard",
  paymentMethod: null,
  passengerIsManager: true,
  passengerName: "Test Customer",
  passengerPhone: null,
  counts: {
    adults: 1, children: 0, sportsEquipment: 0, xlBaggage: 0, lBaggage: 0, cabinHandBags: 0, backpacks: 0
  },
  childSeatRequired: false,
  boosterRequired: false,
  stops: [
    { position: 0, stopType: "pickup", kind: "address", managedId: null, placeId: null, label: "Heathrow Airport", latitude: null, longitude: null, postcode: null, coordinatesVerified: false },
    { position: 1, stopType: "dropoff", kind: "address", managedId: null, placeId: null, label: "BH25 0TD", latitude: null, longitude: null, postcode: null, coordinatesVerified: false }
  ],
  price: { status: "complete", total: "25.00", fareSettingsVersion: 1, route: { status: "unresolved" }, createdAt: "2099-01-01T00:00:00.000Z", createdByEmail: "dispatcher@example.com", lines: [] }
};

test("booking confirmation renders as a downloadable PDF with customer-facing details", async () => {
  const pdf = await createBookingConfirmationPdf(booking, "Test Customer", {
    operatorName: "RideMatrix",
    contactEmail: "dispatch@example.test",
    contactPhone: "+44 1234 567890",
    websiteUrl: "",
    logoMimeType: null,
    logoUpdatedAt: null
  });
  assert.equal(pdf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.ok(pdf.length > 500);
  assert.equal(pdf.subarray(-6).toString("ascii").trim(), "%%EOF");
});
