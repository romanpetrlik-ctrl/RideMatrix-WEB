import type { RequestHandler } from "express";
import { getSessionAccount } from "../services/api";
import { availableWorkspaceModules } from "../routes/role-sections";

export type SystemStatusBarViewModel = {
  authenticated: boolean;
  currentUserEmail: string | null;
  availableWorkspaceModuleCount: number;
  isAdmin?: boolean;
  hideWorkspaceSwitch: boolean;
  serverMonitorUrl: string | null;
};

/** Returns the Beszel dashboard URL of this server, or null unless it is a valid http(s) URL. */
export function serverMonitorUrlFromEnv(value: string | undefined = process.env.BESZEL_DASHBOARD_URL): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function createSystemStatusBarViewModelMiddleware(): RequestHandler {
  return async (req, res, next) => {
    try {
      const session = await getSessionAccount(req.headers.cookie);
      const authenticated = Boolean(session.authenticated && session.user);
      const roles = authenticated && session.user && Array.isArray(session.user.roles)
        ? session.user.roles
        : [];

      res.locals.systemStatusBar = {
        authenticated,
        currentUserEmail: authenticated && session.user ? session.user.email : null,
        availableWorkspaceModuleCount: availableWorkspaceModules(roles).length,
        isAdmin: roles.includes("admin"),
        hideWorkspaceSwitch: req.path === "/choose-role",
        serverMonitorUrl: serverMonitorUrlFromEnv()
      } satisfies SystemStatusBarViewModel;
      next();
    } catch (error) {
      next(error);
    }
  };
}
