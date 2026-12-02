import type { Pool, PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import { isValidUserEmail, normalizeUserEmail } from "./staff-users";
import { createOrReuseAuthUserByEmail } from "./auth-user-provisioning";

type Queryable = Pool | PoolClient;

export type CustomerPortalAccessStatus = {
  enabled: boolean;
  email: string | null;
};

export type CustomerPortalBooking = {
  reference: string;
  serviceDate: string;
  serviceTime: string | null;
  pickup: string;
  dropoff: string;
  status: string;
};

export type CustomerPortalAccount = {
  name: string;
  bookings: CustomerPortalBooking[];
};

export type CustomerPortalAccessErrorCode =
  | "customer-not-active"
  | "missing-contact-email"
  | "invalid-contact-email"
  | "ambiguous-contact-email"
  | "customer-already-linked"
  | "user-already-linked"
  | "customer-role-unavailable";

export class CustomerPortalAccessError extends Error {
  constructor(readonly code: CustomerPortalAccessErrorCode) {
    super(code);
  }
}

const ACTIVE_CUSTOMER_FILTER = `
  c.deleted_at IS NULL
  AND c.inactive_at IS NULL
  AND c.anonymized_at IS NULL
  AND c.erasure_requested_at IS NULL
  AND c.status = 'Active'`;

const CUSTOMER_CONTACT_EMAIL = `lower(btrim(COALESCE(NULLIF(btrim(b.booker_email), ''), c.email)))`;

async function findActiveCustomerContact(customerId: string, runner: Queryable) {
  const result = await query<{ id: string; email: string | null }>(
    `SELECT c.id, NULLIF(btrim(COALESCE(NULLIF(btrim(b.booker_email), ''), c.email)), '') AS email
       FROM customers c
       LEFT JOIN business_customers b ON b.customer_id = c.id
      WHERE c.id = $1 AND ${ACTIVE_CUSTOMER_FILTER}`,
    [customerId],
    runner
  );
  return result.rows[0] ?? null;
}

export async function getCustomerPortalAccessStatus(
  customerId: string
): Promise<CustomerPortalAccessStatus> {
  const result = await query<{ email: string }>(
    `SELECT u.email
       FROM customer_portal_accounts p
       JOIN users u ON u.id = p.user_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN business_customers b ON b.customer_id = c.id
      WHERE p.customer_id = $1
        AND p.revoked_at IS NULL
        AND ${ACTIVE_CUSTOMER_FILTER}
        AND ${CUSTOMER_CONTACT_EMAIL} = lower(btrim(u.email))
      LIMIT 1`,
    [customerId]
  );
  return result.rows[0]
    ? { enabled: true, email: result.rows[0].email }
    : { enabled: false, email: null };
}

export async function enableCustomerPortalAccess(
  customerId: string,
  grantedByUserId: string
): Promise<{ email: string }> {
  return withTransaction(async (client) => {
    const customer = await findActiveCustomerContact(customerId, client);
    if (!customer) throw new CustomerPortalAccessError("customer-not-active");

    const email = normalizeUserEmail(customer.email);
    if (!email) throw new CustomerPortalAccessError("missing-contact-email");
    if (!isValidUserEmail(email)) throw new CustomerPortalAccessError("invalid-contact-email");

    const matches = await query<{ id: string }>(
      `SELECT c.id
         FROM customers c
         LEFT JOIN business_customers b ON b.customer_id = c.id
        WHERE ${ACTIVE_CUSTOMER_FILTER}
          AND ${CUSTOMER_CONTACT_EMAIL} = $1
        ORDER BY c.id
        LIMIT 2
        FOR UPDATE OF c`,
      [email],
      client
    );
    if (matches.rows.length !== 1 || matches.rows[0].id !== customerId) {
      throw new CustomerPortalAccessError("ambiguous-contact-email");
    }

    const role = await query<{ id: number }>(
      `SELECT id FROM roles WHERE key = 'customer' LIMIT 1`,
      [],
      client
    );
    if (!role.rows[0]) throw new CustomerPortalAccessError("customer-role-unavailable");

    const user = await createOrReuseAuthUserByEmail(email, client);
    const customerLink = await query<{ user_id: string }>(
      `SELECT user_id
         FROM customer_portal_accounts
        WHERE customer_id = $1 AND revoked_at IS NULL
        LIMIT 1
        FOR UPDATE`,
      [customerId],
      client
    );
    if (customerLink.rows[0] && customerLink.rows[0].user_id !== user.id) {
      throw new CustomerPortalAccessError("customer-already-linked");
    }

    const userLink = await query<{ customer_id: string }>(
      `SELECT customer_id
         FROM customer_portal_accounts
        WHERE user_id = $1 AND revoked_at IS NULL
        LIMIT 1
        FOR UPDATE`,
      [user.id],
      client
    );
    if (userLink.rows[0] && userLink.rows[0].customer_id !== customerId) {
      throw new CustomerPortalAccessError("user-already-linked");
    }

    await query(
      `INSERT INTO user_roles (user_id, role_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [user.id, role.rows[0].id],
      client
    );
    if (!customerLink.rows[0]) {
      await query(
        `INSERT INTO customer_portal_accounts
           (customer_id, user_id, granted_by_user_id, granted_at)
         VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`,
        [customerId, user.id, grantedByUserId],
        client
      );
    }

    return { email: user.email };
  });
}

export async function revokeCustomerPortalAccess(
  customerId: string,
  revokedByUserId: string
): Promise<void> {
  await query(
    `UPDATE customer_portal_accounts
        SET revoked_at = CURRENT_TIMESTAMP,
            revoked_by_user_id = $2
      WHERE customer_id = $1 AND revoked_at IS NULL`,
    [customerId, revokedByUserId]
  );
}

export async function getCustomerPortalAccountForUser(
  userId: string
): Promise<CustomerPortalAccount | null> {
  const customerResult = await query<{ id: string; name: string }>(
    `SELECT c.id,
            COALESCE(NULLIF(btrim(b.registered_name), ''), NULLIF(btrim(c.company), ''),
                     NULLIF(btrim(concat_ws(' ', c.given_name, c.surname)), '')) AS name
       FROM customer_portal_accounts p
       JOIN users u ON u.id = p.user_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN business_customers b ON b.customer_id = c.id
      WHERE p.user_id = $1
        AND p.revoked_at IS NULL
        AND ${ACTIVE_CUSTOMER_FILTER}
        AND ${CUSTOMER_CONTACT_EMAIL} = lower(btrim(u.email))
        AND EXISTS (
          SELECT 1
            FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = p.user_id AND r.key = 'customer'
        )
      LIMIT 1`,
    [userId]
  );
  const customer = customerResult.rows[0];
  if (!customer) return null;

  const bookings = await query<{
    reference: string;
    service_date: string;
    service_time: string | null;
    pickup: string;
    dropoff: string;
    status: string;
  }>(
    `SELECT reference, service_date, service_time, pickup, dropoff, status
       FROM (
         SELECT reference, service_date, service_time, pickup, dropoff, status, created_at
           FROM customer_bookings
          WHERE customer_id = $1
         UNION ALL
         SELECT 'RM-HIST-' || REPLACE(id, 'imp-book-', ''),
                service_date_time,
                NULL::text,
                pickup_text,
                dropoff_text,
                CASE WHEN service_date_time > NOW()::text THEN 'Scheduled' ELSE 'Completed' END,
                created_at
           FROM imported_bookings
          WHERE customer_id = $1
       ) AS booking_history
      ORDER BY service_date DESC, service_time DESC NULLS LAST, created_at DESC
      LIMIT 100`,
    [customer.id]
  );

  return {
    name: customer.name || "Customer",
    bookings: bookings.rows.map((booking) => ({
      reference: booking.reference,
      serviceDate: booking.service_date,
      serviceTime: booking.service_time,
      pickup: booking.pickup,
      dropoff: booking.dropoff,
      status: booking.status
    }))
  };
}
