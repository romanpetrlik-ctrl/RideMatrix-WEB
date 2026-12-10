import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import express from "express";
import type { SessionAccount } from "../services/api";
import type { SavedNewBooking } from "../services/new-bookings";
import type { CustomerPortalAccount, CustomerPortalBookingDetails, CustomerPortalProfileInput } from "../services/customer-portal";
import { createCustomerPortalRouter } from "./customer-portal";

let server: http.Server;
let baseUrl: string;
let session: SessionAccount;
let portalAccount: CustomerPortalAccount | null;
let updatedProfile: CustomerPortalProfileInput | undefined;
const savedBooking: SavedNewBooking = {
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
  paymentStatus: "paid",
  managerName: "Test Customer",
  managerPhone: null,
  managerEmail: "test.c.private@ridematrix.uk",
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
let savedBookingIsArchived = false;
let savedBookingIsAccessible = true;
let generatedReceiptFor: string | null = null;
const savedBookingDetails: CustomerPortalBookingDetails = {
  customerName: "Test Customer",
  isArchived: false,
  booking: savedBooking
};

before(async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.set("view engine", "ejs");
  app.set("views", `${process.cwd()}/src/views`);
  app.use(createCustomerPortalRouter({
    appTitle: "RideMatrix Test",
    loadSession: async () => session,
    loadPortalAccount: async () => portalAccount,
    loadBranding: async () => ({
      operatorName: "RideMatrix",
      contactEmail: "dispatch@example.test",
      contactPhone: "",
      websiteUrl: "",
      logoMimeType: null,
      logoUpdatedAt: null
    }),
    loadBooking: async (userId) => userId === "customer-user" && savedBookingIsAccessible
      ? { ...savedBookingDetails, isArchived: savedBookingIsArchived }
      : null,
    updateProfile: async (_userId, input) => { updatedProfile = input; },
    createConfirmationPdf: async () => Buffer.from("%PDF-test"),
    createReceipt: async (bookingId) => {
      generatedReceiptFor = bookingId;
      return { filename: "Receipt-RM-123.pdf", content: Buffer.from("%PDF-receipt"), contentType: "application/pdf" };
    }
  }));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("customer booking form path is passed on instead of rendered as a missing booking", async () => {
  session = { authenticated: true, user: { id: "customer-user", email: "test.c.private@ridematrix.uk", roles: ["customer"] } };
  const response = await fetch(`${baseUrl}/account/bookings/new`, { redirect: "manual" });
  assert.doesNotMatch(await response.text(), /Unable to continue/);
});

test("customer role sees only the portal data returned for their authenticated user", async () => {
  session = {
    authenticated: true,
    user: { id: "customer-user", email: "test.c.private@ridematrix.uk", roles: ["customer"] }
  };
  portalAccount = {
    name: "Test Customer",
    givenName: "Test",
    surname: "Customer",
    email: "test.c.private@ridematrix.uk",
    phone: null,
    company: null,
    address: null,
    preferredContact: "Unknown",
    bookings: [
      {
        id: "00000000-0000-0000-0000-000000000001",
        isOperational: true,
        isArchived: false,
        reference: "RM-123",
        serviceDate: "2099-09-20",
        serviceTime: "22:45",
        pickup: "Heathrow Airport",
        dropoff: "BH25 0TD",
        status: "Accepted",
        paymentStatus: "scheduled"
      },
      {
        id: "00000000-0000-0000-0000-000000000003",
        isOperational: true,
        isArchived: true,
        reference: "RM-ARCHIVED",
        serviceDate: "2099-10-20",
        serviceTime: "12:00",
        pickup: "Archived pickup",
        dropoff: "Archived drop-off",
        status: "Driver assigned",
        paymentStatus: "paid",
        driverName: "Roman P"
      }
    ]
  };

  const response = await fetch(`${baseUrl}/account/bookings?view=upcoming`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store, no-cache, must-revalidate, private");
  assert.match(body, /test\.c\.private@ridematrix\.uk/);
  assert.match(body, /RM-123/);
  assert.match(body, /Heathrow Airport/);
  assert.match(body, /BH25 0TD/);
  assert.match(body, /20-09-2099 22:45/);
  assert.doesNotMatch(body, /RM-ARCHIVED|Archived pickup/);
  assert.match(body, /Request change/);
  assert.doesNotMatch(body, /href="\/account\/bookings\/00000000-0000-0000-0000-000000000001\/receipt\.pdf"/);
  assert.match(body, /class="button button--primary button--small"[^>]*>Details \/ confirmation/);
  assert.match(body, /class="button button--secondary button--small"[^>]*>Request change/);
  assert.match(body, /class="button button--secondary"[^>]*>Back to account/);

  const archivedResponse = await fetch(`${baseUrl}/account/bookings?view=archived`);
  const archivedBody = await archivedResponse.text();
  assert.equal(archivedResponse.status, 200);
  assert.match(archivedBody, /Archived bookings/);
  assert.match(archivedBody, /RM-ARCHIVED/);
  assert.match(archivedBody, /Archived\s*<\/span>/);
  assert.match(archivedBody, /Previously: Assigned: Roman P/);
  assert.match(archivedBody, /href="\/account\/bookings\/00000000-0000-0000-0000-000000000003\/receipt\.pdf">Download receipt \(PDF\)/);
  assert.doesNotMatch(archivedBody, /RM-123|Request change/);
  assert.match(archivedBody, /href="\/account\/bookings\?view=archived"[^>]+aria-current=&#34;page&#34;/);
});

test("customer users without an explicit CRM link see no booking data", async () => {
  session = {
    authenticated: true,
    user: { id: "unlinked-user", email: "test.customer@ridematrix.uk", roles: ["customer"] }
  };
  portalAccount = null;

  const response = await fetch(`${baseUrl}/account/bookings`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(body, /Customer access is not available/);
  assert.doesNotMatch(body, /RM-123/);
});

test("non-customer roles cannot open the customer portal", async () => {
  session = {
    authenticated: true,
    user: { id: "staff-user", email: "staff@example.com", roles: ["staff"] }
  };
  portalAccount = {
    name: "Must not leak",
    givenName: "Must",
    surname: "Not Leak",
    email: "staff@example.com",
    phone: null,
    company: null,
    address: null,
    preferredContact: "Unknown",
    bookings: [{
      id: "00000000-0000-0000-0000-000000000002",
      isOperational: true,
      isArchived: false,
      reference: "RM-SECRET",
      serviceDate: "2026-09-20",
      serviceTime: null,
      pickup: "Secret pickup",
      dropoff: "Secret dropoff",
      status: "Accepted",
      paymentStatus: "scheduled"
    }]
  };

  const response = await fetch(`${baseUrl}/account/bookings`);
  const body = await response.text();

  assert.equal(response.status, 403);
  assert.doesNotMatch(body, /RM-SECRET|Secret pickup|Secret dropoff/);
});

test("booking detail is customer-scoped and offers a PDF confirmation and dispatcher change request", async () => {
  session = {
    authenticated: true,
    user: { id: "customer-user", email: "test.c.private@ridematrix.uk", roles: ["customer"] }
  };

  const detail = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}`);
  const html = await detail.text();
  assert.equal(detail.status, 200);
  assert.match(html, /Download booking confirmation \(PDF\)/);
  assert.match(html, /Download payment receipt \(PDF\)/);
  assert.match(html, /mailto:dispatch%40example\.test\?subject=Change\+request\+for\+booking\+RM-123/);
  assert.match(html, /Heathrow Airport/);

  savedBookingIsArchived = true;
  const archivedDetail = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}`);
  const archivedHtml = await archivedDetail.text();
  assert.equal(archivedDetail.status, 200);
  assert.match(archivedHtml, /status-pill status-pill--booking">Archived/);
  assert.match(archivedHtml, /Back to archived bookings/);
  assert.match(archivedHtml, /Download payment receipt \(PDF\)/);
  assert.doesNotMatch(archivedHtml, /Amend or change booking|Request a change/);

  generatedReceiptFor = null;
  const receiptResponse = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}/receipt.pdf`);
  assert.equal(receiptResponse.status, 200);
  assert.equal(receiptResponse.headers.get("content-type"), "application/pdf");
  assert.match(receiptResponse.headers.get("content-disposition") || "", /attachment; filename="Receipt-RM-123\.pdf"/);
  assert.equal(await receiptResponse.text(), "%PDF-receipt");
  assert.equal(generatedReceiptFor, savedBooking.id);
  savedBookingIsArchived = false;

  savedBooking.paymentStatus = "scheduled";
  generatedReceiptFor = null;
  const unpaidReceipt = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}/receipt.pdf`);
  assert.equal(unpaidReceipt.status, 404);
  assert.equal(generatedReceiptFor, null, "unpaid bookings do not generate receipts");
  savedBooking.paymentStatus = "paid";

  savedBookingIsAccessible = false;
  const inaccessibleReceipt = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}/receipt.pdf`);
  assert.equal(inaccessibleReceipt.status, 404);
  assert.equal(generatedReceiptFor, null, "bookings unavailable to this account do not generate receipts");
  savedBookingIsAccessible = true;

  const confirmation = await fetch(`${baseUrl}/account/bookings/${savedBooking.id}/confirmation.pdf`);
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.headers.get("content-type"), "application/pdf");
  assert.match(confirmation.headers.get("content-disposition") || "", /booking-RM-123\.pdf/);
  assert.equal(await confirmation.text(), "%PDF-test");
});

test("customer profile edit displays verified email as read-only and submits only editable contact fields", async () => {
  session = {
    authenticated: true,
    user: { id: "customer-user", email: "test.c.private@ridematrix.uk", roles: ["customer"] }
  };
  portalAccount = {
    name: "Test Customer",
    givenName: "Test",
    surname: "Customer",
    email: "test.c.private@ridematrix.uk",
    phone: null,
    company: null,
    address: null,
    preferredContact: "Unknown",
    bookings: []
  };

  const edit = await fetch(`${baseUrl}/account/profile/edit`);
  const html = await edit.text();
  assert.equal(edit.status, 200);
  assert.match(html, /id="email" type="email" value="test\.c\.private@ridematrix\.uk" readonly/);

  const response = await fetch(`${baseUrl}/account/profile/edit`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      givenName: "Casey",
      surname: "Customer",
      phone: "+44 7700 900123",
      company: "Example Ltd",
      address: "10 High Street",
      preferredContact: "Phone"
    }),
    redirect: "manual"
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/account?notice=profile-updated");
  assert.deepEqual(updatedProfile, {
    givenName: "Casey",
    surname: "Customer",
    phone: "+44 7700 900123",
    company: "Example Ltd",
    address: "10 High Street",
    preferredContact: "Phone"
  });
});
