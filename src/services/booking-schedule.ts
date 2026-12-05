const NON_CHANGEABLE_STATUSES = new Set(["Completed", "Cancelled", "No Show"]);

/** Dispatchers may move a pickup until the driver starts the journey (live status "En route"). */
export function isServiceTimeChangeable(booking: { status: string; archived_at: unknown; live_status: string | null }): boolean {
  return !booking.archived_at && !NON_CHANGEABLE_STATUSES.has(booking.status) && !booking.live_status;
}

/** Outbox event types whose content carries the service date and time. */
export const SCHEDULE_DEPENDENT_EVENT_TYPES = ["customer_reminder_24h", "driver_reminder_24h", "driver_ics"] as const;

/**
 * Outbox event key for messages that carry the service time. Revision 0 keeps the empty key used by rows queued
 * before the first time change; each later change gets its own key, so the new message is not blocked by the old row.
 */
export function scheduleEventKey(revision: number): string {
  return revision > 0 ? `schedule-${revision}` : "";
}
