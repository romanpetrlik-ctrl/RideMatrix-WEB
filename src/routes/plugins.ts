import { Router, type NextFunction, type Request, type Response } from "express";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { assertActorUserId } from "../services/actor-reference";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  currentOperatorId,
  isModuleEnabled,
  moduleEntitlementStates,
  setModuleEnabled
} from "../modules/entitlements";
import { INTELLIFLIGHT_MODULE_KEY, aeroDataBoxCredentials } from "../modules/intelliflight";
import { PLUGIN_FILTERS, listPluginCards, parsePluginFilter } from "../modules/registry";

const BASE = "/plugins";

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  getOperatorId?: typeof currentOperatorId;
  getEntitlements?: typeof moduleEntitlementStates;
  isEnabled?: typeof isModuleEnabled;
  setEnabled?: typeof setModuleEnabled;
};

export function createPluginsRouter(options: Options): Router {
  const router = Router();
  const loadSession = options.loadSession ?? getSessionAccount;
  const getOperatorId = options.getOperatorId ?? currentOperatorId;
  const getEntitlements = options.getEntitlements ?? moduleEntitlementStates;
  const isEnabled = options.isEnabled ?? isModuleEnabled;
  const setEnabled = options.setEnabled ?? setModuleEnabled;
  router.use(BASE, noStoreProtectedResponse);
  const csrf = requireCsrfToken({ appTitle: options.appTitle });

  const requireSuperuser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.pluginActor = { id: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  router.get(BASE, requireSuperuser, async (req, res, next) => {
    try {
      const actor = res.locals.pluginActor as { email: string };
      const filter = parsePluginFilter(req.query.filter);
      const operatorId = await getOperatorId();
      const entitlements = await getEntitlements(operatorId);
      return res.render("pages/plugins", {
        title: "Plugins",
        appTitle: options.appTitle,
        email: actor.email,
        filter,
        filters: PLUGIN_FILTERS,
        plugins: listPluginCards(entitlements, filter)
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get(`${BASE}/intelliflight`, requireSuperuser, async (req, res, next) => {
    try {
      const actor = res.locals.pluginActor as { email: string };
      const operatorId = await getOperatorId();
      return res.render("pages/plugin-intelliflight", {
        title: "Plugins: IntelliFlight",
        appTitle: options.appTitle,
        email: actor.email,
        intelliFlight: {
          operatorId,
          enabled: await isEnabled(operatorId, INTELLIFLIGHT_MODULE_KEY),
          credentialsConfigured: aeroDataBoxCredentials(process.env) !== null
        }
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE}/intelliflight`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const actor = res.locals.pluginActor as { id: string; email: string };
      const operatorId = await getOperatorId();
      if (!operatorId) return res.redirect(303, `${BASE}/intelliflight`);
      await setEnabled({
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

  return router;
}
