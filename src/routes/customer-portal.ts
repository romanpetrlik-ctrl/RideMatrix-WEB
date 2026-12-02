import { Router } from "express";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  getCustomerPortalAccountForUser,
  type CustomerPortalAccount
} from "../services/customer-portal";

type CustomerPortalRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  loadPortalAccount?: (userId: string) => Promise<CustomerPortalAccount | null>;
};

export function createCustomerPortalRouter(options: CustomerPortalRouterOptions): Router {
  const router = Router();
  router.use(noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const loadPortalAccount = options.loadPortalAccount ?? getCustomerPortalAccountForUser;

  router.get("/account/bookings", async (req, res, next) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");

      const roles = Array.isArray(session.user.roles) ? session.user.roles : [];
      if (!roles.includes("customer")) {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const account = await loadPortalAccount(session.user.id);
      return res.render("pages/account/bookings", {
        title: "My bookings",
        appTitle: options.appTitle,
        email: session.user.email,
        account
      });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
