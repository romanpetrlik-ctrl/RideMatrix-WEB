import { Router } from "express";
import { getOperatorBrandingSettings, type OperatorBrandingSettings } from "../services/operator-branding";

type PublicHubOptions = {
  appTitle: string;
  loadBranding?: typeof getOperatorBrandingSettings;
};

export function createPublicHubRouter(options: PublicHubOptions): Router {
  const router = Router();
  const loadBranding = options.loadBranding ?? getOperatorBrandingSettings;

  router.get("/", (_req, res) => {
    res.render("pages/public-hub", {
      title: "Welcome",
      appTitle: options.appTitle
    });
  });

  router.get("/helpdesk", async (_req, res, next) => {
    try {
      const branding: OperatorBrandingSettings | null = await loadBranding();
      return res.render("pages/helpdesk", {
        title: "Helpdesk",
        appTitle: options.appTitle,
        branding
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/main-website", (_req, res) => {
    res.status(200).render("pages/main-website-coming-soon", {
      title: "Main website",
      appTitle: options.appTitle
    });
  });

  return router;
}
