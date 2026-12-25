import { Router, type NextFunction, type Request, type Response } from "express";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  AUDIT_CATEGORIES,
  AUDIT_CATEGORY_LABELS,
  AUDIT_RETENTION_INTERVAL,
  auditEntriesToText,
  listAuditEntries,
  type AuditCategory,
  type AuditEntry,
  type AuditFilter
} from "../services/audit-log";

export const AUDIT_ALLOWED_ROLES = ["superuser", "admin", "dispatcher"] as const;

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  listEntries?: (filter: AuditFilter) => Promise<AuditEntry[]>;
};

function queryText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseFilter(query: Request["query"]): { category: AuditCategory | null; bookingId: string | null } {
  const category = (AUDIT_CATEGORIES as readonly string[]).includes(queryText(query.category))
    ? queryText(query.category) as AuditCategory
    : null;
  const bookingId = /^[0-9a-f-]{36}$/i.test(queryText(query.bookingId)) ? queryText(query.bookingId) : null;
  return { category, bookingId };
}

export function createAuditLogRouter(options: Options): Router {
  const router = Router();
  const loadSession = options.loadSession ?? getSessionAccount;
  const listEntries = options.listEntries ?? listAuditEntries;

  const requireAuditViewer = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      const roles = Array.isArray(session.user.roles) ? session.user.roles : [];
      if (!roles.some((role) => (AUDIT_ALLOWED_ROLES as readonly string[]).includes(role))) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.auditActor = { email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  router.get("/settings/audits", requireAuditViewer, async (req, res, next) => {
    try {
      const filter = parseFilter(req.query);
      const entries = await listEntries({ category: filter.category, bookingId: filter.bookingId, limit: 300 });
      return res.render("pages/audit-log", {
        title: "Audits",
        appTitle: options.appTitle,
        email: (res.locals.auditActor as { email: string }).email,
        entries,
        filter,
        categories: AUDIT_CATEGORIES.map((value) => ({ value, label: AUDIT_CATEGORY_LABELS[value] })),
        retention: AUDIT_CATEGORIES.map((value) => ({ label: AUDIT_CATEGORY_LABELS[value], interval: AUDIT_RETENTION_INTERVAL[value] }))
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/settings/audits/export.txt", requireAuditViewer, async (req, res, next) => {
    try {
      const filter = parseFilter(req.query);
      const entries = await listEntries({ category: filter.category, bookingId: filter.bookingId, limit: 5000 });
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Disposition", `attachment; filename="ridematrix-audit-${stamp}.txt"`);
      res.type("text/plain; charset=utf-8");
      return res.send(auditEntriesToText(entries));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
