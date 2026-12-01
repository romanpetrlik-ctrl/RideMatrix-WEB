import type { NextFunction, Request, Response } from "express";

const RESERVED_APP_HOST = "app.ridematrix.uk";
const LOGIN_HOST = "login.ridematrix.uk";
const BOOKING_HOST = "booking.ridematrix.uk";

function isPublicBookingPath(path: string): boolean {
  return path === "/booking-widget" || path === "/public-booking" || path.startsWith("/public-booking/");
}

function isStaticAssetPath(path: string): boolean {
  return path.startsWith("/css/") || path.startsWith("/js/") || path.startsWith("/images/") ||
    path.startsWith("/fonts/") || path === "/favicon.ico";
}

function isLoginPath(path: string): boolean {
  return ["/access", "/account", "/recovery", "/exit", "/auth/callback"].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}

export function domainRoutingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const hostname = req.hostname.toLowerCase().replace(/\.$/, "");

  if (hostname === RESERVED_APP_HOST) {
    res.status(404).send("Not found");
    return;
  }

  if (req.path === "/" && hostname === LOGIN_HOST) {
    res.redirect(302, "/access");
    return;
  }

  if (req.path === "/" && hostname === BOOKING_HOST) {
    res.redirect(302, "/booking-widget");
    return;
  }

  if (hostname === LOGIN_HOST && isPublicBookingPath(req.path)) {
    res.redirect(308, `https://${BOOKING_HOST}${req.originalUrl}`);
    return;
  }

  if (hostname === BOOKING_HOST) {
    if (isPublicBookingPath(req.path) || isStaticAssetPath(req.path)) {
      next();
      return;
    }

    if (isLoginPath(req.path)) {
      res.redirect(308, `https://${LOGIN_HOST}${req.originalUrl}`);
      return;
    }

    res.status(404).send("Not found");
    return;
  }

  next();
}
