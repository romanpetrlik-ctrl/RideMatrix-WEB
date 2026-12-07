import type { Pool, PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import { isValidUserEmail, normalizeUserEmail } from "./staff-users";
import { createOrReuseAuthUserByEmail } from "./auth-user-provisioning";
import { getNewBooking, type SavedNewBooking } from "./new-bookings";
import { normalizePhoneToE164 } from "./phone-numbers";
import { bookingPaymentIndicator, type BookingPaymentIndicator } from "./booking-display";

type Queryable = Pool | PoolClient;

export type CustomerPortalAccessStatus = {
  enabled: boolean;
  email: string | null;
};

export type CustomerPortalBooking = {
  id: string;
  isOperational: boolean;
  isArchived: boolean;
  reference: string;
  serviceDate: string;
  serviceTime: string | null;
  pickup: string;
  dropoff: string;
  status: string;
  paymentStatus: string;
  driverName?: string | null;
  paymentIndicator?: BookingPaymentIndicator;
};

export type CustomerPortalAccount = {
  name: string;
  givenName: string;
  surname: string;
  email: string;
  phone: string | null;
  company: string | null;
  address: string | null;
  preferredContact: string;
  bookings: CustomerPortalBooking[];
};

export type CustomerPortalProfileInput = {
  givenName: string;
  surname: string;
  phone: string;
  company: string;
  address: string;
  preferredContact: string;
};

export type CustomerPortalBookingDetails = {
  customerName: string;
  isArchived: boolean;
  booking: SavedNewBooking;
};

export class CustomerPortalProfileValidationError extends Error {
  constructor(readonly fieldErrors: Record<string, string>) {
    super("Customer profile details need attention.");
  }
}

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

function validateCustomerPortalProfile(input: CustomerPortalProfileInput): CustomerPortalProfileInput {
  const fieldErrors: Record<string, string> = {};
  const normalized = {
    givenName: input.givenName.trim(),
    surname: input.surname.trim(),
    phone: input.phone.trim(),
    company: input.company.trim(),
    address: input.address.trim(),
    preferredContact: input.preferredContact
  };
  if (!normalized.givenName || normalized.givenName.length > 100) {
    fieldErrors.givenName = "Enter a first name of no more than 100 characters.";
  }
  if (!normalized.surname || normalized.surname.length > 100) {
    fieldErrors.surname = "Enter a surname of no more than 100 characters.";
  }
  if (normalized.phone && !normalizePhoneToE164(normalized.phone)) {
    fieldErrors.phone = "Enter a valid phone number.";
  }
  if (normalized.company.length > 200) fieldErrors.company = "Company must be no more than 200 characters.";
  if (normalized.address.length > 1000) fieldErrors.address = "Address must be no more than 1,000 characters.";
  if (!["WhatsApp", "Email", "Phone", "Unknown"].includes(normalized.preferredContact)) {
    fieldErrors.preferredContact = "Choose a valid preferred contact method.";
  }
  if (Object.keys(fieldErrors).length) throw new CustomerPortalProfileValidationError(fieldErrors);
  return {
    ...normalized,
    phone: normalizePhoneToE164(normalized.phone) ?? ""
  };
}

export async function updateCustomerPortalProfileForUser(
  userId: string,
  input: CustomerPortalProfileInput
): Promise<void> {
  const profile = validateCustomerPortalProfile(input);
  await withTransaction(async (client) => {
    const customer = await query<{ id: string; address: string | null }>(
      `SELECT c.id,
              COALESCE(
                NULLIF(btrim(c.address), ''),
                NULLIF(btrim(concat_ws(', ',
                  NULLIF(btrim(c.house_name_number), ''),
                  NULLIF(btrim(c.address_line1), ''),
                  NULLIF(btrim(c.address_line2), ''),
                  NULLIF(btrim(c.address_line3), ''),
                  NULLIF(btrim(c.city_town), ''),
                  NULLIF(btrim(c.county), ''),
                  NULLIF(btrim(c.state), ''),
                  NULLIF(btrim(c.postcode), '')
                )), '')
              ) AS address
         FROM customer_portal_accounts p
         JOIN users u ON u.id = p.user_id
         JOIN customers c ON c.id = p.customer_id
         LEFT JOIN business_customers b ON b.customer_id = c.id
        WHERE p.user_id = $1
          AND p.revoked_at IS NULL
          AND ${ACTIVE_CUSTOMER_FILTER}
          AND ${CUSTOMER_CONTACT_EMAIL} = lower(btrim(u.email))
          AND EXISTS (
            SELECT 1 FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE ur.user_id = p.user_id AND r.key = 'customer'
          )
        LIMIT 1
        FOR UPDATE OF p, c`,
      [userId],
      client
    );
    if (!customer.rows[0]) throw new CustomerPortalAccessError("customer-not-active");

    await query(
      `UPDATE customers
          SET given_name = $2,
              surname = $3,
              phone = $4,
              company = $5,
              address = CASE WHEN $8 THEN NULLIF($6, '') ELSE address END,
              house_name_number = CASE WHEN $8 THEN NULL ELSE house_name_number END,
              address_line1 = CASE WHEN $8 THEN NULL ELSE address_line1 END,
              address_line2 = CASE WHEN $8 THEN NULL ELSE address_line2 END,
              address_line3 = CASE WHEN $8 THEN NULL ELSE address_line3 END,
              city_town = CASE WHEN $8 THEN NULL ELSE city_town END,
              county = CASE WHEN $8 THEN NULL ELSE county END,
              state = CASE WHEN $8 THEN NULL ELSE state END,
              postcode = CASE WHEN $8 THEN NULL ELSE postcode END,
              latitude = CASE WHEN $8 THEN NULL ELSE latitude END,
              longitude = CASE WHEN $8 THEN NULL ELSE longitude END,
              geocoded_at = CASE WHEN $8 THEN NULL ELSE geocoded_at END,
              geocode_status = CASE WHEN $8 THEN NULL ELSE geocode_status END,
              preferred_contact = $7,
              updated_at = CURRENT_TIMESTAMP::text
        WHERE id = $1`,
      [
        customer.rows[0].id,
        profile.givenName,
        profile.surname,
        profile.phone || null,
        profile.company || null,
        profile.address || null,
        profile.preferredContact,
        profile.address !== (customer.rows[0].address ?? "")
      ],
      client
    );
  });
}

export async function getCustomerPortalAccountForUser(
  userId: string
): Promise<CustomerPortalAccount | null> {
  const customerResult = await query<{
    id: string;
    given_name: string;
    surname: string;
    email: string;
    phone: string | null;
    company: string | null;
    address: string | null;
    preferred_contact: string;
    name: string | null;
  }>(
    `SELECT c.id, c.given_name, c.surname, u.email, c.phone, c.company,
            COALESCE(
              NULLIF(btrim(c.address), ''),
              NULLIF(btrim(concat_ws(', ',
                NULLIF(btrim(c.house_name_number), ''),
                NULLIF(btrim(c.address_line1), ''),
                NULLIF(btrim(c.address_line2), ''),
                NULLIF(btrim(c.address_line3), ''),
                NULLIF(btrim(c.city_town), ''),
                NULLIF(btrim(c.county), ''),
                NULLIF(btrim(c.state), ''),
                NULLIF(btrim(c.postcode), '')
              )), '')
            ) AS address,
            c.preferred_contact,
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
    id: string;
    is_operational: boolean;
    is_archived: boolean;
    reference: string;
    service_date: string;
    service_time: string | null;
    pickup: string;
    dropoff: string;
    status: string;
    driver_name: string | null;
    payment_method: string | null;
    payment_status: string;
    payment_link_sent: boolean;
  }>(
    `SELECT id, is_operational, is_archived, reference, service_date, service_time, pickup, dropoff, status,
            driver_name, payment_method, payment_status, payment_link_sent
       FROM (
         SELECT b.id, TRUE AS is_operational, b.archived_at IS NOT NULL AS is_archived,
                b.reference, b.service_date, b.service_time, b.pickup, b.dropoff,
                b.status, dp.short_name AS driver_name, b.payment_method, b.payment_status,
                (b.stripe_checkout_session_id IS NOT NULL OR b.payment_link_sent_at IS NOT NULL) AS payment_link_sent,
                b.created_at
           FROM customer_bookings b
           LEFT JOIN driver_profiles dp ON dp.driver_id = b.driver_id
          WHERE b.customer_id = $1
         UNION ALL
         SELECT id, FALSE,
                FALSE,
                'RM-HIST-' || REPLACE(id, 'imp-book-', ''),
                service_date_time,
                NULL::text,
                pickup_text,
                dropoff_text,
                CASE WHEN service_date_time > NOW()::text THEN 'Scheduled' ELSE 'Completed' END,
                NULL::text,
                NULL::text,
                'scheduled'::text,
                FALSE,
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
    givenName: customer.given_name,
    surname: customer.surname,
    email: customer.email,
    phone: customer.phone,
    company: customer.company,
    address: customer.address,
    preferredContact: customer.preferred_contact,
    bookings: bookings.rows.map((booking) => ({
      id: booking.id,
      isOperational: booking.is_operational,
      isArchived: booking.is_archived,
      reference: booking.reference,
      serviceDate: booking.service_date,
      serviceTime: booking.service_time,
      pickup: booking.pickup,
      dropoff: booking.dropoff,
      status: booking.status,
      paymentStatus: booking.payment_status,
      driverName: booking.driver_name,
      paymentIndicator: bookingPaymentIndicator(booking.payment_method, booking.payment_status, booking.payment_link_sent)
    }))
  };
}

export async function getCustomerPortalBookingForUser(
  userId: string,
  bookingId: string
): Promise<CustomerPortalBookingDetails | null> {
  const access = await query<{ customer_id: string; customer_name: string }>(
    `SELECT c.id AS customer_id,
            COALESCE(NULLIF(btrim(b.registered_name), ''), NULLIF(btrim(c.company), ''),
                     NULLIF(btrim(concat_ws(' ', c.given_name, c.surname)), '')) AS customer_name
       FROM customer_portal_accounts p
       JOIN users u ON u.id = p.user_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN business_customers b ON b.customer_id = c.id
      WHERE p.user_id = $1 AND p.revoked_at IS NULL
        AND ${ACTIVE_CUSTOMER_FILTER}
        AND ${CUSTOMER_CONTACT_EMAIL} = lower(btrim(u.email))
        AND EXISTS (
          SELECT 1 FROM user_roles ur
          JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = p.user_id AND r.key = 'customer'
        )
      LIMIT 1`,
    [userId]
  );
  if (!access.rows[0]) return null;

  const ownership = await query<{ id: string; is_archived: boolean }>(
    "SELECT id, archived_at IS NOT NULL AS is_archived FROM customer_bookings WHERE id = $1 AND customer_id = $2 LIMIT 1",
    [bookingId, access.rows[0].customer_id]
  );
  if (!ownership.rows[0]) return null;

  const booking = await getNewBooking(bookingId);
  if (!booking || booking.customerId !== access.rows[0].customer_id) return null;
  return {
    customerName: access.rows[0].customer_name || "Customer",
    isArchived: ownership.rows[0].is_archived,
    booking
  };
}

/** The CRM customer linked to a signed-in portal user, or null when the account has no active portal link. */
export async function getPortalCustomerIdForUser(userId: string): Promise<string | null> {
  const result = await query<{ customer_id: string }>(
    `SELECT p.customer_id
       FROM customer_portal_accounts p
       JOIN users u ON u.id = p.user_id
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN business_customers b ON b.customer_id = c.id
      WHERE p.user_id = $1
        AND p.revoked_at IS NULL
        AND ${ACTIVE_CUSTOMER_FILTER}
        AND ${CUSTOMER_CONTACT_EMAIL} = lower(btrim(u.email))
      LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.customer_id ?? null;
}
