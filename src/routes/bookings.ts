import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Router, type Request, type Response, type NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { readCookie } from "../services/csrf";
import {
  BOOKING_DASHBOARD_VIEWS,
  archiveBooking as archiveBookingRecord,
  BOOKING_WORKFLOW_STATUSES,
  changeBookingStatus as changeBookingStatusRecord,
  listBookingStatusColors,
  saveBookingStatusColor,
  listOpenBookingIntegrationAlerts,
  listBookingDashboard,
  resolveBookingIntegrationAlert,
  type BookingDashboardRecord,
  type BookingDashboardView,
  type BookingWorkflowStatus
} from "../services/booking-dashboard";
import {
  getSessionAccount,
  type SessionAccount
} from "../services/api";
import type { BookingRoute } from "../services/booking-routing";
import { amendBookingFare as amendBookingFareRecord, parseFareTotal } from "../services/booking-fare-amendment";
import {
  liveStatusOverrideTargets,
  liveStatusResetAllowed,
  overrideBookingLiveStatus as overrideBookingLiveStatusRecord,
  resetBookingLiveStatus as resetBookingLiveStatusRecord
} from "../services/booking-live-status-override";
import { changeBookingServiceTime as changeBookingServiceTimeRecord } from "../services/booking-service-time";
import { changeBookingPaymentMethod as changeBookingPaymentMethodRecord } from "../services/booking-payment-method-change";
import { markBookingPaidManually } from "../services/booking-manual-payment";
import {
  dismissPaymentExpiredBooking as dismissPaymentExpiredBookingRecord,
  loadPaymentRecoveryState as loadPaymentRecoveryStateRecord,
  reinstateBooking as reinstateBookingRecord,
  sendNewPaymentLink as sendNewPaymentLinkRecord
} from "../services/booking-payment-recovery";
import { formatFareTotal, priceBooking, type BookingPrice, type BookingStops } from "../services/booking-pricing";
import { buildCustomerQuote } from "../services/customer-quote";
import { format24HourTime, formatEuropeanDate, formatEuropeanDateTime, formatEuropeanServiceDateTime } from "../services/date-time-format";
import { readMapConfiguration } from "../services/maps";
import { getOperatorBrandingSettings, type OperatorBrandingSettings } from "../services/operator-branding";
import { listVehicleClassesWithActiveVehicles } from "../services/vehicles";
import {
  BookingNotificationError,
  resendBookingNotification,
  type BookingNotificationChannel,
  type BookingNotificationKind
} from "../services/booking-notifications";
import {
  BOOKING_COUNT_FIELDS,
  BOOKING_COUNT_MAX,
  BOOKING_PAYMENT_METHODS,
  BOOKING_PAYER_TYPES,
  BookingPriceChangedError,
  SERVICE_TIMEZONE,
  STOP_KEYS,
  UnresolvedPriceNotAcknowledgedError,
  cargoSummary,
  createNewBooking,
  defaultNewBookingDependencies,
  defaultOnlineBookingDateTime,
  defaultServiceDateTime,
  formatInServiceTimezone,
  getBookingManagerCandidate,
  getNewBooking,
  isFiveMinuteTime,
  listBookingManagerCandidates,
  NEW_CUSTOMER_SELECTION_VALUE,
  quoteNewBooking,
  quoteJourney,
  readNewBookingDraft,
  routeStops,
  serviceLocalToUtc,
  serviceTimeHourOptions,
  serviceTimeMinuteOptions,
  validateJourney,
  validateNewBooking,
  type BookingActor,
  type BookingFieldError,
  type BookingManagerCandidate,
  type NewBookingDependencies,
  type NewBookingDraft,
  type NewBookingQuote,
  type PricingReferenceData,
  type SavedNewBooking,
  flightLineText,
  type ValidatedBooking
} from "../services/new-bookings";
import {
  beginPublicBookingFlow,
  completePublicBookingVerification,
  createPublicBookingWidgetDraft,
  getPublicBookingFlow,
  getPublicBookingVerification,
  publicManagedLocations,
  sendPublicBookingVerification,
  storePublicBookingSubmission,
  type PublicBookingFlow,
  type WidgetJourneyDraft
} from "../services/public-booking-widget";
import { validCalendarDate } from "../services/fare-settings";
import { DriverIcsError, queueDriverIcs } from "../services/driver-ics-delivery";
import {
  getBookingIntegrationSettings,
  isOnlineBookingAllowed
} from "../services/booking-integration-settings";
import { listAuditEntries, type AuditEntry } from "../services/audit-log";
import { getEnabledBookingPaymentMethods } from "../services/booking-payment-method-settings";
import { listAggregators } from "../services/aggregators";
import { getPortalCustomerIdForUser } from "../services/customer-portal";

export type BookingsRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  loadPortalCustomerId?: (userId: string) => Promise<string | null>;
  dependencies?: Partial<NewBookingDependencies>;
  listManagers?: () => Promise<BookingManagerCandidate[]>;
  getManager?: (customerId: string) => Promise<BookingManagerCandidate | null>;
  createBooking?: typeof createNewBooking;
  getBooking?: (id: string) => Promise<SavedNewBooking | null>;
  listBookingAuditEntries?: (filter: { bookingId: string; limit: number }) => Promise<AuditEntry[]>;
  listDashboardBookings?: (view: BookingDashboardView, search: string) => Promise<BookingDashboardRecord[]>;
  listIntegrationAlerts?: typeof listOpenBookingIntegrationAlerts;
  resolveIntegrationAlert?: typeof resolveBookingIntegrationAlert;
  archiveBooking?: typeof archiveBookingRecord;
  changeBookingStatus?: typeof changeBookingStatusRecord;
  amendBookingFare?: typeof amendBookingFareRecord;
  overrideBookingLiveStatus?: typeof overrideBookingLiveStatusRecord;
  resetBookingLiveStatus?: typeof resetBookingLiveStatusRecord;
  changeBookingServiceTime?: typeof changeBookingServiceTimeRecord;
  changeBookingPaymentMethod?: typeof changeBookingPaymentMethodRecord;
  reinstateBooking?: typeof reinstateBookingRecord;
  sendNewPaymentLink?: typeof sendNewPaymentLinkRecord;
  dismissPaymentExpiredBooking?: typeof dismissPaymentExpiredBookingRecord;
  loadPaymentRecoveryState?: typeof loadPaymentRecoveryStateRecord;
  resendNotification?: typeof resendBookingNotification;
  now?: () => Date;
  mapConfiguration?: () => { browserApiKey?: string; mapId?: string };
  listPublicVehicleClasses?: typeof listVehicleClassesWithActiveVehicles;
  loadOperatorBranding?: typeof getOperatorBrandingSettings;
  loadMinimumOnlineBookingNoticeHours?: () => Promise<number>;
  listEnabledPaymentMethods?: typeof getEnabledBookingPaymentMethods;
  listAggregators?: typeof listAggregators;
  publicBookingFlow?: Partial<PublicBookingFlowDependencies>;
  onlineBookingAllowed?: typeof isOnlineBookingAllowed;
};

class AuthorizationError extends Error {}

type PublicBookingFlowDependencies = {
  createWidgetDraft: typeof createPublicBookingWidgetDraft;
  beginFlow: typeof beginPublicBookingFlow;
  getFlow: typeof getPublicBookingFlow;
  sendVerification: typeof sendPublicBookingVerification;
  getVerification: typeof getPublicBookingVerification;
  completeVerification: typeof completePublicBookingVerification;
  storeSubmission: typeof storePublicBookingSubmission;
};

const PUBLIC_BOOKING_SESSION_COOKIE = "public_booking_session";

async function requireAdmin(
  cookieHeader: string | undefined,
  loadSession: (cookieHeader?: string) => Promise<SessionAccount>,
  allowedRoles: readonly string[] = ["admin"]
): Promise<BookingActor> {
  const session = await loadSession(cookieHeader);
  if (!session.authenticated || !session.user) throw new AuthorizationError("unauthenticated");
  const roles = Array.isArray(session.user.roles) ? session.user.roles : [];
  if (!roles.some((role) => allowedRoles.includes(role))) throw new AuthorizationError("forbidden");
  return { accountId: session.user.id, email: session.user.email };
}

function emptyDraft(now: Date): NewBookingDraft {
  const service = defaultServiceDateTime(now);
  const emptyStop = { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" };
  return {
    customerMode: "existing",
    customerId: "",
    newCustomerGivenName: "",
    newCustomerSurname: "",
    newCustomerPhone: "",
    newCustomerEmail: "",
    managerName: "",
    managerPhone: "",
    managerEmail: "",
    notifyBookingManager: false,
    bookingManagerWhatsappOptIn: false,
    payerType: "booking_manager",
    payerName: "",
    payerEmail: "",
    payerPhone: "",
    passengerIsManager: true,
    passengerName: "",
    passengerPhone: "",
    passengerEmail: "",
    passengerWhatsappOptIn: false,
    serviceDate: service.date,
    serviceTime: service.time,
    returnJourney: false,
    returnServiceDate: "",
    returnServiceTime: "",
    vehicleClassKey: "",
    paymentMethod: "",
    stops: { pickup: { ...emptyStop }, via1: { ...emptyStop }, via2: { ...emptyStop }, dropoff: { ...emptyStop } },
    returnStops: { pickup: { ...emptyStop }, dropoff: { ...emptyStop } },
    returnFlightNumber: "",
    returnDropoffFlightNumber: "",
    viaActive: { via1: false, via2: false },
    counts: Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, "0"])) as NewBookingDraft["counts"],
    childSeatRequired: "no",
    boosterRequired: "no",
    confirmedPoiFeeIds: [],
    saveWithUnresolvedPrice: false,
    flightNumber: "",
    dropoffFlightNumber: "",
    googleReviewRequest: false,
    quotedTotal: "",
    quotedStatus: "",
    quotedFingerprint: ""
  };
}

function serializeStops(stops: BookingStops) {
  const ordered = [
    { type: "pickup", stop: stops.pickup },
    ...stops.vias.map((stop) => ({ type: "via", stop })),
    { type: "dropoff", stop: stops.dropoff }
  ];
  return ordered.map(({ type, stop }) => ({
    type,
    kind: stop.kind,
    label: stop.label,
    latitude: stop.latitude,
    longitude: stop.longitude,
    postcode: stop.postcode,
    coordinatesVerified: stop.coordinatesVerified
  }));
}

function serializeRoute(route: BookingRoute) {
  if (route.status !== "resolved") return { status: route.status, reason: route.reason, message: route.message };
  return {
    status: route.status,
    distanceMiles: route.distanceMiles,
    durationSeconds: route.durationSeconds,
    trafficModel: route.trafficModel,
    tollsReported: route.tollsReported,
    zones: route.zones.map((zone) => ({ zone: zone.zone, label: zone.label })),
    tunnelCrossings: route.tunnelCrossings.map((crossing) => ({ tunnel: crossing.tunnel, label: crossing.label, direction: crossing.direction })),
    path: route.path.map((point) => [point.latitude, point.longitude])
  };
}

function serializePublicPrice(price: BookingPrice) {
  return {
    status: price.status,
    total: price.total,
    lines: price.lines
      .filter((line) => line.status !== "not-applicable" && (line.amount === null || line.amount === undefined || Number(line.amount) !== 0))
      .map(({ type, label, status, amount }) => ({ type, label, status, amount }))
  };
}

const WIDGET_ASSET_FILES = [
  "src/views/partials/booking-widget-markup.ejs",
  "public/js/booking-widget.js",
  "public/css/booking-widget.css"
];
let widgetAssetVersionValue: string | null = null;

/** Content version of the fare checker markup and assets. The loader requests the script and stylesheet with it, so a cached script cannot run against newer markup. */
function widgetAssetVersion(): string {
  if (!widgetAssetVersionValue) {
    const hash = createHash("sha256");
    for (const file of WIDGET_ASSET_FILES) hash.update(readFileSync(path.join(process.cwd(), file)));
    widgetAssetVersionValue = hash.digest("hex").slice(0, 12);
  }
  return widgetAssetVersionValue;
}

export function createBookingsRouter(options: BookingsRouterOptions): Router {
  const router = Router();
  router.use("/bookings", noStoreProtectedResponse);
  const loadSession = options.loadSession ?? getSessionAccount;
  const dependencies: NewBookingDependencies = { ...defaultNewBookingDependencies, ...options.dependencies };
  const listManagers = options.listManagers ?? (() => listBookingManagerCandidates());
  const getManager = options.getManager ?? getBookingManagerCandidate;
  const saveBooking = options.createBooking ?? createNewBooking;
  const loadBooking = options.getBooking ?? getNewBooking;
  const loadBookingAudit = options.listBookingAuditEntries ?? ((filter) => listAuditEntries(filter));
  const loadDashboardBookings = options.listDashboardBookings ?? ((view, search) => listBookingDashboard(view, search, options.now?.() ?? new Date()));
  const archiveSavedBooking = options.archiveBooking ?? archiveBookingRecord;
  const changeSavedBookingStatus = options.changeBookingStatus ?? changeBookingStatusRecord;
  const amendSavedBookingFare = options.amendBookingFare ?? amendBookingFareRecord;
  const overrideLiveStatus = options.overrideBookingLiveStatus ?? overrideBookingLiveStatusRecord;
  const resetLiveStatus = options.resetBookingLiveStatus ?? resetBookingLiveStatusRecord;
  const changeSavedBookingServiceTime = options.changeBookingServiceTime ?? changeBookingServiceTimeRecord;
  const changeSavedPaymentMethod = options.changeBookingPaymentMethod ?? changeBookingPaymentMethodRecord;
  const resendNotification = options.resendNotification ?? resendBookingNotification;
  const reinstateSavedBooking = options.reinstateBooking ?? reinstateBookingRecord;
  const sendSavedNewPaymentLink = options.sendNewPaymentLink ?? sendNewPaymentLinkRecord;
  const dismissPaymentExpired = options.dismissPaymentExpiredBooking ?? dismissPaymentExpiredBookingRecord;
  const loadPaymentRecoveryState = options.loadPaymentRecoveryState ?? loadPaymentRecoveryStateRecord;
  const loadMinimumOnlineBookingNoticeHours = options.loadMinimumOnlineBookingNoticeHours
    ?? (async () => (await getBookingIntegrationSettings()).minimumOnlineNoticeHours);
  const listEnabledPaymentMethods = options.listEnabledPaymentMethods ?? getEnabledBookingPaymentMethods;
  const loadAggregators = options.listAggregators ?? listAggregators;
  const publicFlowServices: PublicBookingFlowDependencies = {
    createWidgetDraft: createPublicBookingWidgetDraft,
    beginFlow: beginPublicBookingFlow,
    getFlow: getPublicBookingFlow,
    sendVerification: sendPublicBookingVerification,
    getVerification: getPublicBookingVerification,
    completeVerification: completePublicBookingVerification,
    storeSubmission: storePublicBookingSubmission,
    ...options.publicBookingFlow
  };
  const onlineBookingAllowed = options.onlineBookingAllowed ?? isOnlineBookingAllowed;
  const publicFlowFromRequest = (req: Request) => {
    const token = readCookie(req.headers.cookie, PUBLIC_BOOKING_SESSION_COOKIE);
    return token ? publicFlowServices.getFlow(token) : Promise.resolve(null);
  };
  const requestIp = (req: Request) => String(req.ip ?? req.socket.remoteAddress ?? "unknown");
  const csrfGuard = requireCsrfToken({ appTitle: options.appTitle });
  const mapConfiguration = options.mapConfiguration ?? (() => {
    const configuration = readMapConfiguration();
    return configuration.enabled ? { browserApiKey: configuration.browserApiKey, mapId: configuration.mapId } : {};
  });
  const quoteRateLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });
  const saveRateLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const archiveRateLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
  const statusRateLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  const amendRateLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
  const notificationRateLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
  const publicQuoteRateLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });
  const publicSaveRateLimit = rateLimit({ windowMs: 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });

  const requireAdminSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.locals.bookingActor = await requireAdmin(req.headers.cookie, loadSession);
      return next();
    } catch (error) {
      if (error instanceof AuthorizationError && error.message === "unauthenticated") {
        return req.method === "GET" ? res.redirect("/access") : res.status(401).json({ error: "Sign in again to continue." });
      }
      if (error instanceof AuthorizationError) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  };
  const loadPublicVehicleClasses = options.listPublicVehicleClasses ?? listVehicleClassesWithActiveVehicles;
  const loadPublicReferenceData = async (): Promise<PricingReferenceData> => {
    const reference = await dependencies.loadReferenceData();
    return { ...reference, vehicleClasses: await loadPublicVehicleClasses() };
  };

  /** Read-only booking detail: dispatchers may view it, but every mutation keeps the admin-only guard. */
  const requireBookingReadSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.locals.bookingActor = await requireAdmin(req.headers.cookie, loadSession, ["admin", "dispatcher"]);
      return next();
    } catch (error) {
      if (error instanceof AuthorizationError && error.message === "unauthenticated") return res.redirect("/access");
      if (error instanceof AuthorizationError) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  };

  async function renderForm(
    res: Response,
    status: number,
    draft: NewBookingDraft,
    reference: PricingReferenceData,
    extras: {
      errors?: BookingFieldError[];
      formError?: string;
      quote?: NewBookingQuote & { stops: BookingStops } | null
    }
  ) {
    const publicContext = res.locals.publicBooking as { email: string; customer?: BookingManagerCandidate | null } | undefined;
    const customerContext = Boolean(res.locals.customerBooking);
    const publicBranding: OperatorBrandingSettings | null = publicContext
      ? await (options.loadOperatorBranding ?? getOperatorBrandingSettings)()
      : null;
    const actor = (res.locals.bookingActor ?? { accountId: "", email: publicContext?.email ?? "" }) as BookingActor;
    const managers = publicContext
      ? publicContext.customer ? [publicContext.customer] : []
      : await listManagers();
    const selected = !publicContext && draft.customerId && !managers.some((manager) => manager.customerId === draft.customerId)
      ? await getManager(draft.customerId)
      : null;
    const maps = mapConfiguration();
    const counts = Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, Number(draft.counts[field]) || 0])) as Parameters<typeof cargoSummary>[0];
    const enabledPaymentMethodValues = publicContext
      ? BOOKING_PAYMENT_METHODS.map(({ value }) => value)
      : await listEnabledPaymentMethods();
    return res.status(status).render("pages/bookings/new", {
      title: publicContext ? "Book a journey" : "New Booking",
      appTitle: options.appTitle,
      email: actor.email,
      draft,
      newCustomerSelectionValue: NEW_CUSTOMER_SELECTION_VALUE,
      errors: extras.errors ?? [],
      formError: extras.formError ?? "",
      managers: selected ? [selected, ...managers] : managers,
      airports: reference.airports.map((airport) => ({ id: airport.id, displayName: airport.displayName })),
      pois: reference.pois.map((poi) => ({ id: poi.id, displayName: poi.displayName, category: poi.category })),
      confirmationFees: reference.poiFees.filter((fee) => fee.trigger === "confirmation").map((fee) => ({
        id: fee.id, poiId: fee.poiId, poiDisplayName: fee.poiDisplayName, action: fee.action, amount: fee.amount, feeBasis: fee.feeBasis
      })),
      stopKeys: STOP_KEYS,
      countFields: BOOKING_COUNT_FIELDS,
      countMax: BOOKING_COUNT_MAX,
      vehicleClasses: reference.vehicleClasses,
      paymentMethods: BOOKING_PAYMENT_METHODS.filter((method) => enabledPaymentMethodValues.includes(method.value)),
      payerTypes: BOOKING_PAYER_TYPES,
      timeHourOptions: serviceTimeHourOptions(),
      timeMinuteOptions: serviceTimeMinuteOptions(),
      serviceTimezone: SERVICE_TIMEZONE,
      cargoSummaryText: cargoSummary(counts, draft.childSeatRequired === "yes", draft.boosterRequired === "yes"),
      createdByLabel: publicContext ? "Online customer" : "You",
      isPublicBooking: Boolean(publicContext),
      publicBranding,
      publicEmail: publicContext?.email ?? "",
      publicBookingError: res.locals.publicBookingError ?? "",
      quoteEndpoint: customerContext ? "/account/bookings/quote" : publicContext ? "/public-booking/quote" : "/bookings/quote",
      formAction: customerContext ? "/account/bookings" : publicContext ? "/public-booking" : "/bookings",
      customerBooking: customerContext,
      mapsBrowserApiKey: maps.browserApiKey ?? "",
      mapsMapId: maps.mapId ?? "",
      quote: extras.quote
        ? {
          ...extras.quote,
          route: serializeRoute(extras.quote.route),
          returnQuote: extras.quote.returnQuote
            ? { ...extras.quote.returnQuote, route: serializeRoute(extras.quote.returnQuote.route) }
            : undefined,
          stops: serializeStops(extras.quote.stops)
        }
        : null
    });
  }

  function publicBookingDraft(body: unknown, now: Date, flow?: PublicBookingFlow | null): NewBookingDraft {
    const submitted = body === undefined ? emptyDraft(now) : readNewBookingDraft(body);
    const customer = flow?.customer ?? null;
    const email = flow?.email ?? submitted.newCustomerEmail.trim().toLowerCase();
    const guestName = [submitted.newCustomerGivenName.trim(), submitted.newCustomerSurname.trim()].filter(Boolean).join(" ");
    const name = customer ? customer.name || submitted.managerName.trim() : guestName;
    const phone = customer ? customer.phone || submitted.managerPhone.trim() : submitted.newCustomerPhone.trim();
    const passengerIsManager = submitted.passengerIsManager;
    return {
      ...submitted,
      customerMode: customer ? "existing" : "new",
      customerId: customer?.customerId ?? NEW_CUSTOMER_SELECTION_VALUE,
      newCustomerEmail: email,
      managerEmail: customer?.email ?? email,
      managerName: name,
      managerPhone: phone,
      passengerIsManager,
      passengerName: passengerIsManager ? name : submitted.passengerName.trim(),
      passengerPhone: passengerIsManager ? phone : submitted.passengerPhone.trim(),
      passengerEmail: passengerIsManager ? (customer?.email ?? email) : submitted.passengerEmail.trim().toLowerCase(),
      bookingManagerWhatsappOptIn: false,
      passengerWhatsappOptIn: false,
      notifyBookingManager: false,
      payerType: "booking_manager",
      payerName: name,
      payerEmail: customer?.email ?? email,
      payerPhone: phone,
      paymentMethod: "payment-link",
      saveWithUnresolvedPrice: false
    };
  }

  function publicEmailError(email: string): BookingFieldError | null {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254
      ? null
      : { field: "newCustomerEmail", message: "Enter a valid contact email address." };
  }

  async function renderPublicBookingForm(
    res: Response,
    status: number,
    draft: NewBookingDraft,
    reference: PricingReferenceData,
    extras: Parameters<typeof renderForm>[4]
  ) {
    const flow = res.locals.publicBookingFlow as PublicBookingFlow | undefined;
    res.locals.publicBooking = { email: draft.newCustomerEmail.trim().toLowerCase(), customer: flow?.customer ?? null };
    return renderForm(res, status, draft, reference, extras);
  }

  router.use("/public-booking", noStoreProtectedResponse);

  router.get("/booking", publicQuoteRateLimit, noStoreProtectedResponse, async (req, res, next) => {
    try {
      const emptyStop = { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" };
      const widgetToken = await publicFlowServices.createWidgetDraft({
        serviceDate: "",
        serviceTime: "",
        stops: { pickup: { ...emptyStop }, dropoff: { ...emptyStop } },
        estimate: { minimum: "", maximum: "" }
      }, requestIp(req));
      const sessionToken = await publicFlowServices.beginFlow(widgetToken);
      if (!sessionToken) throw new Error("Unable to start a public booking flow.");
      res.cookie(PUBLIC_BOOKING_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/public-booking",
        maxAge: 60 * 60 * 1000
      });
      return res.redirect(303, "/public-booking/form");
    } catch (error) {
      return next(error);
    }
  });

  router.get("/booking-widget", async (req, res, next) => {
    try {
      const maps = mapConfiguration();
      const defaultJourneyDateTime = defaultOnlineBookingDateTime(
        dependencies.now(),
        await loadMinimumOnlineBookingNoticeHours()
      );
      res.set("Content-Security-Policy", "frame-ancestors *");
      res.set("Referrer-Policy", "no-referrer");
      const appOrigin = (String(process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "")) || `${req.protocol}://${req.get("host")}`;
      const managedLocations = publicManagedLocations(await dependencies.loadReferenceData());
      const locals = {
        appOrigin,
        managedLocations,
        widgetAssetVersion: widgetAssetVersion(),
        mapsBrowserApiKey: maps.browserApiKey ?? "",
        timeHourOptions: serviceTimeHourOptions(),
        timeMinuteOptions: serviceTimeMinuteOptions(),
        defaultServiceDate: defaultJourneyDateTime.date,
        defaultServiceTime: defaultJourneyDateTime.time
      };
      if (req.query.fragment === "1") {
        // Markup only, for the native embed on partner sites; the host page supplies no app styles.
        return res.status(200).render("partials/booking-widget-markup", locals);
      }
      return res.status(200).render("pages/public-booking/widget", {
        title: "Fare checker",
        managedLocations,
        widgetAssetVersion: widgetAssetVersion(),
        appTitle: "",
        mapsBrowserApiKey: maps.browserApiKey ?? "",
        timeHourOptions: serviceTimeHourOptions(),
        timeMinuteOptions: serviceTimeMinuteOptions(),
        defaultServiceDate: defaultJourneyDateTime.date,
        defaultServiceTime: defaultJourneyDateTime.time
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/public-booking/widget/quote", publicQuoteRateLimit, async (req, res, next) => {
    try {
      if (!req.is("application/json")) {
        return res.status(415).json({ ok: false, message: "Send the journey estimate request as JSON." });
      }
      const reference = await loadPublicReferenceData();
      if (!reference.vehicleClasses.length) {
        return res.status(422).json({ ok: false, message: "No vehicle categories are currently available for online bookings." });
      }
      const input = req.body as Record<string, unknown>;
      const field = (name: string, maximum = 300) =>
        typeof input?.[name] === "string" ? String(input[name]).trim().slice(0, maximum) : "";
      const draft = emptyDraft(dependencies.now());
      draft.serviceDate = field("serviceDate", 10);
      draft.serviceTime = field("serviceTime", 5);
      draft.vehicleClassKey = reference.vehicleClasses[0].key;
      const publicStop = (key: "pickup" | "dropoff") => {
        const kind = field(`${key}Kind`, 20);
        if (kind === "airport" || kind === "poi") {
          return { kind, managedId: field(`${key}ManagedId`, 100), placeId: "", label: "", houseNameNumber: "" };
        }
        return {
          kind: "address", managedId: "", placeId: field(`${key}PlaceId`, 500),
          label: field(`${key}Label`), houseNameNumber: field(`${key}HouseNameNumber`, 100)
        };
      };
      draft.stops.pickup = publicStop("pickup");
      draft.stops.dropoff = publicStop("dropoff");
      if (!validCalendarDate(draft.serviceDate) || !/^([01]\d|2[0-3]):[0-5][05]$/.test(draft.serviceTime)) {
        return res.status(422).json({ ok: false, message: "Choose a valid future date and time." });
      }
      if (!await onlineBookingAllowed({ serviceDate: draft.serviceDate, serviceTime: draft.serviceTime, now: dependencies.now() })) {
        return res.status(422).json({ ok: false, message: "Choose a pickup time at least the required online-booking notice period from now." });
      }
      const stopChosen = (stop: { kind: string; managedId: string; placeId: string }) =>
        stop.kind === "address" ? Boolean(stop.placeId) : Boolean(stop.managedId);
      if (!stopChosen(draft.stops.pickup) || !stopChosen(draft.stops.dropoff)) {
        return res.status(422).json({ ok: false, message: "Select both locations from the suggestions." });
      }
      const errors: BookingFieldError[] = [];
      const journey = await validateJourney(draft, reference, dependencies, errors);
      if (!journey) return res.status(422).json({ ok: false, message: errors[0]?.message ?? "Select valid UK pickup and drop-off addresses." });
      const quote = await quoteJourney(journey, reference, dependencies.computeRoute);
      const points = routeStops(journey.stops);
      if (!points || quote.route.status !== "resolved") {
        return res.status(422).json({ ok: false, message: "A route could not be calculated for these addresses. Check the addresses and try again." });
      }
      const prices = reference.vehicleClasses.map((vehicleClass) => priceBooking(
        { ...journey.pricingInputs, vehicleClassKey: vehicleClass.key },
        {
          configuration: reference.fareSettings.configuration,
          fareSettingsVersion: reference.fareSettings.currentVersion,
          airports: reference.airports,
          pois: reference.pois,
          poiFees: reference.poiFees,
          operationalBase: reference.operationalBase,
          route: quote.route,
          roadChargeSchedules: reference.roadChargeSchedules
        }
      ));
      const totals = prices
        .filter((price) => price.status === "complete" && price.total !== null)
        .map((price) => Number(price.total))
        .filter((total) => Number.isFinite(total));
      if (totals.length !== reference.vehicleClasses.length) {
        return res.status(422).json({ ok: false, message: "An indicative price is not available across all active vehicle categories for this route yet." });
      }
      const journeyDraft: WidgetJourneyDraft = {
        serviceDate: draft.serviceDate,
        serviceTime: draft.serviceTime,
        stops: {
          pickup: { ...draft.stops.pickup },
          dropoff: { ...draft.stops.dropoff }
        },
        estimate: {
          minimum: formatFareTotal(Math.min(...totals).toFixed(2)),
          maximum: formatFareTotal(Math.max(...totals).toFixed(2))
        }
      };
      const token = await publicFlowServices.createWidgetDraft(journeyDraft, requestIp(req));
      return res.json({
        ok: true,
        estimate: journeyDraft.estimate,
        token
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/public-booking/start", publicQuoteRateLimit, async (req, res, next) => {
    try {
      const token = typeof req.body?.widgetToken === "string" ? req.body.widgetToken : "";
      const sessionToken = await publicFlowServices.beginFlow(token);
      if (!sessionToken) return res.status(400).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      res.cookie(PUBLIC_BOOKING_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/public-booking",
        maxAge: 60 * 60 * 1000
      });
      return res.redirect(303, "/public-booking/form");
    } catch (error) {
      return next(error);
    }
  });

  router.get("/public-booking/email", async (req, res, next) => {
    try {
      const flow = await publicFlowFromRequest(req);
      if (!flow) return res.redirect(303, "/booking");
      if (flow.email) return res.redirect(303, flow.pendingSubmission ? "/public-booking/review" : "/public-booking/form");
      if (!flow.pendingSubmission) return res.redirect(303, "/public-booking/form");
      res.locals.publicBookingFlow = flow;
      const prefillEmail = publicBookingDraft(flow.pendingSubmission, dependencies.now(), flow).newCustomerEmail;
      return res.render("pages/public-booking/email", { title: "Confirm your email", appTitle: options.appTitle, error: "", prefillEmail });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/public-booking/email", publicSaveRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const sessionToken = readCookie(req.headers.cookie, PUBLIC_BOOKING_SESSION_COOKIE);
      const flow = sessionToken ? await publicFlowServices.getFlow(sessionToken) : null;
      if (!sessionToken || !flow) return res.redirect(303, "/booking");
      if (flow.email) return res.redirect(303, "/public-booking/review");
      if (!flow.pendingSubmission) return res.redirect(303, "/public-booking/form");
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      try {
        await publicFlowServices.sendVerification(sessionToken, email, requestIp(req), String(req.headers["user-agent"] ?? ""));
      } catch (error) {
        if (error instanceof TypeError) {
          return res.status(422).render("pages/public-booking/email", {
            title: "Confirm your email", appTitle: options.appTitle, error: error.message, prefillEmail: email
          });
        }
        throw error;
      }
      return res.render("pages/public-booking/email-sent", { title: "Check your email", appTitle: options.appTitle });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/public-booking/verify/:token", async (req, res, next) => {
    try {
      res.set("Referrer-Policy", "no-referrer");
      res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      const token = String(req.params.token ?? "");
      if (!/^[A-Za-z0-9_-]{40,50}$/.test(token) || !await publicFlowServices.getVerification(token)) {
        return res.status(400).render("pages/public-booking/verify", {
          title: "Email link expired", appTitle: options.appTitle, token: "", valid: false
        });
      }
      return res.render("pages/public-booking/verify", {
        title: "Confirm your email", appTitle: options.appTitle, token, valid: true
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/public-booking/verify", publicSaveRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const token = typeof req.body?.token === "string" ? req.body.token : "";
      if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
        return res.status(400).render("pages/public-booking/verify", {
          title: "Email link expired", appTitle: options.appTitle, token: "", valid: false
        });
      }
      const sessionToken = await publicFlowServices.completeVerification(token);
      if (!sessionToken) {
        return res.status(400).render("pages/public-booking/verify", {
          title: "Email link expired", appTitle: options.appTitle, token: "", valid: false
        });
      }
      res.cookie(PUBLIC_BOOKING_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/public-booking",
        maxAge: 60 * 60 * 1000
      });
      return res.redirect(303, "/public-booking/review");
    } catch (error) {
      return next(error);
    }
  });

  router.get(["/public-booking", "/public-booking/form"], async (req, res, next) => {
    try {
      const flow = await publicFlowFromRequest(req);
      if (!flow) return res.redirect(303, "/booking");
      res.locals.publicBookingFlow = flow;
      const reference = await loadPublicReferenceData();
      if (flow.pendingSubmission) {
        return await renderPublicBookingForm(res, 200, publicBookingDraft(flow.pendingSubmission, dependencies.now(), flow), reference, {});
      }
      const draft = publicBookingDraft(undefined, dependencies.now(), flow);
      const defaultJourneyDateTime = defaultOnlineBookingDateTime(
        dependencies.now(),
        await loadMinimumOnlineBookingNoticeHours()
      );
      draft.serviceDate = flow.journey.serviceDate || defaultJourneyDateTime.date;
      draft.serviceTime = flow.journey.serviceTime || defaultJourneyDateTime.time;
      draft.stops.pickup = { ...flow.journey.stops.pickup };
      draft.stops.dropoff = { ...flow.journey.stops.dropoff };
      draft.vehicleClassKey = (await loadPublicVehicleClasses())[0]?.key ?? "";
      return await renderPublicBookingForm(res, 200, draft, reference, {});
    } catch (error) {
      return next(error);
    }
  });

  router.post("/public-booking/quote", publicQuoteRateLimit, async (req, res, next) => {
    try {
      const flow = await publicFlowFromRequest(req);
      if (!flow) return res.status(403).json({ ok: false, errors: [{ field: "journey", message: "Start your booking again from the booking widget." }] });
      return await respondPublicQuote(res, flow, req.body);
    } catch (error) {
      return next(error);
    }
  });

  async function respondPublicQuote(res: Response, flow: PublicBookingFlow, body: unknown) {
    res.locals.publicBookingFlow = flow;
    const draft = publicBookingDraft(body, dependencies.now(), flow);
    if (!await onlineBookingAllowed({ serviceDate: draft.serviceDate, serviceTime: draft.serviceTime, now: dependencies.now() })) {
      return res.status(422).json({ ok: false, errors: [{ field: "serviceTime", message: "Choose a pickup time at least the required online-booking notice period from now." }] });
    }
    if (draft.returnJourney && !await onlineBookingAllowed({ serviceDate: draft.returnServiceDate, serviceTime: draft.returnServiceTime, now: dependencies.now() })) {
      return res.status(422).json({ ok: false, errors: [{ field: "returnServiceTime", message: "Choose a return pickup time at least the required online-booking notice period from now." }] });
    }
    const reference = await loadPublicReferenceData();
    const { errors, booking } = await validateNewBooking(draft, reference, dependencies, async (id) =>
      flow.customer?.customerId === id ? flow.customer : null
    );
    if (!booking) return res.status(422).json({ ok: false, errors });
    const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
    return res.json({
      ok: true,
      errors: [],
      stops: serializeStops(booking.stops),
      route: serializeRoute(quote.route),
      price: serializePublicPrice(quote.price),
      returnRoute: quote.returnQuote ? serializeRoute(quote.returnQuote.route) : null,
      returnPrice: quote.returnQuote ? serializePublicPrice(quote.returnQuote.price) : null,
      status: quote.status ?? quote.price.status,
      total: quote.total !== undefined ? quote.total : quote.price.total,
      fingerprint: quote.fingerprint
    });
  }

  async function validatePublicSubmission(res: Response, flow: PublicBookingFlow, body: unknown) {
    res.locals.publicBookingFlow = flow;
    const draft = publicBookingDraft(body, dependencies.now(), flow);
    const reference = await loadPublicReferenceData();
    if (!await onlineBookingAllowed({ serviceDate: draft.serviceDate, serviceTime: draft.serviceTime, now: dependencies.now() })) {
      await renderPublicBookingForm(res, 422, draft, reference, {
        formError: "Choose a pickup time at least the required online-booking notice period from now.",
        errors: [{ field: "serviceTime", message: "Choose a pickup time at least the required online-booking notice period from now." }]
      });
      return null;
    }
    if (draft.returnJourney && !await onlineBookingAllowed({ serviceDate: draft.returnServiceDate, serviceTime: draft.returnServiceTime, now: dependencies.now() })) {
      await renderPublicBookingForm(res, 422, draft, reference, {
        formError: "Choose a return pickup time at least the required online-booking notice period from now.",
        errors: [{ field: "returnServiceTime", message: "Choose a return pickup time at least the required online-booking notice period from now." }]
      });
      return null;
    }
    const emailError = publicEmailError(draft.newCustomerEmail);
    if (emailError) {
      await renderPublicBookingForm(res, 422, draft, reference, {
        errors: [emailError],
        formError: "Enter a valid contact email address."
      });
      return null;
    }
    const { errors, booking } = await validateNewBooking(draft, reference, dependencies, async (id) =>
      flow.customer?.customerId === id ? flow.customer : null
    );
    if (!booking) {
      await renderPublicBookingForm(res, 422, draft, reference, {
        errors,
        formError: "Correct the highlighted fields before submitting your booking."
      });
      return null;
    }
    return { draft, reference, booking };
  }

  // Step 1 of the public flow: the form is validated and held on the draft. Nothing is saved until the customer
  // has confirmed their email and reviewed the booking.
  router.post("/public-booking", publicSaveRateLimit, async (req, res, next) => {
    try {
      const sessionToken = readCookie(req.headers.cookie, PUBLIC_BOOKING_SESSION_COOKIE);
      const flow = sessionToken ? await publicFlowServices.getFlow(sessionToken) : null;
      if (!sessionToken || !flow) return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      const body = req.body && typeof req.body === "object" ? req.body : {};
      if (!await validatePublicSubmission(res, flow, body)) return;
      if (!await publicFlowServices.storeSubmission(sessionToken, body)) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return res.redirect(303, flow.email ? "/public-booking/review" : "/public-booking/email");
    } catch (error) {
      return next(error);
    }
  });

  router.get("/public-booking/review", async (req, res, next) => {
    try {
      const flow = await publicFlowFromRequest(req);
      if (!flow) return res.redirect(303, "/booking");
      if (!flow.pendingSubmission) return res.redirect(303, "/public-booking/form");
      if (!flow.email) return res.redirect(303, "/public-booking/email");
      const submitted = await validatePublicSubmission(res, flow, flow.pendingSubmission);
      if (!submitted) return;
      const quote = await quoteNewBooking(submitted.booking, submitted.reference, dependencies.computeRoute);
      const total = quote.total !== undefined ? quote.total : quote.price.total;
      if ((quote.status ?? quote.price.status) !== "complete" || total == null) {
        return await renderPublicBookingForm(res, 422, submitted.draft, submitted.reference, {
          formError: "We could not calculate a complete price for this journey. Check the details and continue again.",
          errors: []
        });
      }
      // The customer is shown this price, so it becomes the quote that Send confirms.
      await publicFlowServices.storeSubmission(readCookie(req.headers.cookie, PUBLIC_BOOKING_SESSION_COOKIE) ?? "", {
        ...flow.pendingSubmission,
        quotedStatus: quote.status ?? quote.price.status,
        quotedTotal: String(total),
        quotedFingerprint: quote.fingerprint
      });
      return res.render("pages/public-booking/review", {
        title: "Review your booking",
        appTitle: options.appTitle,
        draft: submitted.draft,
        serviceDateTime: formatEuropeanServiceDateTime(submitted.booking.serviceDate, submitted.booking.serviceTime),
        returnServiceDateTime: submitted.booking.returnJourney
          ? formatEuropeanServiceDateTime(submitted.booking.returnJourney.serviceDate, submitted.booking.returnJourney.serviceTime)
          : null,
        flightLine: flightLineText(submitted.booking.flightNumber, submitted.booking.dropoffFlightNumber),
        total
      });
    } catch (error) {
      return next(error);
    }
  });

  // Step 2: the customer confirms the reviewed booking. The price is quoted again on the server before saving.
  router.post("/public-booking/send", publicSaveRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const sessionToken = readCookie(req.headers.cookie, PUBLIC_BOOKING_SESSION_COOKIE);
      const flow = sessionToken ? await publicFlowServices.getFlow(sessionToken) : null;
      if (!sessionToken || !flow?.email) return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      if (!flow.pendingSubmission) return res.redirect(303, "/public-booking/form");
      const submitted = await validatePublicSubmission(res, flow, flow.pendingSubmission);
      if (!submitted) return;
      const { draft, reference, booking } = submitted;
      const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
      try {
        const saved = await saveBooking(
          booking,
          quote,
          draft,
          { publicBooking: true, email: booking.managerEmail },
          dependencies.now(),
          { publicBookingFlowToken: sessionToken }
        );
        res.clearCookie(PUBLIC_BOOKING_SESSION_COOKIE, {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/public-booking"
        });
        return res.status(200).render("pages/public-booking/received", {
          title: "Booking received",
          appTitle: options.appTitle,
          reference: saved.reference,
          returnReference: saved.returnReference ?? null,
          customerName: draft.managerName
        });
      } catch (error) {
        if (error instanceof BookingPriceChangedError || error instanceof UnresolvedPriceNotAcknowledgedError) {
          const refreshed: NewBookingDraft = {
            ...draft,
            quotedStatus: quote.status ?? quote.price.status,
            quotedTotal: (quote.total !== undefined ? quote.total : quote.price.total) ?? "",
            quotedFingerprint: quote.fingerprint
          };
          return await renderPublicBookingForm(res, 409, refreshed, reference, {
            formError: error.message,
            errors: error instanceof UnresolvedPriceNotAcknowledgedError
              ? [{ field: "saveWithUnresolvedPrice", message: error.message }]
              : [],
            quote: { ...quote, stops: booking.stops }
          });
        }
        throw error;
      }
    } catch (error) {
      return next(error);
    }
  });

  // Signed-in customers with a portal account book without e-mail verification: their identity is the session,
  // and the booking manager is read from their CRM profile. Only the passenger details are editable.
  async function customerBookingFlow(req: Request): Promise<PublicBookingFlow | null> {
    const session = await loadSession(req.headers.cookie).catch(() => null);
    if (!session?.authenticated || !session.user?.roles.includes("customer")) return null;
    const customerId = await (options.loadPortalCustomerId ?? getPortalCustomerIdForUser)(session.user.id);
    if (!customerId) return null;
    const customer = await getManager(customerId);
    if (!customer) return null;
    return {
      id: "",
      journey: { serviceDate: "", serviceTime: "", stops: { pickup: { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" }, dropoff: { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" } }, estimate: { minimum: "", maximum: "" } },
      email: customer.email,
      customer,
      pendingSubmission: null
    };
  }

  router.use("/account/bookings/new", noStoreProtectedResponse);
  router.get("/account/bookings/new", async (req, res, next) => {
    try {
      const flow = await customerBookingFlow(req);
      if (!flow) return res.redirect(303, "/access");
      res.locals.customerBooking = true;
      const draft = publicBookingDraft(undefined, dependencies.now(), flow);
      const defaultJourneyDateTime = defaultOnlineBookingDateTime(dependencies.now(), await loadMinimumOnlineBookingNoticeHours());
      draft.serviceDate = defaultJourneyDateTime.date;
      draft.serviceTime = defaultJourneyDateTime.time;
      draft.vehicleClassKey = (await loadPublicVehicleClasses())[0]?.key ?? "";
      return await renderPublicBookingForm(res, 200, draft, await loadPublicReferenceData(), {});
    } catch (error) {
      return next(error);
    }
  });

  router.post("/account/bookings/quote", publicQuoteRateLimit, async (req, res, next) => {
    try {
      const flow = await customerBookingFlow(req);
      if (!flow) return res.status(403).json({ ok: false, errors: [{ field: "journey", message: "Sign in to continue." }] });
      res.locals.customerBooking = true;
      return await respondPublicQuote(res, flow, req.body);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/account/bookings", publicSaveRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const flow = await customerBookingFlow(req);
      if (!flow) return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      res.locals.customerBooking = true;
      const submitted = await validatePublicSubmission(res, flow, req.body && typeof req.body === "object" ? req.body : {});
      if (!submitted) return;
      const { draft, reference, booking } = submitted;
      const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
      try {
        const saved = await saveBooking(booking, quote, draft, { publicBooking: true, email: booking.managerEmail }, dependencies.now());
        return res.status(200).render("pages/public-booking/received", {
          title: "Booking received",
          appTitle: options.appTitle,
          reference: saved.reference,
          returnReference: saved.returnReference ?? null,
          customerName: draft.managerName,
          accountHref: "/account",
          accountLabel: "Back to your account"
        });
      } catch (error) {
        if (error instanceof BookingPriceChangedError || error instanceof UnresolvedPriceNotAcknowledgedError) {
          const refreshed: NewBookingDraft = {
            ...draft,
            quotedStatus: quote.status ?? quote.price.status,
            quotedTotal: (quote.total !== undefined ? quote.total : quote.price.total) ?? "",
            quotedFingerprint: quote.fingerprint
          };
          return await renderPublicBookingForm(res, 409, refreshed, reference, {
            formError: error.message,
            errors: error instanceof UnresolvedPriceNotAcknowledgedError ? [{ field: "saveWithUnresolvedPrice", message: error.message }] : [],
            quote: { ...quote, stops: booking.stops }
          });
        }
        throw error;
      }
    } catch (error) {
      return next(error);
    }
  });

  router.get("/bookings", requireAdminSession, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const session = await loadSession(req.headers.cookie);
      const requestedView = typeof req.query.view === "string" ? req.query.view : "";
      const view: BookingDashboardView = BOOKING_DASHBOARD_VIEWS.includes(requestedView as BookingDashboardView)
        ? requestedView as BookingDashboardView
        : "today";
      const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
      const [bookings, integrationAlerts, aggregators] = await Promise.all([
        loadDashboardBookings(view, search),
        (options.listIntegrationAlerts ?? listOpenBookingIntegrationAlerts)(),
        loadAggregators(true)
      ]);
      return res.render("pages/bookings/index", {
        title: "Bookings",
        appTitle: options.appTitle,
        email: actor.email,
        canManageStatusColors: session.user?.roles.includes("superuser") ?? false,
        contextBarActions: [
          { label: "New booking", href: "/bookings/new", tone: "primary" },
          {
            type: "menu",
            label: "TOS Booking",
            menuLabel: "Create a booking from a travel operator",
            tone: "secondary",
            items: aggregators.map((aggregator) => ({
              label: aggregator.name,
              href: `/bookings/aggregator/${encodeURIComponent(aggregator.id)}/import`
            })),
            emptyItem: { label: "Add an aggregator in Settings", href: "/settings/aggregators" }
          },
          { label: "Calendar", href: "/calendar", tone: "secondary" }
        ],
        bookings,
        integrationAlerts,
        formatEuropeanDateTime,
        view,
        search,
        notice: typeof req.query.notice === "string" ? req.query.notice : "",
        error: req.query.error === "archive-reason-required"
          ? "Enter a reason to archive this booking."
          : req.query.error === "cancel-reason-required"
            ? "Enter a reason to cancel this booking."
            : req.query.error === "cancel-reason-too-long"
              ? "The cancellation reason must be no more than 500 characters."
              : ""
      });

    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/integration-alerts/:alertId/resolve", requireAdminSession, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      await (options.resolveIntegrationAlert ?? resolveBookingIntegrationAlert)({
        alertId: String(req.params.alertId),
        actorId: actor.accountId
      });
      const view = typeof req.body?.view === "string" && BOOKING_DASHBOARD_VIEWS.includes(req.body.view as BookingDashboardView)
        ? req.body.view : "today";
      return res.redirect(303, `/bookings?view=${encodeURIComponent(view)}&notice=alert-resolved`);
    } catch (error) {
      return next(error);
    }
  });

  const requireSuperuserForStatusColors = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await loadSession(req.headers.cookie);
      if (!session.authenticated || !session.user) return res.redirect("/access");
      if (!session.user.roles.includes("superuser")) {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      res.locals.statusColorActor = { accountId: session.user.id, email: session.user.email };
      return next();
    } catch (error) {
      return next(error);
    }
  };

  router.get("/bookings/status-colors", requireSuperuserForStatusColors, async (_req, res, next) => {
    try {
      const actor = res.locals.statusColorActor as BookingActor;
      return res.render("pages/bookings/status-colors", {
        title: "Booking status colours",
        appTitle: options.appTitle,
        email: actor.email,
        colors: await listBookingStatusColors(),
        notice: typeof _req.query.notice === "string" ? _req.query.notice : ""
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/status-colors", requireSuperuserForStatusColors, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.statusColorActor as BookingActor;
      const statusType = req.body?.statusType === "live" ? "live" : req.body?.statusType === "operational" ? "operational" : null;
      const statusKey = typeof req.body?.statusKey === "string" ? req.body.statusKey : "";
      const colorHex = typeof req.body?.colorHex === "string" ? req.body.colorHex : "";
      if (!statusType || !/^#[0-9A-Fa-f]{6}$/.test(colorHex)) {
        return res.redirect(303, "/bookings/status-colors?notice=invalid");
      }
      const result = await saveBookingStatusColor({
        statusType,
        statusKey,
        colorHex,
        actorId: actor.accountId
      });
      return res.redirect(303, `/bookings/status-colors?notice=${result}`);
    } catch (error) {
      return next(error);
    }
  });

  router.get("/bookings/new", requireAdminSession, async (req, res, next) => {
    try {
      const reference = await dependencies.loadReferenceData();
      const draft = emptyDraft(dependencies.now());
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId.trim().slice(0, 100) : "";
      const manager = customerId ? await getManager(customerId) : null;
      if (manager) {
        draft.customerId = manager.customerId;
        draft.managerName = manager.name;
        draft.managerPhone = manager.phone;
        draft.managerEmail = manager.email;
      }
      return await renderForm(res, 200, draft, reference, {
        formError: customerId && !manager ? "The requested customer is not an active booking manager. Select one below." : ""
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/quote", requireAdminSession, quoteRateLimit, async (req, res, next) => {
    try {
      const draft = readNewBookingDraft(req.body);
      const reference = await dependencies.loadReferenceData();
      const { errors, booking } = await validateNewBooking(
        draft, reference, dependencies, getManager, await listEnabledPaymentMethods()
      );
      if (!booking) return res.status(422).json({ ok: false, errors });
      const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
      return res.json({
        ok: true,
        errors: [],
        stops: serializeStops(booking.stops),
        route: serializeRoute(quote.route),
        price: quote.price,
        returnRoute: quote.returnQuote ? serializeRoute(quote.returnQuote.route) : null,
        returnPrice: quote.returnQuote?.price ?? null,
        status: quote.status ?? quote.price.status,
        total: quote.total !== undefined ? quote.total : quote.price.total,
        fingerprint: quote.fingerprint
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings", requireAdminSession, saveRateLimit, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const draft = readNewBookingDraft(req.body);
      const reference = await dependencies.loadReferenceData();
      const { errors, booking } = await validateNewBooking(
        draft, reference, dependencies, getManager, await listEnabledPaymentMethods()
      );
      if (!booking) {
        return await renderForm(res, 422, draft, reference, { errors, formError: "Correct the highlighted fields before saving." });
      }
      const quote = await quoteNewBooking(booking, reference, dependencies.computeRoute);
      try {
        const saved = await saveBooking(booking as ValidatedBooking, quote, draft, actor, dependencies.now());
        const returnQuery = saved.returnId && saved.returnReference
          ? `&returnBookingId=${encodeURIComponent(saved.returnId)}&returnBookingReference=${encodeURIComponent(saved.returnReference)}`
          : "";
        return res.redirect(303, `/bookings/${encodeURIComponent(saved.id)}?notice=created${returnQuery}`);
      } catch (error) {
        if (error instanceof BookingPriceChangedError || error instanceof UnresolvedPriceNotAcknowledgedError) {
          const refreshed: NewBookingDraft = {
            ...draft,
            quotedStatus: quote.status ?? quote.price.status,
            quotedTotal: (quote.total !== undefined ? quote.total : quote.price.total) ?? "",
            quotedFingerprint: quote.fingerprint,
            saveWithUnresolvedPrice: error instanceof BookingPriceChangedError ? false : draft.saveWithUnresolvedPrice
          };
          return await renderForm(res, 409, refreshed, reference, {
            formError: error.message,
            errors: error instanceof UnresolvedPriceNotAcknowledgedError
              ? [{ field: "saveWithUnresolvedPrice", message: error.message }]
              : [],
            quote: { ...quote, stops: booking.stops }
          });
        }
        throw error;
      }
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/archive", requireAdminSession, archiveRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const requestedView = typeof req.body?.view === "string" ? req.body.view : "";
      const view: BookingDashboardView = BOOKING_DASHBOARD_VIEWS.includes(requestedView as BookingDashboardView)
        ? requestedView as BookingDashboardView
        : "today";
      const search = typeof req.body?.search === "string" ? req.body.search.trim().slice(0, 100) : "";
      const queryString = new URLSearchParams({ view, ...(search ? { search } : {}) }).toString();
      if (!reason || reason.length > 500) {
        return res.redirect(303, `/bookings?${queryString}&error=archive-reason-required`);
      }
      const result = await archiveSavedBooking({
        bookingId,
        reason,
        actorId: actor.accountId
      });

      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      return res.redirect(303, `/bookings?${queryString}&notice=archived`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/amend-fare", requireAdminSession, amendRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const total = typeof req.body?.total === "string" ? req.body.total.trim().slice(0, 20) : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const redirectBase = `/bookings/${encodeURIComponent(bookingId)}`;
      if (!parseFareTotal(total)) return res.redirect(303, `${redirectBase}?notice=fare-amend-invalid-total`);
      if (!reason || reason.length > 500) return res.redirect(303, `${redirectBase}?notice=fare-amend-reason-required`);
      let result;
      try {
        result = await amendSavedBookingFare({
          bookingId,
          newTotal: total,
          reason,
          actorAccountId: actor.accountId,
          now: options.now?.()
        });
      } catch (error) {
        console.error(`[bookings] Fare amendment failed for ${bookingId}: ${error instanceof Error ? error.message : "unknown error"}`);
        return res.redirect(303, `${redirectBase}?notice=fare-amend-failed`);
      }
      if (result.status === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result.status === "amended"
        ? (result.paymentLinkResent ? "fare-amended-link-sent" : "fare-amended")
        : `fare-amend-${result.status}`;
      return res.redirect(303, `${redirectBase}?notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/live-status", requireAdminSession, amendRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const status = typeof req.body?.status === "string" ? req.body.status.trim() : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const redirectBase = `/bookings/${encodeURIComponent(bookingId)}`;
      if (!reason || reason.length > 500) return res.redirect(303, `${redirectBase}?notice=live-status-reason-required`);
      const result = await overrideLiveStatus({ bookingId, status, reason, actorId: actor.accountId, now: options.now?.() });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      return res.redirect(303, `${redirectBase}?notice=${result === "updated" ? "live-status-updated" : `live-status-${result}`}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/live-status/reset", requireAdminSession, amendRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const redirectBase = `/bookings/${encodeURIComponent(bookingId)}`;
      if (!reason || reason.length > 500) return res.redirect(303, `${redirectBase}?notice=live-status-reason-required`);
      const result = await resetLiveStatus({ bookingId, reason, actorId: actor.accountId, now: options.now?.() });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      return res.redirect(303, `${redirectBase}?notice=${result === "reset" ? "live-status-reset" : "live-status-reset-not-changeable"}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/service-time", requireAdminSession, amendRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const serviceDate = typeof req.body?.serviceDate === "string" ? req.body.serviceDate.trim() : "";
      const serviceTime = typeof req.body?.serviceTime === "string" ? req.body.serviceTime.trim() : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const redirectBase = `/bookings/${encodeURIComponent(bookingId)}`;
      if (!validCalendarDate(serviceDate) || !isFiveMinuteTime(serviceTime)) {
        return res.redirect(303, `${redirectBase}?notice=service-time-invalid-time`);
      }
      if (!reason || reason.length > 500) return res.redirect(303, `${redirectBase}?notice=service-time-reason-required`);
      let result;
      try {
        result = await changeSavedBookingServiceTime({
          bookingId,
          serviceDate,
          serviceTime,
          reason,
          actorAccountId: actor.accountId,
          now: options.now?.()
        });
      } catch (error) {
        console.error(`[bookings] Service time change failed for ${bookingId}: ${error instanceof Error ? error.message : "unknown error"}`);
        return res.redirect(303, `${redirectBase}?notice=service-time-failed`);
      }
      if (result.status === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result.status === "changed"
        ? (result.paymentLinkResent
          ? "service-time-changed-link-sent"
          : result.outcome === "unchanged" ? "service-time-changed" : `service-time-changed-${result.outcome}`)
        : `service-time-${result.status}`;
      return res.redirect(303, `${redirectBase}?notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/payment-method", requireAdminSession, amendRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const paymentMethod = typeof req.body?.paymentMethod === "string" ? req.body.paymentMethod.trim() : "";
      const redirectBase = `/bookings/${encodeURIComponent(bookingId)}`;
      let result;
      try {
        result = await changeSavedPaymentMethod({
          bookingId,
          paymentMethod,
          actorAccountId: actor.accountId
        });
      } catch (error) {
        console.error(`[bookings] Payment method change failed for ${bookingId}: ${error instanceof Error ? error.message : "unknown error"}`);
        return res.redirect(303, `${redirectBase}?notice=payment-method-failed`);
      }
      if (result.status === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result.status === "changed" ? "payment-method-changed" : `payment-method-${result.status}`;
      return res.redirect(303, `${redirectBase}?notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  const paymentRecoveryRedirect = (req: Request, bookingId: string, notice: string): string =>
    req.body?.returnTo === "dashboard"
      ? `/dashboard?notice=${notice}`
      : `/bookings/${encodeURIComponent(bookingId)}?notice=${notice}`;

  router.post("/bookings/:bookingId/reinstate", requireAdminSession, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const result = await reinstateSavedBooking({
        bookingId,
        actorId: actor.accountId,
        now: options.now?.()
      });
      if (result.status === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      if (result.status === "refused") {
        const reason = encodeURIComponent(result.reason.slice(0, 300));
        return res.redirect(303, `${paymentRecoveryRedirect(req, bookingId, "reinstate-refused")}&reason=${reason}`);
      }
      return res.redirect(303, paymentRecoveryRedirect(req, bookingId, result.linkSent ? "reinstated" : "reinstated-link-failed"));
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/send-payment-link", requireAdminSession, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const result = await sendSavedNewPaymentLink({
        bookingId,
        actorId: actor.accountId,
        now: options.now?.()
      });
      if (result.status === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      if (result.status === "refused") {
        const reason = encodeURIComponent(result.reason.slice(0, 300));
        return res.redirect(303, `${paymentRecoveryRedirect(req, bookingId, "new-link-refused")}&reason=${reason}`);
      }
      return res.redirect(303, paymentRecoveryRedirect(req, bookingId, result.status === "sent" ? "new-link-sent" : "new-link-failed"));
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/payment-expiry/dismiss", requireAdminSession, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const result = await dismissPaymentExpired({
        bookingId,
        actorId: actor.accountId,
        now: options.now?.()
      });
      return res.redirect(303, paymentRecoveryRedirect(req, bookingId, result === "dismissed" ? "payment-expiry-dismissed" : "payment-expiry-not-pending"));
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/mark-paid", requireAdminSession, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const requestedView = typeof req.body?.view === "string" ? req.body.view : "";
      const view: BookingDashboardView = BOOKING_DASHBOARD_VIEWS.includes(requestedView as BookingDashboardView)
        ? requestedView as BookingDashboardView
        : "today";
      const search = typeof req.body?.search === "string" ? req.body.search.trim().slice(0, 100) : "";
      const queryString = new URLSearchParams({ view, ...(search ? { search } : {}) }).toString();
      const result = await markBookingPaidManually({
        bookingId,
        actorAccountId: actor.accountId
      });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result === "marked-paid" ? "payment-marked-paid" : "payment-not-payable";
      return res.redirect(303, `/bookings?${queryString}&notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post("/bookings/:bookingId/status", requireAdminSession, statusRateLimit, csrfGuard, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
      const requestedStatus = typeof req.body?.status === "string" ? req.body.status : "";
      const status = BOOKING_WORKFLOW_STATUSES.includes(requestedStatus as BookingWorkflowStatus)
        ? requestedStatus as BookingWorkflowStatus
        : null;
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const requestedView = typeof req.body?.view === "string" ? req.body.view : "";
      const view: BookingDashboardView = BOOKING_DASHBOARD_VIEWS.includes(requestedView as BookingDashboardView)
        ? requestedView as BookingDashboardView
        : "today";
      const search = typeof req.body?.search === "string" ? req.body.search.trim().slice(0, 100) : "";
      const queryString = new URLSearchParams({ view, ...(search ? { search } : {}) }).toString();
      if (!status) return res.redirect(303, `/bookings?${queryString}&notice=status-invalid`);
      if (status === "Cancelled" && !reason) {
        return res.redirect(303, `/bookings?${queryString}&error=cancel-reason-required`);
      }
      if (status === "Cancelled" && reason.length > 500) {
        return res.redirect(303, `/bookings?${queryString}&error=cancel-reason-too-long`);
      }
      const result = await changeSavedBookingStatus({
        bookingId,
        status,
        reason,
        actorId: actor.accountId
      });
      if (result === "not-found") return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
      const notice = result === "updated" ? "status-updated" : result === "unchanged" ? "status-unchanged" : "status-not-changed";
      return res.redirect(303, `/bookings?${queryString}&notice=${notice}`);
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/bookings/:bookingId/driver-ics",
    requireBookingReadSession,
    notificationRateLimit,
    csrfGuard,
    async (req, res, next) => {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = String(req.params.bookingId);
      try {
        await queueDriverIcs({ bookingId, actorId: actor.accountId });
        return res.redirect(303, `/bookings/${encodeURIComponent(bookingId)}?notice=driver-ics-queued`);
      } catch (error) {
        if (error instanceof DriverIcsError) {
          if (error.code === "not-found") {
            return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
          }
          return res.redirect(303, `/bookings/${encodeURIComponent(bookingId)}?notice=driver-ics-${error.code}`);
        }
        return next(error);
      }
    }
  );

  router.post(
    "/bookings/:bookingId/notifications/:kind/:channel/resend",
    requireBookingReadSession,
    notificationRateLimit,
    csrfGuard,
    async (req, res, next) => {
      const actor = res.locals.bookingActor as BookingActor;
      const bookingId = String(req.params.bookingId);
      const kind = String(req.params.kind);
      const channel = String(req.params.channel);
      const validKind = ["booking_received", "payment_link", "driver_assignment"].includes(kind);
      if (!validKind || (channel !== "email" && channel !== "whatsapp")) {
        return res.redirect(303, `/bookings/${encodeURIComponent(bookingId)}?notice=notification-invalid`);
      }
      try {
        await resendNotification({
          bookingId,
          kind: kind as BookingNotificationKind,
          channel: channel as BookingNotificationChannel,
          actorId: actor.accountId
        });
        return res.redirect(303, `/bookings/${encodeURIComponent(bookingId)}?notice=notification-queued`);
      } catch (error) {
        if (error instanceof BookingNotificationError) {
          if (error.code === "not-found") {
            return res.status(404).render("pages/unavailable", { title: "Not found", appTitle: options.appTitle });
          }
          return res.redirect(303, `/bookings/${encodeURIComponent(bookingId)}?notice=notification-${error.code}`);
        }
        return next(error);
      }
    }
  );

  router.get("/bookings/:bookingId", requireBookingReadSession, async (req, res, next) => {
    try {
      const actor = res.locals.bookingActor as BookingActor;
      const booking = await loadBooking(String(req.params.bookingId));
      if (!booking) return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      const returnBookingId = typeof req.query.returnBookingId === "string" && /^[0-9a-f-]{36}$/i.test(req.query.returnBookingId)
        ? req.query.returnBookingId : null;
      const returnBookingReference = returnBookingId && typeof req.query.returnBookingReference === "string"
        ? req.query.returnBookingReference.slice(0, 40) : null;
      const maps = mapConfiguration();
      const session = await loadSession(req.headers.cookie);
      const counts = Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, booking.counts[field] ?? 0])) as Parameters<typeof cargoSummary>[0];
      const auditEntries = await loadBookingAudit({ bookingId: booking.id, limit: 200 });
      const paymentRecovery = await loadPaymentRecoveryState(booking.id, options.now?.() ?? new Date()).catch((error) => {
        console.error(`[bookings] Payment recovery state failed for ${booking.id}: ${error instanceof Error ? error.message : "unknown error"}`);
        return { canReinstate: false, reinstateBlockedReason: null, canSendNewLink: false, paymentExpiredPending: false };
      });
      const reasonQuery = typeof req.query.reason === "string" ? req.query.reason.slice(0, 300) : "";
      return res.render("pages/bookings/detail", {
        paymentRecovery,
        noticeReason: reasonQuery,
        auditEntries,
        title: `Booking ${booking.reference}`,
        appTitle: options.appTitle,
        email: actor.email,
        canManageBooking: session.user?.roles.includes("admin") ?? false,
        enabledPaymentMethods: await listEnabledPaymentMethods(),
        canResendNotifications: session.user?.roles.some((role) => role === "admin" || role === "dispatcher") ?? false,
        booking,
        returnBookingId,
        returnBookingReference,
        notice: typeof req.query.notice === "string" ? req.query.notice : "",
        createdAtDisplay: formatEuropeanDateTime(booking.createdAt, booking.serviceTimezone ?? SERVICE_TIMEZONE),
        formatEuropeanDate,
        format24HourTime,
        formatEuropeanDateTime,
        serviceTimezone: booking.serviceTimezone ?? SERVICE_TIMEZONE,
        cargoSummaryText: cargoSummary(counts, booking.childSeatRequired === true, booking.boosterRequired === true),
        mapsBrowserApiKey: maps.browserApiKey ?? "",
        mapsMapId: maps.mapId ?? "",
        customerQuote: booking.price ? buildCustomerQuote(booking.price) : null,
        liveStatusTargets: liveStatusOverrideTargets(booking.liveStatus),
        liveStatusCanReset: liveStatusResetAllowed(booking.liveStatus)
      });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
