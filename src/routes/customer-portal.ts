import { Router, type Response } from "express";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  CustomerPortalAccessError,
  CustomerPortalProfileValidationError,
  getCustomerPortalAccountForUser,
  getCustomerPortalBookingForUser,
  updateCustomerPortalProfileForUser,
  type CustomerPortalBooking,
  type CustomerPortalProfileInput,
  type CustomerPortalAccount
} from "../services/customer-portal";
import { getOperatorBrandingSettings } from "../services/operator-branding";
import type { OperatorBrandingSettings } from "../services/operator-branding";
import { createBookingConfirmationPdf } from "../services/booking-confirmation-pdf";
import { createPaidBookingReceiptAttachment } from "../services/payment-receipt-pdf";
import type { PaymentReceiptAttachment } from "../services/payment-receipt-pdf";
import { format24HourTime, formatEuropeanDate, formatEuropeanServiceDateTime } from "../services/date-time-format";

type CustomerPortalRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  loadPortalAccount?: (userId: string) => Promise<CustomerPortalAccount | null>;
  loadBooking?: typeof getCustomerPortalBookingForUser;
  updateProfile?: typeof updateCustomerPortalProfileForUser;
  loadBranding?: typeof getOperatorBrandingSettings;
  createConfirmationPdf?: typeof createBookingConfirmationPdf;
  createReceipt?: (bookingId: string) => Promise<PaymentReceiptAttachment>;
};

export function createCustomerPortalRouter(options: CustomerPortalRouterOptions): Router {
  const router = Router();
  router.use(noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const loadPortalAccount = options.loadPortalAccount ?? getCustomerPortalAccountForUser;
  const loadBooking = options.loadBooking ?? getCustomerPortalBookingForUser;
  const updateProfile = options.updateProfile ?? updateCustomerPortalProfileForUser;
  const loadBranding = options.loadBranding ?? getOperatorBrandingSettings;
  const createConfirmationPdf = options.createConfirmationPdf ?? createBookingConfirmationPdf;
  const createReceipt = options.createReceipt ?? createPaidBookingReceiptAttachment;

  async function requireCustomer(cookieHeader: string | undefined, res: Response) {
    const session = await loadSession(cookieHeader);
    if (!session.authenticated || !session.user) {
      res.redirect("/access");
      return null;
    }
    const roles = Array.isArray(session.user.roles) ? session.user.roles : [];
    if (!roles.includes("customer")) {
      res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      return null;
    }
    return session.user;
  }

  function buildChangeRequestHref(email: string | null, customerName: string, booking?: CustomerPortalBooking): string {
    if (!email) return "/helpdesk";
    const subject = booking
      ? `Change request for booking ${booking.reference}`
      : "Request to change a RideMatrix booking";
    const body = [
      "Hello, I would like to request a change to my booking.",
      "",
      `Customer: ${customerName}`,
      ...(booking ? [`Booking reference: ${booking.reference}`] : ["Please add the booking reference."]),
      "Requested change:"
    ].join("\n");
    return `mailto:${encodeURIComponent(email)}?${new URLSearchParams({ subject, body }).toString()}`;
  }

  function profileFormData(input: Partial<CustomerPortalProfileInput> | CustomerPortalAccount) {
    return {
      givenName: String(input.givenName ?? ""),
      surname: String(input.surname ?? ""),
      phone: String(input.phone ?? ""),
      company: String(input.company ?? ""),
      address: String(input.address ?? ""),
      preferredContact: String(input.preferredContact ?? "Unknown")
    };
  }

  router.get("/account/bookings", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const account = await loadPortalAccount(user.id);
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit"
      }).format(new Date());
      const view = req.query.view === "past" || req.query.view === "archived" ? req.query.view : "upcoming";
      const branding: OperatorBrandingSettings | null = await loadBranding();
      const terminalStatuses = new Set(["Completed", "Cancelled", "No Show"]);
      const visibleAccount = account
        ? {
            ...account,
            bookings: account.bookings.filter((booking) => {
              if (view === "archived") return booking.isArchived;
              if (booking.isArchived) return false;
              const isPast = booking.serviceDate.slice(0, 10) < today || terminalStatuses.has(booking.status);
              return view === "past" ? isPast : !isPast;
            })
          }
        : null;
      const changeRequestHref = (booking: CustomerPortalBooking) =>
        buildChangeRequestHref(branding?.contactEmail ?? null, visibleAccount?.name ?? user.email, booking);
      return res.render("pages/account/bookings", {
        title: view === "archived" ? "Archived bookings" : view === "past" ? "Past bookings" : "Upcoming bookings",
        appTitle: options.appTitle,
        email: user.email,
        account: visibleAccount,
        view,
        changeRequestHref,
        formatEuropeanDate,
        format24HourTime,
        formatEuropeanServiceDateTime
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/account/bookings/:bookingId/confirmation.pdf", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const bookingId = String(req.params.bookingId);
      if (!/^[0-9a-f-]{36}$/i.test(bookingId)) {
        return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      const details = await loadBooking(user.id, bookingId);
      if (!details) return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      const branding: OperatorBrandingSettings | null = await loadBranding();
      const pdf = await createConfirmationPdf(details.booking, details.customerName, branding);
      const filename = `booking-${details.booking.reference.replace(/[^A-Za-z0-9-]/g, "-")}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", pdf.length);
      return res.status(200).send(pdf);
    } catch (error) {
      return next(error);
    }
  });

  router.get("/account/bookings/:bookingId/receipt.pdf", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const bookingId = String(req.params.bookingId);
      if (!/^[0-9a-f-]{36}$/i.test(bookingId)) {
        return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      const details = await loadBooking(user.id, bookingId);
      if (!details || details.booking.paymentStatus !== "paid") {
        return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      const receipt = await createReceipt(bookingId);
      res.setHeader("Content-Type", receipt.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${receipt.filename}"`);
      res.setHeader("Content-Length", receipt.content.length);
      return res.status(200).send(receipt.content);
    } catch (error) {
      return next(error);
    }
  });

  router.get("/account/bookings/:bookingId", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const bookingId = String(req.params.bookingId);
      if (!/^[0-9a-f-]{36}$/i.test(bookingId)) {
        return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      const details = await loadBooking(user.id, bookingId);
      if (!details) return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      const branding: OperatorBrandingSettings | null = await loadBranding();
      const changeRequestHref = details.isArchived
        ? null
        : buildChangeRequestHref(branding?.contactEmail ?? null, details.customerName, {
            id: details.booking.id,
            isOperational: true,
            isArchived: false,
            reference: details.booking.reference,
            serviceDate: details.booking.serviceDate,
            serviceTime: details.booking.serviceTime,
            pickup: details.booking.stops.find((stop) => stop.stopType === "pickup")?.label ?? "",
            dropoff: details.booking.stops.find((stop) => stop.stopType === "dropoff")?.label ?? "",
            status: details.booking.status,
            paymentStatus: details.booking.paymentStatus ?? "scheduled"
          });
      return res.render("pages/account/booking-detail", {
        title: `Booking ${details.booking.reference}`,
        appTitle: options.appTitle,
        email: user.email,
        booking: { ...details.booking, isArchived: details.isArchived },
        isArchived: details.isArchived,
        confirmationHref: `/account/bookings/${encodeURIComponent(bookingId)}/confirmation.pdf`,
        changeRequestHref,
        formatEuropeanDate,
        format24HourTime
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/account/profile/edit", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const account = await loadPortalAccount(user.id);
      if (!account) return res.redirect("/account");
      return res.render("pages/account/profile-edit", {
        title: "Edit customer details",
        appTitle: options.appTitle,
        email: user.email,
        account,
        formData: profileFormData(account),
        fieldErrors: {}
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/account/profile/edit", async (req, res, next) => {
    try {
      const user = await requireCustomer(req.headers.cookie, res);
      if (!user) return;
      const account = await loadPortalAccount(user.id);
      if (!account) return res.redirect("/account");
      const formData = profileFormData({
        givenName: typeof req.body?.givenName === "string" ? req.body.givenName : "",
        surname: typeof req.body?.surname === "string" ? req.body.surname : "",
        phone: typeof req.body?.phone === "string" ? req.body.phone : "",
        company: typeof req.body?.company === "string" ? req.body.company : "",
        address: typeof req.body?.address === "string" ? req.body.address : "",
        preferredContact: typeof req.body?.preferredContact === "string" ? req.body.preferredContact : "Unknown"
      });
      try {
        await updateProfile(user.id, formData);
      } catch (error) {
        if (!(error instanceof CustomerPortalProfileValidationError)) throw error;
        return res.status(422).render("pages/account/profile-edit", {
          title: "Edit customer details",
          appTitle: options.appTitle,
          email: user.email,
          account,
          formData,
          fieldErrors: error.fieldErrors
        });
      }
      return res.redirect(303, "/account?notice=profile-updated");
    } catch (error) {
      if (error instanceof CustomerPortalAccessError && error.code === "customer-not-active") {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  });

  return router;
}
