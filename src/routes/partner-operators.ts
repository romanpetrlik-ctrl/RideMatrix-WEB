import { Router, type NextFunction, type Request, type Response } from "express";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  createPartnerOperator,
  invitePartnerUser,
  listPartnerOperators,
  PartnerOperatorError,
  setPartnerOperatorActive,
  updatePartnerOperator,
  type PartnerActor,
  type PartnerOperatorInput
} from "../services/partner-operators";

type Options = {
  appTitle: string;
  loadSession?: (cookieHeader: string | undefined) => Promise<SessionAccount>;
  listPartners?: typeof listPartnerOperators;
  createPartner?: typeof createPartnerOperator;
  updatePartner?: typeof updatePartnerOperator;
  setActive?: typeof setPartnerOperatorActive;
  invitePartner?: typeof invitePartnerUser;
};

const BASE_PATH = "/settings/partners";
const NOTICES = [
  "created", "updated", "activated", "deactivated", "user-invited",
  "invalid-name", "invalid-licence", "invalid-phone", "invalid-email",
  "not-found", "inactive", "user-already-linked", "user-has-internal-role"
];

function readInput(body: unknown): PartnerOperatorInput {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const field = (name: string) => typeof source[name] === "string" ? String(source[name]) : "";
  return {
    name: field("name"),
    licenceNumber: field("licenceNumber"),
    contactPhone: field("contactPhone"),
    contactEmail: field("contactEmail")
  };
}

export function createPartnerOperatorsRouter(options: Options): Router {
  const router = Router();
  router.use(BASE_PATH, noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const listPartners = options.listPartners ?? listPartnerOperators;
  const createPartner = options.createPartner ?? createPartnerOperator;
  const updatePartner = options.updatePartner ?? updatePartnerOperator;
  const setActive = options.setActive ?? setPartnerOperatorActive;
  const invitePartner = options.invitePartner ?? invitePartnerUser;
  const csrf = requireCsrfToken({ appTitle: options.appTitle });

  const requireSuperuser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.partnerActor = { accountId: session.user.id } satisfies PartnerActor;
      res.locals.partnerUserEmail = session.user.email;
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const actorOf = (res: Response) => res.locals.partnerActor as PartnerActor;

  const redirectWithNotice = (res: Response, notice: string) =>
    res.redirect(303, `${BASE_PATH}?notice=${encodeURIComponent(notice)}`);

  /** Maps service errors to a notice; any other error is passed on as a server error. */
  const handle = (res: Response, next: NextFunction, error: unknown) => {
    if (error instanceof PartnerOperatorError) return redirectWithNotice(res, error.code);
    return next(error);
  };

  router.get(BASE_PATH, requireSuperuser, async (req, res, next) => {
    try {
      const notice = NOTICES.includes(String(req.query.notice)) ? String(req.query.notice) : "";
      return res.render("pages/partner-operators", {
        title: "Partners",
        appTitle: options.appTitle,
        email: res.locals.partnerUserEmail as string,
        partners: await listPartners(),
        notice
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(BASE_PATH, requireSuperuser, csrf, async (req, res, next) => {
    try {
      await createPartner(readInput(req.body), actorOf(res));
      return redirectWithNotice(res, "created");
    } catch (error) {
      return handle(res, next, error);
    }
  });

  router.post(`${BASE_PATH}/:partnerId`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      await updatePartner(String(req.params.partnerId), readInput(req.body), actorOf(res));
      return redirectWithNotice(res, "updated");
    } catch (error) {
      return handle(res, next, error);
    }
  });

  router.post(`${BASE_PATH}/:partnerId/active`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const active = req.body?.active === "yes";
      await setActive(String(req.params.partnerId), active, actorOf(res));
      return redirectWithNotice(res, active ? "activated" : "deactivated");
    } catch (error) {
      return handle(res, next, error);
    }
  });

  router.post(`${BASE_PATH}/:partnerId/users`, requireSuperuser, csrf, async (req, res, next) => {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email : "";
      await invitePartner(String(req.params.partnerId), email, actorOf(res));
      return redirectWithNotice(res, "user-invited");
    } catch (error) {
      return handle(res, next, error);
    }
  });

  return router;
}
