import { Router } from "express";
import { getSessionAccount } from "../services/api";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { buildCalendarDays, calendarDates, listBookingCalendarEvents } from "../services/booking-calendar";
import { listNextLiveBookings } from "../services/booking-dashboard";
import { formatInServiceTimezone } from "../services/new-bookings";
import { formatEuropeanDateTime } from "../services/date-time-format";
import { availableWorkspaceModules } from "./role-sections";

type DashboardRouterOptions = {
  appTitle: string;
  now?: () => Date;
};

type OperationalMenuAction = {
  label: string;
  href: string;
};

type OperationalMenuRow = {
  category: string;
  actions: OperationalMenuAction[];
};

export const operationalMenuRows: OperationalMenuRow[] = [
  {
    category: "Bookings",
    actions: [
      { label: "New", href: "/bookings/new" },
      { label: "Today", href: "/bookings?view=today" },
      { label: "Upcoming", href: "/bookings?view=upcoming" },
      { label: "Past", href: "/bookings?view=past" },
      { label: "Calendar", href: "/calendar" }
    ]
  },
  {
    category: "Customers",
    actions: [
      { label: "All customers", href: "/customers" },
      { label: "New customer", href: "/customers/register" },
      { label: "Contacts", href: "/crm/contacts" }
    ]
  },
  {
    category: "Drivers",
    actions: [{ label: "All drivers", href: "/drivers" }]
  },
  {
    category: "Vehicles",
    actions: [
      { label: "Active vehicles", href: "/vehicles?status=active" },
      { label: "All vehicles", href: "/vehicles" }
    ]
  },
  {
    category: "Staff",
    actions: [{ label: "All staff", href: "/staff" }]
  }
];

/** Shortcut buttons under the top bar; same admin-only rule as the Administration quick links. */
export const dashboardShortcutLinks: OperationalMenuAction[] = [
  { label: "New booking", href: "/bookings/new" },
  { label: "All customers", href: "/customers" },
  { label: "All drivers", href: "/drivers" },
  { label: "Calendar", href: "/calendar" },
  { label: "Administration", href: "/administration" }
];

export function createDashboardRouter(options: DashboardRouterOptions): Router {
  const router = Router();
  router.use(noStoreProtectedResponse);

  router.get("/admin", async (req, res, next) => {
    try {
      const session = await getSessionAccount(req.headers.cookie);
      if (!session.authenticated || !session.user) {
        return res.redirect("/access");
      }

      return res.redirect("/dashboard");
    } catch (error) {
      next(error);
    }
  });

  router.get("/dashboard", async (req, res, next) => {
    try {
      const session = await getSessionAccount(req.headers.cookie);
      if (!session.authenticated || !session.user) {
        return res.redirect("/access");
      }

      const roles = Array.isArray(session.user.roles) ? session.user.roles : [];

      if (!roles.includes("admin")) return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });

      const now = options.now?.() ?? new Date();
      const today = formatInServiceTimezone(now).slice(0, 10);
      const weekDates = calendarDates("week", today);
      const [weekEvents, nearestBookings] = await Promise.all([
        listBookingCalendarEvents({ kind: "all" }, weekDates[0], weekDates[weekDates.length - 1]),
        listNextLiveBookings(now, 10)
      ]);

      return res.render("pages/dashboard", {
        title: "Admin Dashboard",
        appTitle: options.appTitle,
        email: session.user.email,
        moduleLinks: availableWorkspaceModules(roles).filter((module) => module.href !== "/dashboard"),
        weekDays: buildCalendarDays("week", today, weekEvents, today),
        nearestBookings,
        formatEuropeanDateTime,
        shortcutLinks: dashboardShortcutLinks
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/administration", async (req, res, next) => {
    try {
      const session = await getSessionAccount(req.headers.cookie);
      if (!session.authenticated || !session.user) {
        return res.redirect("/access");
      }

      const roles = Array.isArray(session.user.roles) ? session.user.roles : [];

      if (!roles.includes("admin")) return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });

      return res.render("pages/administration", {
        title: "Administration",
        appTitle: options.appTitle,
        email: session.user.email,
        operationalMenuRows
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
