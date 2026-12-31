import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  findAggregatorBookingByReference,
  getAggregator,
  getAggregatorBusiness,
  listAggregators,
  type AggregatorRecord
} from "../services/aggregators";
import { getEnabledBookingPaymentMethods } from "../services/booking-payment-method-settings";
import {
  createNewBooking,
  defaultNewBookingDependencies,
  getBookingManagerCandidate,
  quoteNewBooking,
  validateNewBooking,
  BookingPriceChangedError,
  type BookingActor,
  type NewBookingDependencies
} from "../services/new-bookings";
import {
  buildOtsBookingDraft,
  mapOtsVehicleClass,
  OtsSummaryError,
  parseOtsSummary,
  previewValuesFromSummary,
  readPreviewValues,
  validatePreviewValues,
  OTS_SUMMARY_MAX_LENGTH,
  type OtsPreviewValues,
  type OtsValueError
} from "../services/ots-booking-import";

export type OtsBookingImportRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  dependencies?: Partial<NewBookingDependencies>;
  listAggregators?: typeof listAggregators;
  getAggregator?: typeof getAggregator;
  getAggregatorBusiness?: typeof getAggregatorBusiness;
  findDuplicate?: typeof findAggregatorBookingByReference;
  getManager?: typeof getBookingManagerCandidate;
  createBooking?: typeof createNewBooking;
  listEnabledPaymentMethods?: typeof getEnabledBookingPaymentMethods;
};

const BASE = "/bookings/aggregator";

export function createOtsBookingImportRouter(options: OtsBookingImportRouterOptions): Router {
  const router = Router();
  router.use(BASE, noStoreProtectedResponse, (_req, res, next) => {
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  const loadSession = options.loadSession ?? getSessionAccount;
  const dependencies: NewBookingDependencies = { ...defaultNewBookingDependencies, ...options.dependencies };
  const list = options.listAggregators ?? listAggregators;
  const load = options.getAggregator ?? getAggregator;
  const loadBusiness = options.getAggregatorBusiness ?? getAggregatorBusiness;
  const findDuplicate = options.findDuplicate ?? findAggregatorBookingByReference;
  const getManager = options.getManager ?? getBookingManagerCandidate;
  const saveBooking = options.createBooking ?? createNewBooking;
  const listEnabledPaymentMethods = options.listEnabledPaymentMethods ?? getEnabledBookingPaymentMethods;
  const csrfGuard = requireCsrfToken({ appTitle: options.appTitle });
  const submitRateLimit = rateLimit({ windowMs: 15 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });

  const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) {
        return req.method === "GET" ? res.redirect("/access") : res.status(401).json({ error: "Sign in again to continue." });
      }
      if (!Array.isArray(session.user.roles) || !session.user.roles.includes("admin")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.otsImportActor = { accountId: session.user.id, email: session.user.email } satisfies BookingActor;
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const actorOf = (res: Response) => res.locals.otsImportActor as BookingActor;

  const loadActiveAggregator = async (req: Request, res: Response): Promise<AggregatorRecord | null> => {
    const aggregator = await load(String(req.params.aggregatorId));
    if (!aggregator || !aggregator.active) {
      res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      return null;
    }
    return aggregator;
  };

  const render = (res: Response, status: number, view: string, extras: Record<string, unknown>) =>
    res.status(status).render(view, {
      title: "TOS Booking",
      appTitle: options.appTitle,
      email: actorOf(res).email,
      error: "",
      duplicate: null,
      errors: [] as OtsValueError[],
      ...extras
    });

  const renderPaste = (res: Response, status: number, aggregator: AggregatorRecord, extras: Record<string, unknown> = {}) =>
    render(res, status, "pages/bookings/ots-import", { aggregator, maxLength: OTS_SUMMARY_MAX_LENGTH, ...extras });

  const renderPreview = async (
    res: Response, status: number, aggregator: AggregatorRecord, values: OtsPreviewValues, extras: Record<string, unknown> = {}
  ) => {
    const reference = await dependencies.loadReferenceData();
    return render(res, status, "pages/bookings/ots-preview", {
      aggregator,
      values,
      vehicleClasses: reference.vehicleClasses,
      ...extras
    });
  };

  router.get(BASE, requireAdmin, async (_req, res, next) => {
    try {
      const aggregators = await list(true);
      if (aggregators.length === 1) return res.redirect(`${BASE}/${encodeURIComponent(aggregators[0].id)}/import`);
      return render(res, 200, "pages/bookings/aggregator-select", { aggregators });
    } catch (error) {
      return next(error);
    }
  });

  router.get(`${BASE}/:aggregatorId`, requireAdmin, (req, res) => res.redirect(`${BASE}/${encodeURIComponent(String(req.params.aggregatorId))}/import`));

  router.get(`${BASE}/:aggregatorId/import`, requireAdmin, async (req, res, next) => {
    try {
      const aggregator = await loadActiveAggregator(req, res);
      if (aggregator) return renderPaste(res, 200, aggregator);
      return undefined;
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE}/:aggregatorId/preview`, requireAdmin, submitRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const aggregator = await loadActiveAggregator(req, res);
      if (!aggregator) return undefined;
      const text = typeof req.body?.summary === "string" ? req.body.summary : "";
      let values: OtsPreviewValues;
      try {
        const summary = parseOtsSummary(text);
        const reference = await dependencies.loadReferenceData();
        values = previewValuesFromSummary(
          summary,
          mapOtsVehicleClass(summary.vehicleText, summary.passengers, reference.vehicleClasses)
        );
      } catch (error) {
        if (error instanceof OtsSummaryError) return renderPaste(res, 422, aggregator, { error: error.message });
        throw error;
      }
      const duplicate = await findDuplicate(aggregator.id, values.externalReference);
      return await renderPreview(res, 200, aggregator, values, { duplicate });
    } catch (error) {
      return next(error);
    }
  });

  router.post(`${BASE}/:aggregatorId/confirm`, requireAdmin, submitRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const aggregator = await loadActiveAggregator(req, res);
      if (!aggregator) return undefined;
      const values = readPreviewValues(req.body);
      const valueErrors = validatePreviewValues(values);
      if (valueErrors.length) return await renderPreview(res, 422, aggregator, values, { errors: valueErrors });
      const duplicate = await findDuplicate(aggregator.id, values.externalReference);
      if (duplicate) return await renderPreview(res, 409, aggregator, values, { duplicate });

      const manager = await getManager(aggregator.customerId);
      if (!manager) return await renderPreview(res, 422, aggregator, values, { error: "The aggregator's customer record is not available." });
      const business = await loadBusiness(aggregator);
      const draft = buildOtsBookingDraft(values, {
        aggregator: { id: aggregator.id, name: aggregator.name, customerId: aggregator.customerId },
        manager,
        business
      });
      const reference = await dependencies.loadReferenceData();
      const { errors, booking } = await validateNewBooking(
        draft, reference, dependencies, getManager, await listEnabledPaymentMethods()
      );
      if (!booking) {
        return await renderPreview(res, 422, aggregator, values, { errors });
      }
      const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
      draft.quotedStatus = quote.status ?? quote.price.status;
      draft.quotedTotal = String((quote.total !== undefined ? quote.total : quote.price.total) ?? "");
      draft.quotedFingerprint = quote.fingerprint;
      try {
        const saved = await saveBooking(booking, quote, draft, actorOf(res), dependencies.now());
        return res.redirect(303, `/bookings/${encodeURIComponent(saved.id)}?notice=created`);
      } catch (error) {
        if ((error as { code?: string })?.code === "23505") {
          const existing = await findDuplicate(aggregator.id, values.externalReference);
          return await renderPreview(res, 409, aggregator, values, { duplicate: existing });
        }
        if (error instanceof BookingPriceChangedError) {
          return await renderPreview(res, 409, aggregator, values, { error: error.message });
        }
        throw error;
      }
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
