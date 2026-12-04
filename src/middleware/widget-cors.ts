import type { NextFunction, Request, RequestHandler, Response } from "express";

/** Parses BOOKING_WIDGET_ALLOWED_ORIGINS (comma-separated, e.g. https://partner.example). Invalid entries are dropped. */
export function parseWidgetAllowedOrigins(value = process.env.BOOKING_WIDGET_ALLOWED_ORIGINS): string[] {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => {
      try {
        const url = new URL(entry);
        return url.protocol === "https:" && url.pathname === "/" && !url.search && !url.hash;
      } catch {
        return false;
      }
    })
    .map((entry) => new URL(entry).origin);
}

/**
 * Lets the embeddable fare checker call the app from partner sites. Only origins listed in
 * BOOKING_WIDGET_ALLOWED_ORIGINS receive CORS headers; no credentials are allowed.
 */
export function createWidgetCors(allowedOrigins: () => string[] = () => parseWidgetAllowedOrigins()): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins().includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.setHeader("Access-Control-Max-Age", "600");
      res.append("Vary", "Origin");
    }
    if (req.method === "OPTIONS") return res.status(204).end();
    return next();
  };
}
