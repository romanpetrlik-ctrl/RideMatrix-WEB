import { query, withTransaction } from "../database/connection";
import { assertActorUserId } from "./actor-reference";
import { recordAuditEvent } from "./audit-log";
import {
  BOOKING_PAYMENT_METHODS,
  type BookingPaymentMethod
} from "./new-bookings";

export type BookingPaymentMethodSetting = {
  value: BookingPaymentMethod;
  label: string;
  enabled: boolean;
};

type PaymentMethodSettingRow = {
  payment_method: BookingPaymentMethod;
  enabled: boolean;
};

export async function getBookingPaymentMethodSettings(): Promise<BookingPaymentMethodSetting[]> {
  const result = await query<PaymentMethodSettingRow>(
    "SELECT payment_method, enabled FROM booking_payment_method_settings"
  );
  const enabledByMethod = new Map(result.rows.map((row) => [row.payment_method, row.enabled]));
  return BOOKING_PAYMENT_METHODS.map((method) => {
    const enabled = enabledByMethod.get(method.value);
    if (enabled === undefined) {
      throw new Error(`Payment method setting ${method.value} has not been initialized.`);
    }
    return { ...method, enabled };
  });
}

export async function getEnabledBookingPaymentMethods(): Promise<BookingPaymentMethod[]> {
  return (await getBookingPaymentMethodSettings())
    .filter((method) => method.enabled)
    .map((method) => method.value);
}

export async function saveBookingPaymentMethodSettings(input: {
  enabledMethods: readonly string[];
  actorId: string;
  actorUserId: string;
}): Promise<void> {
  const allowedMethods = new Set(BOOKING_PAYMENT_METHODS.map(({ value }) => value));
  const enabledMethods = new Set(input.enabledMethods);
  if ([...enabledMethods].some((method) => !allowedMethods.has(method as BookingPaymentMethod))) {
    throw new TypeError("Select only supported booking payment methods.");
  }
  if (enabledMethods.size === 0) {
    throw new TypeError("Keep at least one booking payment method enabled.");
  }

  await withTransaction(async (client) => {
    const result = await client.query<PaymentMethodSettingRow>(
      `SELECT payment_method, enabled
         FROM booking_payment_method_settings
        FOR UPDATE`
    );
    const currentByMethod = new Map(result.rows.map((row) => [row.payment_method, row.enabled]));
    if (currentByMethod.size !== BOOKING_PAYMENT_METHODS.length) {
      throw new Error("Booking payment method settings have not been initialized.");
    }

    for (const { value } of BOOKING_PAYMENT_METHODS) {
      const current = currentByMethod.get(value);
      if (current === undefined) {
        throw new Error(`Payment method setting ${value} has not been initialized.`);
      }
      const enabled = enabledMethods.has(value);
      if (current === enabled) continue;

      await client.query(
        `UPDATE booking_payment_method_settings
            SET enabled = $2, updated_at = CURRENT_TIMESTAMP,
                updated_by_account_id = $3, updated_by_user_id = $4
          WHERE payment_method = $1`,
        [value, enabled, input.actorId, assertActorUserId(input.actorUserId)]
      );
      await recordAuditEvent(client, {
        category: "system",
        eventType: "payment_method_setting",
        summary: `Booking payment method ${value} ${enabled ? "enabled" : "disabled"}`,
        actorUserId: input.actorUserId
      });
      await client.query(
        `INSERT INTO booking_payment_method_settings_history
           (payment_method, enabled, actor_account_id, actor_user_id)
         VALUES ($1, $2, $3, $4)`,
        [value, enabled, input.actorId, assertActorUserId(input.actorUserId)]
      );
    }
  });
}
