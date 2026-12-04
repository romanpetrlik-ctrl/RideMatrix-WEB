import { Router, type Response } from "express";
import { logoutSession } from "../services/api";

export function createExitRouter(): Router {
  const router = Router();

  router.post("/setup/exit", async (req, res) => {
    try {
      const result = await logoutSession(req.headers.cookie);

      for (const cookie of result.setCookie) {
        res.append("Set-Cookie", cookie);
      }

      if (!result.ok) {
        console.warn(`Setup logout API returned HTTP ${result.status}; clearing browser session`);
        clearBrowserSession(res);
      }
    } catch {
      console.warn("Setup logout API request failed; clearing browser session");
      clearBrowserSession(res);
    }

    res.redirect("/access");
  });

  router.post("/exit", async (req, res, next) => {
    try {
      const result = await logoutSession(req.headers.cookie);

      for (const cookie of result.setCookie) {
        res.append("Set-Cookie", cookie);
      }

      if (!result.ok) {
        console.warn(`Logout API returned HTTP ${result.status}; clearing browser session`);
      }
    } catch {
      console.warn("Logout API request failed; clearing browser session");
    }

    // Always drop the browser's session cookies, so a failed API logout cannot leave the previous user signed in.
    clearBrowserSession(res);
    res.redirect("/access");
  });

  router.get("/exit", (_req, res) => {
    res.redirect("/access");
  });

  return router;
}

function clearBrowserSession(res: Response): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";

  for (const cookieName of ["rm_session", "rm_refresh"]) {
    res.append("Set-Cookie", `${cookieName}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`);
  }
}
