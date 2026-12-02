import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import {
  CustomerPortalAccessError,
  enableCustomerPortalAccess,
  getCustomerPortalAccountForUser,
  getCustomerPortalAccessStatus,
  revokeCustomerPortalAccess,
  updateCustomerPortalProfileForUser
} from "./customer-portal";

let context: TestDatabaseContext | undefined;
const adminId = "a0000000-0000-0000-0000-000000000001";

before(async () => {
  context = await createTestDatabaseContext("test_customer_portal");
  await context.createAuthTables();
  await initializeDatabase();
  await query("INSERT INTO roles (key, name) VALUES ('customer', 'Customer') ON CONFLICT (key) DO NOTHING");
  await query(
    `INSERT INTO customers (id, given_name, surname, email, email_normalized, status, created_at, updated_at)
     VALUES ('portal-customer-1', 'Test', 'Customer', 'test.c.private@ridematrix.uk',
             'test.c.private@ridematrix.uk', 'Active', CURRENT_TIMESTAMP::text, CURRENT_TIMESTAMP::text)`
  );
  await query(
    `INSERT INTO customer_bookings (id, customer_id, reference, service_date, service_time, pickup, dropoff, status, created_at)
     VALUES ('portal-booking-1', 'portal-customer-1', 'RM-PORTAL-1', '2027-01-15', '22:45',
             'Heathrow Airport', 'BH25 0TD', 'Accepted', CURRENT_TIMESTAMP::text)`
  );
  await query(
    `INSERT INTO customer_bookings (id, customer_id, reference, service_date, service_time, pickup, dropoff, status, archived_at, created_at)
     VALUES ('portal-booking-2', 'portal-customer-1', 'RM-PORTAL-2', '2027-02-15', '09:30',
             'Bournemouth', 'Heathrow Airport', 'Driver assigned', CURRENT_TIMESTAMP::text, CURRENT_TIMESTAMP::text)`
  );
});

after(async () => safeCleanupTestDatabase(context));

test("enabling access creates a role-backed identity linked only to the selected CRM customer's bookings", async () => {
  const result = await enableCustomerPortalAccess("portal-customer-1", adminId);
  assert.equal(result.email, "test.c.private@ridematrix.uk");

  const user = await query<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = 'test.c.private@ridematrix.uk'"
  );
  assert.ok(user.rows[0]);
  const roles = await query<{ key: string }>(
    `SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`,
    [user.rows[0].id]
  );
  assert.deepEqual(roles.rows.map((row) => row.key), ["customer"]);

  const account = await getCustomerPortalAccountForUser(user.rows[0].id);
  assert.deepEqual(account, {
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
        id: "portal-booking-2",
        isOperational: true,
        isArchived: true,
        reference: "RM-PORTAL-2",
        serviceDate: "2027-02-15",
        serviceTime: "09:30",
        pickup: "Bournemouth",
        dropoff: "Heathrow Airport",
        status: "Driver assigned",
        paymentStatus: "scheduled",
        driverName: null
      },
      {
        id: "portal-booking-1",
        isOperational: true,
        isArchived: false,
        reference: "RM-PORTAL-1",
        serviceDate: "2027-01-15",
        serviceTime: "22:45",
        pickup: "Heathrow Airport",
        dropoff: "BH25 0TD",
        status: "Accepted",
        paymentStatus: "scheduled",
        driverName: null
      }
    ]
  });
  assert.equal(await getCustomerPortalAccountForUser(adminId), null);

  await updateCustomerPortalProfileForUser(user.rows[0].id, {
    givenName: "Casey",
    surname: "Customer",
    phone: "+44 7700 900123",
    company: "",
    address: "10 High Street, London",
    preferredContact: "Phone"
  });
  const updated = await getCustomerPortalAccountForUser(user.rows[0].id);
  assert.equal(updated?.givenName, "Casey");
  assert.equal(updated?.phone, "+447700900123");
  assert.equal(updated?.address, "10 High Street, London");
  assert.equal(updated?.preferredContact, "Phone");
  assert.equal(updated?.email, "test.c.private@ridematrix.uk", "sign-in email stays tied to the verified identity");
});

test("duplicate active customer emails cannot be linked and revoked access returns no account", async () => {
  await query(
    `INSERT INTO customers (id, given_name, surname, email, email_normalized, status, created_at, updated_at)
     VALUES ('portal-customer-2', 'Duplicate', 'Customer', 'test.c.private@ridematrix.uk',
             'test.c.private@ridematrix.uk', 'Active', CURRENT_TIMESTAMP::text, CURRENT_TIMESTAMP::text)`
  );
  await assert.rejects(
    enableCustomerPortalAccess("portal-customer-2", adminId),
    (error: unknown) => error instanceof CustomerPortalAccessError && error.code === "ambiguous-contact-email"
  );

  const user = await query<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = 'test.c.private@ridematrix.uk'"
  );
  await revokeCustomerPortalAccess("portal-customer-1", adminId);
  assert.equal(await getCustomerPortalAccountForUser(user.rows[0].id), null);
  assert.deepEqual(await getCustomerPortalAccessStatus("portal-customer-1"), { enabled: false, email: null });
});
