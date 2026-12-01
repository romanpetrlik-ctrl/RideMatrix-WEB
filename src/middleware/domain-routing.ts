import type { NextFunction, Request, Response } from "express";

const APP_HOST = "app.ridematrix.uk";
const LEGACY_HOSTS = new Set([
  "login.ridematrix.uk",
  "booking.ridematrix.uk",
  "bookings.ridematrix.uk"
]);

function canonicalPath(hostname: string, pathname: string): string {
  if (pathname === "/" && hostname !== "login.ridematrix.uk") {
    return "/booking";
  }
  if ([ "/", "/access", "/login" ].includes(pathname)) {
    return "/login";
  }
  if (pathname === "/booking-widget") {
    return "/booking";
  }
  return pathname;
}

export function domainRoutingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const hostname = req.hostname.toLowerCase().replace(/\.$/, "");
  if (!LEGACY_HOSTS.has(hostname)) {
    next();
    return;
  }

  const url = new URL(req.originalUrl, `https://${hostname}`);
  url.pathname = canonicalPath(hostname, url.pathname);
  res.redirect(308, `https://${APP_HOST}${url.pathname}${url.search}`);
}
