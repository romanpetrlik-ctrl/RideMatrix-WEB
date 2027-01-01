import { Router, type NextFunction, type Request, type Response } from "express";
import { assertActorUserId } from "../services/actor-reference";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  EMAIL_TEMPLATE_EVENTS,
  EMAIL_TEMPLATE_SAMPLE_VALUES,
  EMAIL_TEMPLATE_VARIABLES,
  getEmailMessagingSettings,
  getEmailTemplate,
  isEmailDeliveryConfigured,
  listEmailTemplates,
  markEmailDeliveryTested,
  renderEmailTemplate,
  renderEmailTemplateText,
  saveEmailMessagingSettings,
  saveEmailTemplate,
  type EmailTemplate
} from "../services/email-templates";
import type { EmailDeliveryMode } from "../services/email-templates";
import {
  EmailTemplateTestConfigurationError,
  sendEmailTemplateTest,
  testEmailDeliveryConnection
} from "../services/booking-delivery";

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader: string | undefined) => Promise<SessionAccount>;
  getSettings?: typeof getEmailMessagingSettings;
  saveSettings?: typeof saveEmailMessagingSettings;
  testConnection?: typeof testEmailDeliveryConnection;
  sendTemplateTest?: typeof sendEmailTemplateTest;
  markTested?: typeof markEmailDeliveryTested;
  listTemplates?: typeof listEmailTemplates;
  getTemplate?: typeof getEmailTemplate;
  saveTemplate?: typeof saveEmailTemplate;
  isDeliveryConfigured?: (mode: EmailDeliveryMode) => boolean;
};

const BASE_PATH = "/settings/messaging/email";
const TEMPLATE_PATH = `${BASE_PATH}/templates`;

export function createEmailSettingsRouter(options: Options): Router {
  const router = Router();
  const loadSession = options.loadSession ?? getSessionAccount;
  const getSettings = options.getSettings ?? getEmailMessagingSettings;
  const saveSettings = options.saveSettings ?? saveEmailMessagingSettings;
  const testConnection = options.testConnection ?? testEmailDeliveryConnection;
  const sendTemplateTest = options.sendTemplateTest ?? sendEmailTemplateTest;
  const markTested = options.markTested ?? markEmailDeliveryTested;
  const listTemplates = options.listTemplates ?? listEmailTemplates;
  const getTemplate = options.getTemplate ?? getEmailTemplate;
  const saveTemplate = options.saveTemplate ?? saveEmailTemplate;
  const isDeliveryConfigured = options.isDeliveryConfigured ?? ((mode) => isEmailDeliveryConfigured(mode));
  router.use(BASE_PATH, noStoreProtectedResponse);
  const csrf = requireCsrfToken({ appTitle: options.appTitle });
  const templateTestRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false
  });

  const requireSuperuser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.emailSettingsActor = { id: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  router.get(BASE_PATH, requireSuperuser, async (req, res, next) => {
    try {
      return res.render("pages/email-messaging-settings", {
        title: "Email",
        appTitle: options.appTitle,
        email: (res.locals.emailSettingsActor as { email: string }).email,
        setting: await getSettings(),
        notice: ["saved", "configuration-required", "test-required", "mode-change-requires-off", "invalid-mode",
          "invalid-smtp", "test-succeeded", "test-failed", "encryption-key-required"]
          .includes(String(req.query.notice)) ? String(req.query.notice) : ""
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(BASE_PATH, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.emailSettingsActor as { id: string; email: string };
    const enabled = req.body?.enabled === "on";
    try {
      const deliveryMode = String(req.body?.deliveryMode ?? "");
      if (deliveryMode !== "ses" && deliveryMode !== "mailpit") {
        return res.redirect(303, `${BASE_PATH}?notice=invalid-mode`);
      }
      const current = await getSettings();
      if (current.enabled && current.deliveryMode !== deliveryMode) {
        return res.redirect(303, `${BASE_PATH}?notice=mode-change-requires-off`);
      }
      const currentConfigured = deliveryMode === "ses"
        ? ("sesConfig" in current ? current.sesConfig.configured : isDeliveryConfigured(deliveryMode))
        : ("mailpitConfig" in current ? current.mailpitConfig.configured : isDeliveryConfigured(deliveryMode));
      const hasSmtpInput = ["sesHost", "sesPort", "sesUsername", "sesPassword", "sesFrom",
        "mailpitHost", "mailpitPort", "mailpitFrom"].some((key) => String(req.body?.[key] ?? "").trim());
      if (enabled && !currentConfigured && !hasSmtpInput) {
        return res.redirect(303, `${BASE_PATH}?notice=configuration-required`);
      }
      await saveSettings({
        enabled,
        deliveryMode,
        sesConfig: {
          host: String(req.body?.sesHost ?? ""),
          port: String(req.body?.sesPort ?? ""),
          username: String(req.body?.sesUsername ?? ""),
          password: String(req.body?.sesPassword ?? ""),
          from: String(req.body?.sesFrom ?? "")
        },
        mailpitConfig: {
          host: String(req.body?.mailpitHost ?? ""),
          port: String(req.body?.mailpitPort ?? ""),
          from: String(req.body?.mailpitFrom ?? "")
        },
        actorId: actor.id,
        actorUserId: assertActorUserId(actor.id)
      });
      return res.redirect(303, `${BASE_PATH}?notice=saved`);
    } catch (error) {
      if (error instanceof TypeError) {
        const notice = error.message.includes("Test the selected SMTP") ? "test-required"
          : error.message.includes("Switch email messaging off") ? "mode-change-requires-off"
            : error.message.includes("SMTP") || error.message.includes("sender") ? "invalid-smtp"
              : "configuration-required";
        return res.redirect(303, `${BASE_PATH}?notice=${notice}`);
      }
      if (error instanceof Error && error.message.startsWith("Set STRIPE_CONFIG_ENCRYPTION_KEY")) {
        return res.redirect(303, `${BASE_PATH}?notice=encryption-key-required`);
      }
      return next(error);
    }
  });

  router.post(`${BASE_PATH}/test`, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.emailSettingsActor as { id: string; email: string };
    const deliveryMode = String(req.body?.deliveryMode ?? "");
    if (deliveryMode !== "ses" && deliveryMode !== "mailpit") {
      return res.redirect(303, `${BASE_PATH}?notice=invalid-mode`);
    }
    let configFingerprint: string;
    try {
      configFingerprint = await testConnection(deliveryMode);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE_PATH}?notice=configuration-required`);
      return res.redirect(303, `${BASE_PATH}?notice=test-failed`);
    }
    try {
      await markTested({ deliveryMode, configFingerprint, actorId: actor.id, actorUserId: assertActorUserId(actor.id) });
      return res.redirect(303, `${BASE_PATH}?notice=test-succeeded`);
    } catch (error) {
      if (error instanceof TypeError) return res.redirect(303, `${BASE_PATH}?notice=test-required`);
      return next(error);
    }
  });

  router.get(TEMPLATE_PATH, requireSuperuser, async (req, res, next) => {
    try {
      return res.render("pages/email-templates", {
        title: "Email templates",
        appTitle: options.appTitle,
        email: (res.locals.emailSettingsActor as { email: string }).email,
        templates: await listTemplates(),
        notice: req.query.notice === "saved" ? "saved" : ""
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get(`${TEMPLATE_PATH}/:eventType`, requireSuperuser, async (req, res, next) => {
    try {
      const template = await getTemplate(String(req.params.eventType));
      if (!template) return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const sampleValues = EMAIL_TEMPLATE_SAMPLE_VALUES;
      return res.render("pages/email-template-edit", {
        title: "Edit email template",
        appTitle: options.appTitle,
        email: (res.locals.emailSettingsActor as { email: string }).email,
        template,
        variables: EMAIL_TEMPLATE_VARIABLES,
        preview: {
          subject: renderEmailTemplate(template.subjectTemplate, sampleValues),
          body: renderEmailTemplateText(template.bodyTemplate, sampleValues)
        },
        notice: ["saved", "test-email-sent", "invalid-recipient", "delivery-not-ready", "test-email-failed"]
          .includes(String(req.query.notice)) ? String(req.query.notice) : "",
        error: ""
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${TEMPLATE_PATH}/:eventType/test-send`, requireSuperuser, csrf, templateTestRateLimit, async (req, res) => {
    const eventType = String(req.params.eventType);
    if (!EMAIL_TEMPLATE_EVENTS.includes(eventType as (typeof EMAIL_TEMPLATE_EVENTS)[number])) {
      return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
    }
    const recipient = String(req.body?.recipient ?? "").trim();
    if (recipient.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      return res.redirect(303, `${TEMPLATE_PATH}/${encodeURIComponent(eventType)}?notice=invalid-recipient`);
    }
    try {
      await sendTemplateTest({ eventType: eventType as (typeof EMAIL_TEMPLATE_EVENTS)[number], recipient });
      return res.redirect(303, `${TEMPLATE_PATH}/${encodeURIComponent(eventType)}?notice=test-email-sent`);
    } catch (error) {
      if (error instanceof EmailTemplateTestConfigurationError) {
        return res.redirect(303, `${TEMPLATE_PATH}/${encodeURIComponent(eventType)}?notice=delivery-not-ready`);
      }
      console.error("Email template test send failed:", error);
      return res.redirect(303, `${TEMPLATE_PATH}/${encodeURIComponent(eventType)}?notice=test-email-failed`);
    }
  });

  router.post(`${TEMPLATE_PATH}/:eventType`, requireSuperuser, csrf, async (req, res, next) => {
    const actor = res.locals.emailSettingsActor as { id: string; email: string };
    const eventType = String(req.params.eventType);
    const input = {
      eventType,
      subjectTemplate: String(req.body?.subjectTemplate ?? ""),
      bodyTemplate: String(req.body?.bodyTemplate ?? ""),
      actorId: actor.id,
      actorUserId: assertActorUserId(actor.id)
    };
    if (!EMAIL_TEMPLATE_EVENTS.includes(eventType as (typeof EMAIL_TEMPLATE_EVENTS)[number])) {
      return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
    }
    try {
      await saveTemplate(input);
      return res.redirect(303, `${TEMPLATE_PATH}/${encodeURIComponent(eventType)}?notice=saved`);
    } catch (error) {
      if (error instanceof TypeError) {
        const template: EmailTemplate = {
          eventType: eventType as EmailTemplate["eventType"],
          subjectTemplate: input.subjectTemplate,
          bodyTemplate: input.bodyTemplate,
          updatedAt: null,
          updatedByLabel: null
        };
        const sampleValues = EMAIL_TEMPLATE_SAMPLE_VALUES;
        return res.status(400).render("pages/email-template-edit", {
          title: "Edit email template",
          appTitle: options.appTitle,
          email: actor.email,
          template,
          variables: EMAIL_TEMPLATE_VARIABLES,
          preview: {
            subject: renderEmailTemplate(template.subjectTemplate, sampleValues),
            body: renderEmailTemplateText(template.bodyTemplate, sampleValues)
          },
          notice: "",
          error: error.message
        });
      }
      return next(error);
    }
  });

  return router;
}
