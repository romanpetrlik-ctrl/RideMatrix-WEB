import express, { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import {
  handleStripeWebhookEvent,
  verifyStripeWebhookSignature
} from "../services/stripe-bookings";
import { getStripeWebhookSecrets } from "../services/stripe-settings";
import {
  handleGoCardlessWebhookEvents,
  verifyGoCardlessWebhookSignature,
  type GoCardlessEvent
} from "../services/gocardless-bookings";

export function createBookingPaymentsRouter(options: { appTitle?: string } = {}): Router {
  const router = Router();

  router.post(
    "/webhooks/stripe",
    express.raw({ type: "application/json", limit: "1mb" }),
    async (req: Request, res: Response, next: NextFunction) => {
      if (!Buffer.isBuffer(req.body)) return res.status(400).send("Invalid webhook payload.");
      let webhookSecrets: string[];
      try {
        webhookSecrets = await getStripeWebhookSecrets();
      } catch {
        return res.status(400).send("Stripe webhook is not configured.");
      }
      if (!webhookSecrets.some((secret) => verifyStripeWebhookSignature(req.body, req.header("stripe-signature"), secret))) {
        return res.status(400).send("Invalid webhook signature.");
      }
      let event: unknown;
      try {
        event = JSON.parse(req.body.toString("utf8"));
      } catch {
        return res.status(400).send("Invalid webhook JSON.");
      }
      try {
        await handleStripeWebhookEvent(event as {
          id: string;
          type: string;
          data?: {
            object?: {
              id: string;
              payment_status?: string;
              amount_total?: number | null;
              currency?: string | null;
              metadata?: Record<string, string>;
            };
          };
        });
        return res.status(200).json({ received: true });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.post(
    "/webhooks/gocardless",
    express.raw({ type: "application/json", limit: "1mb" }),
    async (req: Request, res: Response, next: NextFunction) => {
      if (!Buffer.isBuffer(req.body)) return res.status(400).send("Invalid webhook payload.");
      if (!verifyGoCardlessWebhookSignature(req.body, req.header("webhook-signature"), process.env.GOCARDLESS_WEBHOOK_SECRET)) {
        return res.status(400).send("Invalid webhook signature.");
      }
      let body: { events?: GoCardlessEvent[] };
      try {
        body = JSON.parse(req.body.toString("utf8"));
      } catch {
        return res.status(400).send("Invalid webhook JSON.");
      }
      try {
        await handleGoCardlessWebhookEvents(Array.isArray(body.events) ? body.events : []);
        return res.status(200).json({ received: true });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.get("/payment/return", (req, res) => {
    const cancelled = req.query.result === "cancelled";
    return res.status(200).render("pages/payment-return", {
      title: cancelled ? "Payment not completed" : "Payment received",
      appTitle: options.appTitle ?? process.env.APP_TITLE ?? "RideMatrix",
      cancelled
    });
  });

  return router;
}
