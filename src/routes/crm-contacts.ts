import { Router } from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { actorUserId } from "../services/actor-reference";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  importCrmContacts,
  listCrmContacts,
  sendCrmCampaign,
  transferCrmContact,
  unsubscribeCrmContact,
  type ContactImportSummary
} from "../services/crm-contacts";

export type CrmContactsRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
};

async function requireAdmin(cookieHeader: string | undefined, loadSession: NonNullable<CrmContactsRouterOptions["loadSession"]>) {
  const session = await loadSession(cookieHeader);
  if (!session.authenticated || !session.user) throw new Error("unauthenticated");
  if (!(Array.isArray(session.user.roles) ? session.user.roles : []).includes("admin")) throw new Error("forbidden");
  return { id: session.user.id, email: session.user.email };
}

const CONTACT_NOTICES: Record<string, string> = {
  "transferred": "Contact transferred to a registered customer.",
  "transferred-existing": "Contact linked to the existing active customer with the same e-mail. No duplicate was created.",
  "already-transferred": "This contact was already transferred.",
  "unsubscribed": "This contact has unsubscribed and cannot become a customer.",
  "not-found": "Contact not found.",
  "campaign-invalid": "Enter a subject and a message (up to 10,000 characters).",
  "campaign-no-recipients": "Select at least one active contact.",
  "campaign-too-many": "A campaign can reach at most 500 contacts. Select fewer contacts.",
  "campaign-mail-not-configured": "E-mail delivery is not configured. Set it up in Settings → Messaging → Email.",
  "campaign-base-url-missing": "APP_BASE_URL is not set, so unsubscribe links cannot be built. Contact system support.",
  "campaign-failed": "The campaign could not be sent. Nothing was sent; try again."
};

export function createCrmContactsRouter(options: CrmContactsRouterOptions): Router {
  const router = Router();
  router.use(noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
  const importCsrfGuard = requireCsrfToken({ appTitle: options.appTitle });
  const campaignRateLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });

  function renderPage(res: import("express").Response, input: {
    email: string;
    search: string;
    notice: string;
    message?: string;
    summary: (ContactImportSummary & { missingColumns: string[] }) | null;
    status?: number;
  }) {
    return listCrmContacts(input.search).then((contacts) => res.status(input.status ?? 200).render("pages/crm/contacts", {
      title: "CRM contacts",
      appTitle: options.appTitle,
      email: input.email,
      contacts,
      search: input.search,
      notice: input.notice ? CONTACT_NOTICES[input.notice] ?? "" : "",
      message: input.message ?? "",
      summary: input.summary
    }));
  }

  router.get("/crm/contacts", async (req, res, next) => {
    try {
      const admin = await requireAdmin(req.headers.cookie, loadSession);
      const search = typeof req.query.search === "string" ? req.query.search : "";
      const notice = typeof req.query.notice === "string" ? req.query.notice : "";
      const campaign = typeof req.query.sent === "string"
        ? `Campaign sent: ${Number(req.query.sent) || 0} delivered, ${Number(req.query.failed) || 0} failed, ${Number(req.query.skipped) || 0} skipped (unsubscribed or transferred).`
        : "";
      return await renderPage(res, { email: admin.email, search, notice, message: campaign, summary: null });
    } catch (error) {
      return handleError(error, res, next, options.appTitle);
    }
  });

  router.post("/crm/contacts/import", upload.single("contactsCsv"), importCsrfGuard, async (req, res, next) => {
    try {
      const admin = await requireAdmin(req.headers.cookie, loadSession);
      const file = req.file;
      if (!file || file.size === 0) {
        return await renderPage(res, {
          email: admin.email, search: "", notice: "", status: 400,
          summary: { imported: 0, duplicates: 0, invalid: 0, problems: ["Upload a non-empty CSV file."], missingColumns: [] }
        });
      }
      const summary = await importCrmContacts({
        csvContent: file.buffer.toString("utf-8"),
        filename: file.originalname,
        actorUserId: actorUserId(admin)
      });
      return await renderPage(res, {
        email: admin.email, search: "", notice: "", summary, status: summary.missingColumns.length ? 400 : 200
      });
    } catch (error) {
      return handleError(error, res, next, options.appTitle);
    }
  });

  router.post("/crm/contacts/:contactId/transfer", async (req, res, next) => {
    try {
      const admin = await requireAdmin(req.headers.cookie, loadSession);
      const contactId = String(req.params.contactId);
      const result = await transferCrmContact({ contactId, actorUserId: actorUserId(admin) });
      const notice = result.status === "transferred"
        ? (result.reusedExisting ? "transferred-existing" : "transferred")
        : result.status;
      return res.redirect(303, `/crm/contacts?notice=${encodeURIComponent(notice)}`);
    } catch (error) {
      return handleError(error, res, next, options.appTitle);
    }
  });

  router.post("/crm/campaigns", campaignRateLimit, async (req, res, next) => {
    try {
      const admin = await requireAdmin(req.headers.cookie, loadSession);
      const contactIds = Array.isArray(req.body?.contactIds)
        ? req.body.contactIds.filter((value: unknown): value is string => typeof value === "string")
        : typeof req.body?.contactIds === "string" ? [req.body.contactIds] : [];
      const result = await sendCrmCampaign({
        subject: typeof req.body?.subject === "string" ? req.body.subject : "",
        body: typeof req.body?.body === "string" ? req.body.body : "",
        contactIds,
        actorUserId: actorUserId(admin)
      });
      if (result.status !== "sent") {
        const map: Record<string, string> = {
          "invalid-message": "campaign-invalid",
          "no-recipients": "campaign-no-recipients",
          "too-many-recipients": "campaign-too-many",
          "mail-not-configured": "campaign-mail-not-configured",
          "base-url-missing": "campaign-base-url-missing"
        };
        return res.redirect(303, `/crm/contacts?notice=${map[result.status] ?? "campaign-failed"}`);
      }
      return res.redirect(303, `/crm/contacts?campaign=${encodeURIComponent(result.campaignId)}&sent=${result.sent}&failed=${result.failed}&skipped=${result.skipped}`);
    } catch (error) {
      return handleError(error, res, next, options.appTitle);
    }
  });

  /** Public unsubscribe link from a campaign e-mail. It needs no session and only the random token. */
  router.get("/crm/unsubscribe/:token", async (req, res, next) => {
    try {
      const known = await unsubscribeCrmContact(String(req.params.token));
      return res.status(known ? 200 : 404).render("pages/crm/unsubscribed", {
        title: "Unsubscribed",
        appTitle: options.appTitle,
        known
      });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

function handleError(error: unknown, res: import("express").Response, next: (error?: unknown) => void, appTitle: string) {
  if (error instanceof Error && error.message === "unauthenticated") return res.redirect("/access");
  if (error instanceof Error && error.message === "forbidden") {
    return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle });
  }
  return next(error);
}
