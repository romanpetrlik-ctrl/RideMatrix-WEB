import { Router, type NextFunction, type Request, type Response } from "express";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import { readMapConfiguration } from "../services/maps";
import { validateBusinessCustomer } from "../services/business-customers";
import { createAggregator, listAggregators } from "../services/aggregators";

export type AggregatorsRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  listAggregators?: typeof listAggregators;
  createAggregator?: typeof createAggregator;
};

const BASE_PATH = "/settings/aggregators";

export function createAggregatorsRouter(options: AggregatorsRouterOptions): Router {
  const router = Router();
  router.use(BASE_PATH, noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const list = options.listAggregators ?? listAggregators;
  const create = options.createAggregator ?? createAggregator;
  const csrf = requireCsrfToken({ appTitle: options.appTitle });

  const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) {
        return req.method === "GET" ? res.redirect("/access") : res.status(401).json({ error: "Sign in again to continue." });
      }
      if (!Array.isArray(session.user.roles) || !session.user.roles.includes("admin")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.aggregatorActor = { accountId: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const renderForm = (res: Response, status: number, formData: Record<string, string>, fieldErrors: { field: string; message: string }[]) => {
    const configuration = readMapConfiguration();
    return res.status(status).render("pages/aggregator-new", {
      title: "New OTS / aggregator",
      appTitle: options.appTitle,
      email: res.locals.aggregatorActor.email,
      formData,
      errors: fieldErrors.map((error) => error.message),
      fieldErrors,
      mapBrowserApiKey: configuration.browserApiKey,
      mapId: configuration.mapId
    });
  };

  router.get(BASE_PATH, requireAdmin, async (req, res, next) => {
    try {
      return res.render("pages/aggregators", {
        title: "OTS / Aggregators",
        appTitle: options.appTitle,
        email: res.locals.aggregatorActor.email,
        aggregators: await list(),
        created: req.query.notice === "created"
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get(`${BASE_PATH}/new`, requireAdmin, (_req, res) => renderForm(res, 200, { bookingAuthRequired: "no" }, []));

  router.post(`${BASE_PATH}/new`, requireAdmin, csrf, async (req, res, next) => {
    try {
      // Aggregator bookings are never sent for booking authorisation.
      const body = { ...(req.body ?? {}), bookingAuthRequired: "no", bookingAuthChannel: "" };
      const validation = validateBusinessCustomer(body);
      if (validation.errors.length || !validation.input) {
        return renderForm(res, 400, validation.data, validation.fieldErrors);
      }
      await create(validation.input, (res.locals.aggregatorActor as { accountId: string }).accountId);
      return res.redirect(303, `${BASE_PATH}?notice=created`);
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
