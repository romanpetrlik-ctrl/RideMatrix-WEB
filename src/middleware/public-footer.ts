import path from "node:path";
import type { RequestHandler } from "express";
import { getOperatorBrandingSettings, type OperatorBrandingSettings } from "../services/operator-branding";

export type PublicFooterViewModel = {
  operatorName: string;
  contactEmail: string;
  contactPhone: string;
  websiteUrl: string;
  year: number;
};

export function publicFooterFromBranding(branding: OperatorBrandingSettings | null, year: number): PublicFooterViewModel | null {
  if (!branding) return null;
  return {
    operatorName: branding.operatorName,
    contactEmail: branding.contactEmail,
    contactPhone: branding.contactPhone,
    websiteUrl: branding.websiteUrl,
    year
  };
}

/** Exposes the operator contact details to every page footer. Static assets are skipped so they do not query the database. */
export function createPublicFooterMiddleware(
  loadBranding: typeof getOperatorBrandingSettings = getOperatorBrandingSettings,
  now: () => Date = () => new Date()
): RequestHandler {
  return async (req, res, next) => {
    if (path.extname(req.path)) return next();
    try {
      res.locals.publicFooter = publicFooterFromBranding(await loadBranding(), now().getFullYear());
    } catch {
      res.locals.publicFooter = null;
    }
    next();
  };
}
