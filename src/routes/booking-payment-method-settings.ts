import { Router, type NextFunction, type Request, type Response } from "express";
import { assertActorUserId } from "../services/actor-reference";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  getBookingPaymentMethodSettings,
  saveBookingPaymentMethodSettings,
  type BookingPaymentMethodSetting
} from "../services/booking-payment-method-settings";
import {
  getActivePaymentProvider,
  setActivePaymentProvider,
  type PaymentProvider
} from "../services/payment-provider";
import { gocardlessConfigured } from "../services/gocardless-bookings";
import { getStripeSettingsSummary } from "../services/stripe-settings";

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader: string | undefined) => Promise<SessionAccount>;
  getSettings?: typeof getBookingPaymentMethodSettings;
  saveSettings?: typeof saveBookingPaymentMethodSettings;
  getProvider?: typeof getActivePaymentProvider;
  setProvider?: typeof setActivePaymentProvider;
  stripeEnabled?: () => Promise<boolean>;
  gocardlessEnabled?: () => boolean;
};

const BASE_PATH = "/settings/payments/methods";

export function createBookingPaymentMethodSettingsRouter(options: Options): Router {
  const router = Router();
  router.use(BASE_PATH, noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const getSettings = options.getSettings ?? getBookingPaymentMethodSettings;
  const saveSettings = options.saveSettings ?? saveBookingPaymentMethodSettings;
  const getProvider = options.getProvider ?? getActivePaymentProvider;
  const setProvider = options.setProvider ?? setActivePaymentProvider;
  const stripeEnabled = options.stripeEnabled ?? (async () => (await getStripeSettingsSummary()).enabled);
  const gocardlessEnabled = options.gocardlessEnabled ?? gocardlessConfigured;
  const csrf = requireCsrfToken({ appTitle: options.appTitle });

  const requireSuperuser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.bookingPaymentSettingsActor = { id: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const renderPage = async (res: Response, settings: BookingPaymentMethodSetting[], notice: string) =>
    res.render("pages/booking-payment-method-settings", {
      title: "Payment methods",
      appTitle: options.appTitle,
      email: (res.locals.bookingPaymentSettingsActor as { email: string }).email,
      settings,
      notice,
      paymentProvider: await getProvider(),
      stripeAvailable: await stripeEnabled(),
      gocardlessAvailable: gocardlessEnabled()
    });

  router.get(BASE_PATH, requireSuperuser, async (req, res, next) => {
    try {
      const notice = ["saved", "invalid", "provider-saved", "provider-invalid"].includes(String(req.query.notice))
        ? String(req.query.notice) : "";
      return renderPage(res, await getSettings(), notice);
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE_PATH}/provider`, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.bookingPaymentSettingsActor as { id: string; email: string };
    const provider = String(req.body?.paymentProvider ?? "");
    if (provider !== "stripe" && provider !== "gocardless") {
      return res.redirect(303, `${BASE_PATH}?notice=provider-invalid`);
    }
    try {
      const available = provider === "gocardless"
        ? gocardlessEnabled()
        : await stripeEnabled();
      if (!available) return res.redirect(303, `${BASE_PATH}?notice=provider-invalid`);
      await setProvider(provider as PaymentProvider, assertActorUserId(actor.id));
      return res.redirect(303, `${BASE_PATH}?notice=provider-saved`);
    } catch (error) {
      return next(error);
    }
  });

  router.post(BASE_PATH, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.bookingPaymentSettingsActor as { id: string; email: string };
    const submitted = req.body?.enabledMethods;
    const enabledMethods = Array.isArray(submitted) ? submitted.map(String) : submitted ? [String(submitted)] : [];
    try {
      await saveSettings({ enabledMethods, actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE_PATH}?notice=saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE_PATH}?notice=invalid`);
      return next(error);
    }
  });

  return router;
}
