import dotenv from "dotenv";
import { closeDatabase } from "../database/connection";
import {
  notifyMissedBookingPayments,
  reconcileBookingPaymentDeadlines,
  scheduleBookingReminders,
  scheduleDueBookingPaymentLinks
} from "../services/booking-automation";
import { deliverPendingBookingMessages } from "../services/booking-delivery";
import { syncBookingCalendars } from "../services/booking-calendars";
import { purgeExpiredAuditEntries } from "../services/audit-log";
import { registerAllModules } from "../modules";
import { runModuleJobs } from "../modules/registry";

dotenv.config();
registerAllModules();

async function run(): Promise<void> {
  try {
    const paymentLinks = await scheduleDueBookingPaymentLinks();
    const missedPayments = await notifyMissedBookingPayments();
    const cancelledBookings = await reconcileBookingPaymentDeadlines();
    const reminders = await scheduleBookingReminders();
    const calendarEvents = await syncBookingCalendars();
    const deliveredMessages = await deliverPendingBookingMessages();
    const purgedAuditEntries = await purgeExpiredAuditEntries();
    const moduleLines = await runModuleJobs();
    console.log(`[booking-integrations] Payment links: ${paymentLinks}; missed-payment notices: ${missedPayments}; cancelled: ${cancelledBookings}; reminders queued: ${reminders}; calendar events synced: ${calendarEvents}; messages delivered: ${deliveredMessages}; audit entries purged: ${purgedAuditEntries}.${moduleLines.length ? ` ${moduleLines.join("; ")}.` : ""}`);
  } finally {
    await closeDatabase();
  }
}

run().catch((error) => {
  console.error("[booking-integrations] Job failed:", error);
  process.exit(1);
});
