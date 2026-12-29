import { Router, type NextFunction, type Request, type Response } from "express";
import { assertActorUserId } from "../services/actor-reference";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount } from "../services/api";
import {
  saveOnlineRequestAlertEmail,
  saveGoogleReviewUrl,
  getBookingIntegrationSettings,
  ONLINE_BOOKING_NOTICE_HOURS,
  saveMinimumOnlineNotice
} from "../services/booking-integration-settings";
import { getStripeSettingsSummary } from "../services/stripe-settings";
import { getSmsSettings, saveSmsSettings, sendTestSms } from "../services/firetext-sms";
import { getCompaniesHouseSettings, saveCompaniesHouseApiKey } from "../services/companies-house-settings";
import { BOOKING_LIVE_STATUSES } from "../services/booking-dashboard";
import { getEmailMessagingSettings } from "../services/email-templates";
import {
  getMicrosoftDispatchCalendarSettings,
  saveMicrosoftDispatchCalendarCredentials,
  setMicrosoftDispatchCalendarEnabled,
  testMicrosoftDispatchCalendarConnection,
  type MicrosoftDispatchCalendarSettings
} from "../services/microsoft-dispatch-calendar-settings";
import type { SessionAccount } from "../services/api";
import { currentOperatorId, isModuleEnabled, setModuleEnabled } from "../modules/entitlements";
import { INTELLIFLIGHT_MODULE_KEY, aeroDataBoxCredentials } from "../modules/intelliflight";
import {
  getDriverGoogleCalendarSettings,
  saveDriverGoogleCalendarCredentials,
  setDriverGoogleCalendarEnabled,
  type DriverGoogleCalendarSettings
} from "../services/driver-google-calendar-settings";

const BASE = "/settings/booking-integrations";

// Order is the submenu order. IntelliFlight stays last until it moves to a Plugins menu.
export const BOOKING_INTEGRATION_SECTIONS = [
  { key: "online-booking", label: "Online booking restrictions" },
  { key: "email", label: "Email settings" },
  { key: "reviews", label: "Reviews settings" },
  { key: "new-booking-notifications", label: "New booking notifications" },
  { key: "companies-house", label: "Companies House integration" },
  { key: "sms", label: "SMS settings" },
  { key: "whatsapp", label: "WhatsApp settings" },
  { key: "ms365-calendar", label: "MS365 dispatch calendar settings" },
  { key: "google-driver-calendar", label: "Google calendar for drivers settings" },
  { key: "intelliflight", label: "IntelliFlight" }
] as const;

type BookingIntegrationSection = (typeof BOOKING_INTEGRATION_SECTIONS)[number]["key"];

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  getBookingSettings?: typeof getBookingIntegrationSettings;
  saveMinimumNotice?: typeof saveMinimumOnlineNotice;
  getStripeSummary?: typeof getStripeSettingsSummary;
  getEmailSettings?: typeof getEmailMessagingSettings;
  getDispatchCalendarSettings?: typeof getMicrosoftDispatchCalendarSettings;
  getDriverGoogleSettings?: typeof getDriverGoogleCalendarSettings;
  saveDispatchCalendarCredentials?: typeof saveMicrosoftDispatchCalendarCredentials;
  testDispatchCalendarConnection?: typeof testMicrosoftDispatchCalendarConnection;
  setDispatchCalendarEnabled?: typeof setMicrosoftDispatchCalendarEnabled;
  getSmsSettings?: typeof getSmsSettings;
  getCompaniesHouseSettings?: typeof getCompaniesHouseSettings;
};

function integrationReadiness(
  dispatchCalendar: MicrosoftDispatchCalendarSettings,
  driverGoogle: DriverGoogleCalendarSettings,
  env: NodeJS.ProcessEnv = process.env
) {
  const configured = (names: string[]) => names.every((name) => Boolean(String(env[name] ?? "").trim()));
  const driverCalendarReady = Boolean(String(env.APP_BASE_URL ?? "").trim()) && (
    configured(["M365_TENANT_ID", "M365_DRIVER_CLIENT_ID", "M365_DRIVER_CLIENT_SECRET"]) || driverGoogle.enabled
  );
  return [
    { name: "Stripe payment links", ready: false },
    { name: "Email delivery", ready: false },
    { name: "WhatsApp Business", ready: configured(["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_API_VERSION"]) },
    {
      name: "Microsoft 365 dispatch calendar",
      ready: dispatchCalendar.configured && dispatchCalendar.enabled && dispatchCalendar.tested,
      status: dispatchCalendar.clientSecretSaved && !dispatchCalendar.encryptionAvailable
        ? "Encryption key unavailable"
        : !dispatchCalendar.configured
        ? "Not configured"
        : dispatchCalendar.source === "environment"
          ? dispatchCalendar.enabled ? "Configured from server environment" : "Configured (Off)"
          : !dispatchCalendar.tested
              ? "Connection not tested"
              : dispatchCalendar.enabled
                ? "Enabled"
                : "Configured (Off)"
    },
    { name: "Driver calendar OAuth (Microsoft or Google)", ready: driverCalendarReady }
  ] as Array<{ name: string; ready: boolean; status?: string }>;
}

export function createBookingIntegrationSettingsRouter(options: Options): Router {
  const router = Router();
  const loadSession = options.loadSession ?? getSessionAccount;
  const getBookingSettings = options.getBookingSettings ?? getBookingIntegrationSettings;
  const saveMinimumNotice = options.saveMinimumNotice ?? saveMinimumOnlineNotice;
  const getStripeSummary = options.getStripeSummary ?? getStripeSettingsSummary;
  const getEmailSettings = options.getEmailSettings ?? getEmailMessagingSettings;
  const getDispatchCalendarSettings = options.getDispatchCalendarSettings ?? getMicrosoftDispatchCalendarSettings;
  const getDriverGoogleSettings = options.getDriverGoogleSettings ?? getDriverGoogleCalendarSettings;
  const saveDispatchCalendarCredentials = options.saveDispatchCalendarCredentials ?? saveMicrosoftDispatchCalendarCredentials;
  const testDispatchCalendarConnection = options.testDispatchCalendarConnection ?? testMicrosoftDispatchCalendarConnection;
  const setDispatchCalendarEnabled = options.setDispatchCalendarEnabled ?? setMicrosoftDispatchCalendarEnabled;
  router.use(BASE, noStoreProtectedResponse);
  const csrf = requireCsrfToken({ appTitle: options.appTitle });

  const requireSuperuser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.integrationSettingsActor = { id: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const renderSection = (section: BookingIntegrationSection) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const [dispatchCalendar, driverGoogle, stripe, email] = await Promise.all([
        getDispatchCalendarSettings(),
        getDriverGoogleSettings(),
        getStripeSummary(),
        getEmailSettings()
      ]);
      const integrations = integrationReadiness(dispatchCalendar, driverGoogle);
      const emailReady = email.deliveryConfigured;
      integrations[1].ready = email.enabled && emailReady;
      integrations[1].status = !emailReady ? "Not configured" : email.enabled ? "Configured" : "Configured (Off)";
      const stripeReady = (stripe.mode === "test" ? stripe.testConfigured : stripe.liveConfigured) &&
        stripe.publicUrlConfigured;
      integrations[0].ready = stripe.enabled && stripeReady;
      integrations[0].status = !stripeReady ? "Not configured" : stripe.enabled ? "Configured" : "Configured (Off)";
      const emailStatus = !email.deliveryConfigured
        ? "Not configured"
        : !email.deliveryTested || email.verifiedDeliveryMode !== email.deliveryMode
          ? "Configured, not tested"
          : email.enabled ? "On" : "Configured (Off)";
      let intelliFlight: { operatorId: string | null; enabled: boolean; credentialsConfigured: boolean } | null = null;
      try {
        const operatorId = await currentOperatorId();
        intelliFlight = {
          operatorId,
          enabled: await isModuleEnabled(operatorId, INTELLIFLIGHT_MODULE_KEY),
          credentialsConfigured: aeroDataBoxCredentials(process.env) !== null
        };
      } catch (error) {
        console.error("[intelliflight] Could not load module settings:", error);
      }
      return res.render("pages/booking-integrations-settings", {
        intelliFlight,
        sms: await (options.getSmsSettings ?? getSmsSettings)(),
        companiesHouse: await (options.getCompaniesHouseSettings ?? getCompaniesHouseSettings)(),
        smsStatuses: BOOKING_LIVE_STATUSES,
        title: `Booking integrations: ${BOOKING_INTEGRATION_SECTIONS.find((entry) => entry.key === section)?.label}`,
        section,
        sections: BOOKING_INTEGRATION_SECTIONS,
        appTitle: options.appTitle,
        email: actor.email,
        emailStatus,
        whatsappReady: integrations.find((integration) => integration.name === "WhatsApp Business")?.ready ?? false,
        settings: await getBookingSettings(),
        noticeHours: ONLINE_BOOKING_NOTICE_HOURS,
        dispatchCalendar,
        driverGoogle,
        appBaseUrl: String(process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, ""),
        integrations,
        notice: [
          "saved", "invalid", "calendar-saved", "calendar-invalid", "calendar-tested",
          "calendar-test-failed", "calendar-not-ready", "calendar-enabled",
          "calendar-disabled", "calendar-test-required", "companies-house-saved", "companies-house-invalid", "companies-house-encryption-key-required", "sms-saved", "sms-invalid", "sms-test-sent", "sms-test-failed", "sms-encryption-key-required", "review-saved", "review-invalid", "alert-saved", "alert-invalid", "calendar-encryption-key-required",
          "driver-google-saved", "driver-google-invalid", "driver-google-enabled",
          "driver-google-disabled", "driver-google-not-ready", "driver-google-encryption-key-required"
        ].includes(String(req.query.notice)) ? String(req.query.notice) : ""
      });
    } catch (error) {
      return next(error);
    }
  };

  router.get(BASE, requireSuperuser, (_req, res) => res.redirect(302, `${BASE}/${BOOKING_INTEGRATION_SECTIONS[0].key}`));
  for (const entry of BOOKING_INTEGRATION_SECTIONS) {
    router.get(`${BASE}/${entry.key}`, requireSuperuser, renderSection(entry.key));
  }

  router.post([BASE, `${BASE}/online-booking`], requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const hours = Number(req.body?.minimumOnlineNoticeHours);
      if (!ONLINE_BOOKING_NOTICE_HOURS.includes(hours as (typeof ONLINE_BOOKING_NOTICE_HOURS)[number])) {
        return res.redirect(303, `${BASE}/online-booking?notice=invalid`);
      }
      await saveMinimumNotice({ hours, actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE}/online-booking?notice=saved`);
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE}/intelliflight`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const operatorId = await currentOperatorId();
      if (!operatorId) return res.redirect(303, `${BASE}/intelliflight?notice=invalid`);
      await setModuleEnabled({
        operatorId,
        moduleKey: INTELLIFLIGHT_MODULE_KEY,
        enabled: req.body?.enabled === "yes",
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/intelliflight`);
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE}/companies-house`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      await saveCompaniesHouseApiKey({
        apiKey: typeof req.body?.companiesHouseApiKey === "string" ? req.body.companiesHouseApiKey : "",
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/companies-house?notice=companies-house-saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/companies-house?notice=companies-house-invalid`);
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE}/companies-house?notice=companies-house-encryption-key-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/sms`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const body = (req.body ?? {}) as Record<string, unknown>;
      const statuses = BOOKING_LIVE_STATUSES.map((status, index) => ({
        status,
        enabled: body[`smsEnabled_${index}`] === "yes",
        template: typeof body[`smsTemplate_${index}`] === "string" ? String(body[`smsTemplate_${index}`]) : ""
      }));
      await saveSmsSettings({
        enabled: body.smsEnabled === "yes",
        sender: typeof body.smsSender === "string" ? body.smsSender : "",
        apiKey: typeof body.smsApiKey === "string" ? body.smsApiKey : "",
        statuses,
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/sms?notice=sms-saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/sms?notice=sms-invalid`);
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE}/sms?notice=sms-encryption-key-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/sms/test`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      await sendTestSms(typeof req.body?.testNumber === "string" ? req.body.testNumber : "");
      return res.redirect(303, `${BASE}/sms?notice=sms-test-sent`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/sms?notice=sms-invalid`);
      return res.redirect(303, `${BASE}/sms?notice=sms-test-failed`);
    }
  });

  router.post(`${BASE}/google-review`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      await saveGoogleReviewUrl({
        url: typeof req.body?.googleReviewUrl === "string" ? req.body.googleReviewUrl : "",
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/reviews?notice=review-saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/reviews?notice=review-invalid`);
      return next(error);
    }
  });

  router.post(`${BASE}/online-alert`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      await saveOnlineRequestAlertEmail({
        email: typeof req.body?.onlineRequestAlertEmail === "string" ? req.body.onlineRequestAlertEmail : "",
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/new-booking-notifications?notice=alert-saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/new-booking-notifications?notice=alert-invalid`);
      return next(error);
    }
  });

  router.post(`${BASE}/calendar/credentials`, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.integrationSettingsActor as { id: string; email: string };
    try {
      await saveDispatchCalendarCredentials({
        tenantId: String(req.body?.tenantId ?? ""),
        clientId: String(req.body?.clientId ?? ""),
        clientSecret: String(req.body?.clientSecret ?? ""),
        calendarUser: String(req.body?.calendarUser ?? ""),
        calendarId: String(req.body?.calendarId ?? ""),
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-saved`);
    } catch (error) {
      if (error instanceof TypeError) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-invalid`);
      }
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-encryption-key-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/calendar/test`, requireSuperuser, csrf, async (_req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      await testDispatchCalendarConnection({ actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-tested`);
    } catch (error) {
      if (error instanceof TypeError) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-not-ready`);
      }
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-encryption-key-required`);
      }
      if (error instanceof Error && error.message.startsWith("Microsoft")) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-test-failed`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/calendar/switch`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const enabled = req.body?.enabled === "on";
      await setDispatchCalendarEnabled({ enabled, actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE}/ms365-calendar?notice=${enabled ? "calendar-enabled" : "calendar-disabled"}`);
    } catch (error) {
      if (error instanceof TypeError) {
        return res.redirect(303, `${BASE}/ms365-calendar?notice=calendar-test-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/driver-google/credentials`, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.integrationSettingsActor as { id: string; email: string };
    try {
      await saveDriverGoogleCalendarCredentials({
        clientId: String(req.body?.clientId ?? ""),
        clientSecret: String(req.body?.clientSecret ?? ""),
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE}/google-driver-calendar?notice=driver-google-saved`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/google-driver-calendar?notice=driver-google-invalid`);
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE}/google-driver-calendar?notice=driver-google-encryption-key-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE}/driver-google/switch`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.integrationSettingsActor as { id: string; email: string };
      const enabled = req.body?.enabled === "on";
      await setDriverGoogleCalendarEnabled({ enabled, actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE}/google-driver-calendar?notice=${enabled ? "driver-google-enabled" : "driver-google-disabled"}`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE}/google-driver-calendar?notice=driver-google-not-ready`);
      return next(error);
    }
  });

  return router;
}
