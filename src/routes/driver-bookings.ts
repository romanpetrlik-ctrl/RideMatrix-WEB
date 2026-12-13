import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  getDriverWhatsAppSettings,
  listDriverBookings,
  isDriverOnline,
  saveDriverWhatsAppSettings,
  setDriverOffline,
  reportDriverNoShow,
  setDriverOnline,
  updateDriverBookingStatus
} from "../services/driver-bookings";
import { BOOKING_LIVE_STATUSES, type BookingLiveStatus } from "../services/booking-dashboard";
import { allowedDriverStatuses } from "../services/driver-bookings";
import { format24HourTime, formatEuropeanDate, formatEuropeanDateTime } from "../services/date-time-format";
import {
  beginDriverCalendarOAuth,
  calendarOAuthProvider,
  completeDriverCalendarOAuth,
  disconnectDriverCalendar,
  getDriverCalendarConnection,
  isDriverCalendarProviderConfigured
} from "../services/booking-calendars";

/** Button colours for the journey statuses; dark enough for white text on a small screen. */
export const DRIVER_STATUS_COLORS: Record<string, string> = {
  "En route": "#2677B8",
  "Waiting near pickup": "#7A5C2E",
  "Arrived at pickup": "#B45309",
  "Passenger on board": "#0F766E",
  "Journey started": "#4F46E5",
  "On break": "#6B7280",
  "Resume journey": "#4F46E5",
  "Arrived at destination": "#7E22CE",
  "Extras payable": "#B45309",
  "Extras paid": "#0F766E",
  "Ride finished": "#16806B",
  "No Show": "#B91C1C"
};

export type DriverBookingsRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
};

function isDriver(session: SessionAccount): boolean {
  return session.authenticated && Boolean(session.user) &&
    Array.isArray(session.user?.roles) && session.user.roles.includes("driver");
}

export function createDriverBookingsRouter(options: DriverBookingsRouterOptions): Router {
  const router = Router();
  const loadSession = options.loadSession ?? getSessionAccount;
  const csrfGuard = requireCsrfToken({ appTitle: options.appTitle });
  const updateLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false
  });
  router.use("/driver", noStoreProtectedResponse);

  router.get("/driver", async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      const journeyCount = (await listDriverBookings(session.user.id)).length;
      return res.render("pages/driver-bookings", {
        title: "Driver profile",
        appTitle: options.appTitle,
        journeyCount,
        driverOnline: await isDriverOnline(session.user.id),
        whatsappSettings: await getDriverWhatsAppSettings(session.user.id),
        calendarConnection: await getDriverCalendarConnection(session.user.id),
        calendarProviders: {
          google: await isDriverCalendarProviderConfigured("google"),
          microsoft: await isDriverCalendarProviderConfigured("microsoft")
        },
        notice: req.query.notice === "online" || req.query.notice === "offline" ||
          req.query.notice === "calendar-connected" || req.query.notice === "calendar-disconnected" ||
          req.query.notice === "whatsapp-saved" || req.query.notice === "calendar-error"
          ? req.query.notice : "",
        email: session.user.email
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/driver/journeys", async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      return res.render("pages/driver-journeys", {
        title: "My journeys",
        appTitle: options.appTitle,
        bookings: (await listDriverBookings(session.user.id)).map((booking) => ({
          ...booking,
          serviceDate: formatEuropeanDate(booking.serviceDate),
          serviceTime: booking.serviceTime ? format24HourTime(booking.serviceTime) : null,
          airportWaitStartedAt: booking.airportWaitStartedAt ? formatEuropeanDateTime(booking.airportWaitStartedAt) : null
        })),
        notice: typeof req.query.notice === "string" ? req.query.notice : "",
        email: session.user.email,
        liveStatuses: BOOKING_LIVE_STATUSES,
        allowedStatuses: allowedDriverStatuses,
        statusColors: DRIVER_STATUS_COLORS
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/driver/calendar/connect/:provider", async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      const provider = calendarOAuthProvider(String(req.params.provider));
      const configured = await isDriverCalendarProviderConfigured(provider);
      if (!configured) return res.redirect(303, "/driver?notice=calendar-error");
      const authorizationUrl = await beginDriverCalendarOAuth(session.user.id, provider);
      return res.redirect(302, authorizationUrl);
    } catch (error) {
      return next(error);
    }
  });

  router.get("/driver/calendar/callback/:provider", async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      const provider = calendarOAuthProvider(String(req.params.provider));
      if (req.query.error || typeof req.query.state !== "string" || typeof req.query.code !== "string") {
        return res.redirect(303, "/driver?notice=calendar-error");
      }
      await completeDriverCalendarOAuth({
        driverId: session.user.id,
        providerInput: provider,
        state: req.query.state,
        code: req.query.code
      });
      return res.redirect(303, "/driver?notice=calendar-connected");
    } catch (error) {
      return next(error);
    }
  });

  router.post("/driver/calendar/disconnect", updateLimiter, csrfGuard, async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      await disconnectDriverCalendar(session.user.id);
      return res.redirect(303, "/driver?notice=calendar-disconnected");
    } catch (error) {
      return next(error);
    }
  });

  router.post("/driver/whatsapp", updateLimiter, csrfGuard, async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      await saveDriverWhatsAppSettings({
        driverId: session.user.id,
        phone: typeof req.body?.whatsappPhone === "string" ? req.body.whatsappPhone : "",
        optedIn: req.body?.whatsappOptIn === "yes"
      });
      return res.redirect(303, "/driver?notice=whatsapp-saved");
    } catch (error) {
      return next(error);
    }
  });

  router.post("/driver/presence", updateLimiter, csrfGuard, async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      if (req.body?.action === "online") {
        await setDriverOnline(session.user.id);
        return res.redirect(303, "/driver?notice=online");
      }
      if (req.body?.action === "offline") {
        await setDriverOffline(session.user.id);
        return res.redirect(303, "/driver?notice=offline");
      }
      return res.status(400).render("pages/unavailable", { title: "Invalid request", appTitle: options.appTitle });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/driver/bookings/:bookingId/status", updateLimiter, csrfGuard, async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      const statusText = typeof req.body?.status === "string" ? req.body.status : "";
      if (!BOOKING_LIVE_STATUSES.includes(statusText as BookingLiveStatus)) {
        return res.redirect(303, "/driver/journeys?notice=invalid");
      }
      const result = await updateDriverBookingStatus({
        bookingId: String(req.params.bookingId),
        driverId: session.user.id,
        actorEmail: session.user.email,
        status: statusText as BookingLiveStatus,
        extrasDescription: typeof req.body?.extrasDescription === "string" ? req.body.extrasDescription : "",
        extrasAmount: typeof req.body?.extrasAmount === "string" ? req.body.extrasAmount : "",
        driverNotes: typeof req.body?.driverNotes === "string" ? req.body.driverNotes : "",
        driverLocation: readDriverLocation(req.body)
      });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      return res.redirect(303, `/driver/journeys?notice=${result === "updated" ? "updated" : "not-changeable"}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/driver/bookings/:bookingId/no-show", updateLimiter, csrfGuard, async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect(303, "/access");
      if (!isDriver(session)) return res.status(403).render("pages/unavailable", { title: "Access", appTitle: options.appTitle });
      const result = await reportDriverNoShow({
        bookingId: String(req.params.bookingId),
        driverId: session.user.id,
        actorEmail: session.user.email,
        note: typeof req.body?.driverNotes === "string" ? req.body.driverNotes : ""
      });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result === "updated" ? "no-show-reported" : result === "note-required" ? "note-required" : "not-changeable";
      return res.redirect(303, `/driver/journeys?notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

/** Reads the optional GPS position sent with an "En route" update; invalid or missing values are ignored. */
function readDriverLocation(body: unknown): { latitude: number; longitude: number } | null {
  const source = (body ?? {}) as Record<string, unknown>;
  if (source.driverLatitude === undefined || source.driverLatitude === "" ||
      source.driverLongitude === undefined || source.driverLongitude === "") return null;
  const latitude = Number(source.driverLatitude);
  const longitude = Number(source.driverLongitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}
