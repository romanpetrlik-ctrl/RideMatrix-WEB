import { Router, type Response } from "express";
import {
  createBusinessCustomer,
  getBusinessCustomer,
  updateBusinessCustomer,
  validateBusinessCustomer,
  type BusinessCustomerInput,
  type BusinessFieldError
} from "../services/business-customers";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { requireCsrfToken } from "../middleware/csrf";
import { lookupCompany, searchCompanies } from "../services/companies-house";
import { getCompaniesHouseApiKey } from "../services/companies-house-settings";
import { noStoreProtectedResponse } from "../middleware/no-store";
import { getSessionAccount, type SessionAccount } from "../services/api";
import {
  MissingRequiredColumnsError,
  importCabcherBookings,
  listImportBatches
} from "../services/cabcher-import";
import {
  buildCustomerAddress,
  buildCustomerAddressFormData,
  hasStructuredCustomerAddress,
  normalizeCustomerAddressFallback,
  parseCustomerCoordinate
} from "../services/customer-addresses";
import {
  CUSTOMER_DEFAULT_PER_PAGE,
  CUSTOMER_PER_PAGE_OPTIONS,
  CUSTOMER_STATUS_OPTIONS,
  CustomerRecord,
  CustomerStatus,
  DuplicateActiveCustomerEmailError,
  InvalidCustomerDiscountError,
  createCustomer,
  deleteCustomer,
  getCustomerById,
  getCustomerCount,
  listRecentBookingsForCustomer,
  listCustomers,
  normalizeCustomerDiscountPercentage,
  updateCustomer
} from "../services/customers";
import { formatEuropeanDate, formatEuropeanDateTime } from "../services/date-time-format";
import {
  getPhoneCountry,
  getPhoneDisplayValue,
  getPhoneTelHref,
  getWhatsAppHref,
  normalizePhoneToE164
} from "../services/phone-numbers";
import { getMapService, isValidGeoPoint, readMapConfiguration, toMapView, type MapView } from "../services/maps";
import { isChildWindowLayout } from "../middleware/layout-context";
import {
  BookingAssignmentError,
  assignBookingWithLicensing,
  getBookingAssignmentPage,
  unassignBookingVehicle,
  VEHICLE_LICENSE_TYPES,
  type VehicleLicenseType
} from "../services/licensing";
import {
  CustomerPortalAccessError,
  enableCustomerPortalAccess,
  getCustomerPortalAccessStatus,
  revokeCustomerPortalAccess
} from "../services/customer-portal";

type CustomersRouterOptions = {
  appTitle: string;
  loadSession?: (cookieHeader?: string) => Promise<SessionAccount>;
  getCustomerById?: typeof getCustomerById;
  listCustomers?: typeof listCustomers;
  getCustomerCount?: typeof getCustomerCount;
  listRecentBookingsForCustomer?: typeof listRecentBookingsForCustomer;
  createCustomer?: typeof createCustomer;
  updateCustomer?: typeof updateCustomer;
  createBusinessCustomer?: typeof createBusinessCustomer;
  getBusinessCustomer?: typeof getBusinessCustomer;
  updateBusinessCustomer?: typeof updateBusinessCustomer;
  getPortalAccessStatus?: typeof getCustomerPortalAccessStatus;
  enablePortalAccess?: typeof enableCustomerPortalAccess;
  revokePortalAccess?: typeof revokeCustomerPortalAccess;
};

type NoticeTone = "warning" | "critical";

type PageNotice = {
  message: string;
  tone: NoticeTone;
};

type CustomerStatusTab = {
  label: string;
  href: string;
  isActive: boolean;
};

type PaginationLink = {
  href: string;
  label: string;
  isActive: boolean;
};

type PaginationModel = {
  currentPage: number;
  totalPages: number;
  totalRecords: number;
  startRecord: number;
  endRecord: number;
  previousHref: string | null;
  nextHref: string | null;
  pageLinks: PaginationLink[];
};

function getRoleLabel(role: string): string {
  return role === "admin" ? "Administration" : role;
}

function formatDate(value: string | null): string {
  if (!value) {
    return "—";
  }
  return formatEuropeanDate(value);
}

function formatBookingDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)
    ? formatEuropeanDateTime(value)
    : formatEuropeanDate(value);
}

async function loadRecentBookings(
  customerId: string,
  listRecentBookings = listRecentBookingsForCustomer
): Promise<{
  bookings: Array<{
    id: string;
    reference: string;
    serviceDate: string;
    pickup: string;
    dropoff: string;
    status: "Scheduled" | "New" | "Accepted" | "Driver assigned" | "Completed" | "Cancelled" | "No Show";
    formattedServiceDate: string;
  }>;
  error: boolean;
}> {
  try {
    const bookings = await listRecentBookingsForCustomer(customerId);
    return {
      bookings: bookings.map((booking) => ({
        ...booking,
        formattedServiceDate: formatBookingDate(booking.serviceDate)
      })),
      error: false
    };
  } catch {
    return { bookings: [], error: true };
  }
}

function formatDateTime(value: string | null): string {
  if (!value) {
    return "Never";
  }
  return formatEuropeanDateTime(value);
}

function countryFlag(isoCode: string | undefined): string {
  return isoCode
    ? isoCode.toUpperCase().replace(/[A-Z]/g, (letter) => String.fromCodePoint(letter.charCodeAt(0) + 127397))
    : "🌐";
}

function getLastBookingAt(customer: CustomerRecord): string | null {
  return customer.lastBookingAt || customer.bookings.reduce<string | null>(
    (latest, booking) => (!latest || booking.serviceDate > latest ? booking.serviceDate : latest),
    null
  );
}

function resolveReturnTo(returnTo: unknown, fallback: string): string {
  const value = String(returnTo || "").trim();
  if (!value.startsWith("/")) {
    return fallback;
  }

  if (value.startsWith("//") || value.startsWith("/\\")) {
    return fallback;
  }

  try {
    const resolvedUrl = new URL(value, "http://localhost");
    const safePath = `${resolvedUrl.pathname}${resolvedUrl.search}`;

    if (!safePath.startsWith("/customers")) {
      return fallback;
    }

    return safePath;
  } catch {
    return fallback;
  }
}

function buildCustomersListHref(params: {
  search?: string;
  status?: CustomerStatus;
  page?: number;
  perPage?: number;
  notice?: string;
}): string {
  const searchParams = new URLSearchParams();

  if (params.search) {
    searchParams.set("q", params.search);
  }

  if (params.status && params.status !== "all") {
    searchParams.set("status", params.status);
  }

  if (params.page && params.page > 1) {
    searchParams.set("page", String(params.page));
  }

  if (params.perPage && params.perPage !== CUSTOMER_DEFAULT_PER_PAGE) {
    searchParams.set("perPage", String(params.perPage));
  }

  if (params.notice) {
    searchParams.set("notice", params.notice);
  }

  const query = searchParams.toString();
  return query ? `/customers?${query}` : "/customers";
}

function buildCustomerHref(customerId: string, params: { returnTo?: string; notice?: string; layout?: "child" }): string {
  const searchParams = new URLSearchParams();

  if (params.returnTo) {
    searchParams.set("returnTo", params.returnTo);
  }

  if (params.notice) {
    searchParams.set("notice", params.notice);
  }

  if (params.layout) {
    searchParams.set("layout", params.layout);
  }

  const query = searchParams.toString();
  return query ? `/customers/${customerId}?${query}` : `/customers/${customerId}`;
}

function buildCustomerBookingsHref(customerId: string, returnTo?: string, notice?: string, layout?: "child"): string {
  const searchParams = new URLSearchParams();

  if (returnTo) {
    searchParams.set("returnTo", returnTo);
  }

  if (notice) {
    searchParams.set("notice", notice);
  }

  if (layout) {
    searchParams.set("layout", layout);
  }

  const query = searchParams.toString();
  return query ? `/customers/${customerId}/bookings?${query}` : `/customers/${customerId}/bookings`;
}

function buildCustomerEditHref(customerId: string, returnTo?: string, layout?: "child"): string {
  const searchParams = new URLSearchParams();

  if (returnTo) {
    searchParams.set("returnTo", returnTo);
  }

  if (layout) {
    searchParams.set("layout", layout);
  }

  const query = searchParams.toString();
  return query ? `/customers/${customerId}/edit?${query}` : `/customers/${customerId}/edit`;
}

function getStatusTabs(search: string, page: number, perPage: number, activeStatus: CustomerStatus): CustomerStatusTab[] {
  return CUSTOMER_STATUS_OPTIONS.map((status) => ({
    label: status === "all" ? "All" : status,
    href: buildCustomersListHref({
      search,
      status,
      page: status === activeStatus ? page : 1,
      perPage
    }),
    isActive: status === activeStatus
  }));
}

function getPagination(search: string, status: CustomerStatus, currentPage: number, totalPages: number, perPage: number, totalRecords: number): PaginationModel {
  const startRecord = totalRecords === 0 ? 0 : (currentPage - 1) * perPage + 1;
  const endRecord = totalRecords === 0 ? 0 : Math.min(totalRecords, currentPage * perPage);
  const pageLinks: PaginationLink[] = [];

  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
    pageLinks.push({
      href: buildCustomersListHref({ search, status, page: pageNumber, perPage }),
      label: String(pageNumber),
      isActive: pageNumber === currentPage
    });
  }

  return {
    currentPage,
    totalPages,
    totalRecords,
    startRecord,
    endRecord,
    previousHref:
      currentPage > 1
        ? buildCustomersListHref({ search, status, page: currentPage - 1, perPage })
        : null,
    nextHref:
      currentPage < totalPages
        ? buildCustomersListHref({ search, status, page: currentPage + 1, perPage })
        : null,
    pageLinks
  };
}

function getNotice(code: unknown, customer?: CustomerRecord): PageNotice | undefined {
  const name = customer ? customer.source === "business" ? customer.company || customer.givenName : `${customer.surname}, ${customer.givenName}` : "This customer";

  switch (String(code || "")) {
    case "customer-created":
      return {
        tone: "warning",
        message: `${name} has been created successfully.`
      };
    case "customer-updated":
      return {
        tone: "warning",
        message: `${name} has been updated successfully.`
      };
    case "new-customer":
      return {
        tone: "warning",
        message: "New Customer is visible in the workflow, but the creation form is not connected to backend persistence yet."
      };
    case "suspend-customer":
      return {
        tone: "warning",
        message: `${name} has been suspended. The status change is reversible.`
      };
    case "reactivate-customer":
      return {
        tone: "warning",
        message: `${name} has been reactivated.`
      };
    case "customer-deleted":
      return {
        tone: "warning",
        message: "The customer profile has been deleted. Booking history is retained for compliance."
      };
    case "delete-customer":
      return {
        tone: "critical",
        message: `${name} could not be deleted.`
      };
    case "portal-access-enabled":
      return {
        tone: "warning",
        message: `Customer portal access is enabled for ${name}. They can now request a sign-in link.`
      };
    case "portal-access-revoked":
      return {
        tone: "warning",
        message: `Customer portal access has been revoked for ${name}.`
      };
    default:
      return undefined;
  }
}

function getPortalAccessErrorMessage(code: unknown): string | undefined {
  switch (String(code || "")) {
    case "customer-not-active":
      return "Portal access can only be enabled for an active customer profile.";
    case "missing-contact-email":
      return "Portal access requires a customer or booking-manager email address.";
    case "invalid-contact-email":
      return "The customer or booking-manager email address is invalid. Correct the CRM contact details first.";
    case "ambiguous-contact-email":
      return "This email does not identify exactly one active customer profile. Resolve duplicate customer records first.";
    case "customer-already-linked":
      return "This customer profile is already linked to a different sign-in account.";
    case "user-already-linked":
      return "This sign-in account is already linked to a different customer profile.";
    case "customer-role-unavailable":
      return "The customer sign-in role is not configured. Contact system support.";
    default:
      return undefined;
  }
}

async function requireAdminSession(
  cookieHeader: string | undefined,
  loadSession: (cookieHeader?: string) => Promise<SessionAccount>
): Promise<{ id: string; email: string }> {
  const session = await loadSession(cookieHeader);

  if (!session.authenticated || !session.user) {
    throw new Error("unauthenticated");
  }

  const roles = Array.isArray(session.user.roles) ? session.user.roles : [];

  if (!roles.includes("admin")) {
    throw new Error("forbidden");
  }

  return {
    id: session.user.id,
    email: session.user.email
  };
}

function isValidEmail(email: string): boolean {
  const at = email.indexOf("@");
  if (at < 1) return false;
  const domain = email.slice(at + 1);
  const dot = domain.indexOf(".");
  return dot > 0 && dot < domain.length - 1;
}

function shouldValidateStructuredAddress(
  formData: {
    houseNameNumber: string;
    addressLine1: string;
    addressLine2: string;
    addressLine3: string;
    cityTown: string;
    postcode: string;
  },
  requireStructuredAddress: boolean
): boolean {
  return requireStructuredAddress || hasStructuredCustomerAddress(formData);
}

function collectStructuredAddressErrors(
  formData: {
    houseNameNumber: string;
    addressLine1: string;
    addressLine2: string;
    addressLine3: string;
    cityTown: string;
    postcode: string;
  },
  requireStructuredAddress: boolean
): string[] {
  if (!shouldValidateStructuredAddress(formData, requireStructuredAddress)) {
    return [];
  }

  const errors: string[] = [];
  if (!formData.houseNameNumber) errors.push("House name / number is required.");
  if (!formData.addressLine1) errors.push("Address line 1 is required.");
  if (!formData.cityTown) errors.push("City / Town is required.");
  if (!formData.postcode) errors.push("Postcode is required.");
  return errors;
}

function toStructuredAddressPersistenceInput(formData: {
  houseNameNumber: string;
  addressLine1: string;
  addressLine2: string;
  addressLine3: string;
  cityTown: string;
  county: string;
  state: string;
  postcode: string;
}): {
  houseNameNumber: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  addressLine3: string | null;
  cityTown: string | null;
  county: string | null;
  state: string | null;
  postcode: string | null;
} {
  if (!hasStructuredCustomerAddress(formData)) {
    return {
      houseNameNumber: null,
      addressLine1: null,
      addressLine2: null,
      addressLine3: null,
      cityTown: null,
      county: null,
      state: null,
      postcode: null
    };
  }

  return {
    houseNameNumber: formData.houseNameNumber || null,
    addressLine1: formData.addressLine1 || null,
    addressLine2: formData.addressLine2 || null,
    addressLine3: formData.addressLine3 || null,
    cityTown: formData.cityTown || null,
    county: formData.county || null,
    state: formData.state || null,
    postcode: formData.postcode || null
  };
}

async function resolveCustomerAddressPersistence(formData: {
  address: string;
  addressSearch: string;
  houseNameNumber: string;
  addressLine1: string;
  addressLine2: string;
  addressLine3: string;
  cityTown: string;
  county: string;
  state: string;
  postcode: string;
  latitude: string;
  longitude: string;
}, existingCustomer?: CustomerRecord): Promise<{
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  geocodedAt: string | null;
  geocodeStatus: string | null;
}> {
  const canonicalAddress = buildCustomerAddress(formData);
  const fallbackAddress = normalizeCustomerAddressFallback(formData.addressSearch || formData.address);
  const address = canonicalAddress || fallbackAddress || null;

  if (!address) {
    return {
      address: null,
      latitude: null,
      longitude: null,
      geocodedAt: null,
      geocodeStatus: null
    };
  }

  const browserPoint = {
    latitude: parseCustomerCoordinate(formData.latitude),
    longitude: parseCustomerCoordinate(formData.longitude)
  };
  const existingAddress = existingCustomer
    ? buildCustomerAddress(existingCustomer) || normalizeCustomerAddressFallback(existingCustomer.address)
    : null;

  if (!isValidGeoPoint(browserPoint) && existingCustomer && address === existingAddress) {
    return {
      address,
      latitude: existingCustomer.latitude,
      longitude: existingCustomer.longitude,
      geocodedAt: existingCustomer.geocodedAt,
      geocodeStatus: existingCustomer.geocodeStatus
    };
  }

  try {
    const mapService = getMapService();
    if (isValidGeoPoint(browserPoint)) {
      return {
        address,
        latitude: browserPoint.latitude,
        longitude: browserPoint.longitude,
        geocodedAt: new Date().toISOString(),
        geocodeStatus: "client-place"
      };
    }

    const geocoded = await mapService.geocodeAddress(address);
    if (geocoded) {
      return {
        address,
        latitude: geocoded.point.latitude,
        longitude: geocoded.point.longitude,
        geocodedAt: new Date().toISOString(),
        geocodeStatus: geocoded.matchQuality || "exact"
      };
    }

    return {
      address,
      latitude: null,
      longitude: null,
      geocodedAt: new Date().toISOString(),
      geocodeStatus: mapService.enabled ? "no-result" : "disabled"
    };
  } catch {
    return {
      address,
      latitude: null,
      longitude: null,
      geocodedAt: null,
      geocodeStatus: "unavailable"
    };
  }
}

function getCustomerMapView(customer: CustomerRecord, business?: Awaited<ReturnType<typeof getBusinessCustomer>>): MapView | null {
  const mapConfiguration = readMapConfiguration();
  if (!mapConfiguration.enabled || !mapConfiguration.browserApiKey) {
    return null;
  }

  const point = customer.source === "business"
    ? {
      latitude: business?.registeredAddress.latitude ?? null,
      longitude: business?.registeredAddress.longitude ?? null
    }
    : { latitude: customer.latitude, longitude: customer.longitude };
  if (!isValidGeoPoint(point)) {
    return null;
  }

  return toMapView({
    formattedAddress: customer.source === "business" ? "Registered business address" : customer.address || "Customer address",
    point
  });
}

function getRegisterMapView(): MapView | null {
  const configuration = readMapConfiguration();
  if (!configuration.enabled || !configuration.browserApiKey || !isValidGeoPoint(configuration.defaultPoint)) {
    return null;
  }

  return {
    latitude: configuration.defaultPoint.latitude,
    longitude: configuration.defaultPoint.longitude,
    label: "Customer address",
    zoom: 14
  };
}

function businessEditFormData(business: BusinessCustomerInput, customerDiscountPercentage: string | null): Record<string, string> {
  const formData: Record<string, string> = {
    registeredName: business.registeredName,
    officePhone: getPhoneDisplayValue(business.officePhone) || business.officePhone,
    officeEmail: business.officeEmail,
    bookerFullName: business.bookerFullName,
    bookerEmail: business.bookerEmail,
    bookerPhone: getPhoneDisplayValue(business.bookerPhone) || business.bookerPhone,
    bookingAuthRequired: business.bookingAuthRequired ? "yes" : "no",
    bookingAuthChannel: business.bookingAuthChannel || "",
    accountsFullName: business.accountsFullName,
    accountsEmail: business.accountsEmail,
    accountsPhone: business.accountsPhone
      ? getPhoneDisplayValue(business.accountsPhone) || business.accountsPhone
      : "",
    customerDiscountPercentage: customerDiscountPercentage ?? ""
  };
  for (const prefix of ["registered", "operational"] as const) {
    const address = business[`${prefix}Address`];
    const addressText = [
      address.houseNameNumber, address.addressLine1, address.addressLine2, address.addressLine3,
      address.cityTown, address.county, address.state, address.postcode, address.country
    ].filter((part, index, parts) => part && parts.indexOf(part) === index).join(", ");
    formData[`${prefix}AddressSearch`] = addressText;
    formData[`${prefix}Address`] = addressText;
    for (const [field, value] of Object.entries(address)) {
      formData[`${prefix}${field[0].toUpperCase()}${field.slice(1)}`] = value === null ? "" : String(value);
    }
  }
  return formData;
}

function renderBusinessEditPage(
  response: Response,
  options: {
    appTitle: string;
    email: string;
    customer: CustomerRecord;
    backToCustomersHref: string;
    isChildWindow: boolean;
    formData: Record<string, string>;
    errors?: string[];
    fieldErrors?: BusinessFieldError[];
    status?: number;
  }
): void {
  const layout = options.isChildWindow ? "child" : undefined;
  const mapConfiguration = readMapConfiguration();
  response.status(options.status ?? 200).render("pages/customers/business-edit", {
    title: `Edit ${options.customer.company || options.customer.givenName}`,
    appTitle: options.appTitle,
    email: options.email,
    customer: options.customer,
    backToCustomersHref: options.backToCustomersHref,
    cancelHref: buildCustomerHref(options.customer.id, {
      returnTo: options.backToCustomersHref,
      layout
    }),
    editActionHref: buildCustomerEditHref(options.customer.id, options.backToCustomersHref, layout),
    isChildWindow: options.isChildWindow,
    formData: options.formData,
    errors: options.errors ?? [],
    fieldErrors: options.fieldErrors ?? [],
    mapBrowserApiKey: mapConfiguration.browserApiKey
  });
}

export function createCustomersRouter(options: CustomersRouterOptions): Router {
  const router = Router();
  const companiesHouseRateLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  router.use(noStoreProtectedResponse);
  const upload = multer({ storage: multer.memoryStorage() });
  const loadSession = options.loadSession ?? getSessionAccount;
  const loadCustomerById = options.getCustomerById ?? getCustomerById;
  const loadCustomersList = options.listCustomers ?? listCustomers;
  const loadCustomerCount = options.getCustomerCount ?? getCustomerCount;
  const loadRecentBookingsForCustomerList = options.listRecentBookingsForCustomer ?? listRecentBookingsForCustomer;
  const saveCustomer = options.createCustomer ?? createCustomer;
  const saveCustomerUpdate = options.updateCustomer ?? updateCustomer;
  const saveBusinessCustomer = options.createBusinessCustomer ?? createBusinessCustomer;
  const loadBusinessCustomer = options.getBusinessCustomer ?? getBusinessCustomer;
  const saveBusinessCustomerUpdate = options.updateBusinessCustomer ?? updateBusinessCustomer;
  const loadPortalAccessStatus = options.getPortalAccessStatus ?? getCustomerPortalAccessStatus;
  const enablePortalAccess = options.enablePortalAccess ?? enableCustomerPortalAccess;
  const revokePortalAccess = options.revokePortalAccess ?? revokeCustomerPortalAccess;
  const bookingAssignmentRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false
  });
  const requireBookingAssignmentAdmin = async (req: any, res: any, next: any) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      res.locals.bookingAssignmentSession = session;
      return next();
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.redirect("/access");
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  };

  router.get("/customers/phone-preview", async (req, res, next) => {
    try {
      await requireAdminSession(req.headers.cookie, loadSession);
      const value = String(req.query.value || "");
      const normalized = normalizePhoneToE164(value);
      const country = getPhoneCountry(value);
      return res.json({
        valid: Boolean(normalized),
        normalized,
        display: normalized ? getPhoneDisplayValue(normalized) : null,
        country,
        telHref: normalized ? getPhoneTelHref(normalized) : null,
        whatsappHref: normalized ? getWhatsAppHref(normalized) : null
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.status(401).json({ valid: false });
      }
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).json({ valid: false });
      }
      return next(error);
    }
  });


  router.get("/customers", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const search = String(req.query.q || "").trim();
      const requestedStatus = String(req.query.status || "all");
      const status = CUSTOMER_STATUS_OPTIONS.includes(requestedStatus as CustomerStatus)
        ? (requestedStatus as CustomerStatus)
        : "all";
      const requestedPage = Number.parseInt(String(req.query.page || "1"), 10);
      const requestedPerPage = Number.parseInt(String(req.query.perPage || CUSTOMER_DEFAULT_PER_PAGE), 10);
      const result = await loadCustomersList({
        search,
        status,
        page: Number.isFinite(requestedPage) ? requestedPage : 1,
        perPage: Number.isFinite(requestedPerPage) ? requestedPerPage : CUSTOMER_DEFAULT_PER_PAGE
      });
      const customerCount = await loadCustomerCount();

      const pagination = getPagination(search, status, result.page, result.totalPages, result.perPage, result.totalRecords);

      return res.render("pages/customers/index", {
        title: "Customers",
        appTitle: options.appTitle,
        email: session.email,
        customers: result.customers.map((customer) => ({
          ...customer,
          formattedCreatedAt: formatDate(customer.createdAt),
          formattedLastLoginAt: formatDateTime(customer.lastLoginAt),
          formattedLastBookingAt: formatDateTime(getLastBookingAt(customer)),
          detailHref: buildCustomerHref(customer.id, {
            returnTo: buildCustomersListHref({
              search,
              status,
              page: result.page,
              perPage: result.perPage
            }),
            layout: "child"
          }),
          editHref: buildCustomerEditHref(
            customer.id,
            buildCustomersListHref({
              search,
              status,
              page: result.page,
              perPage: result.perPage
            })
          ),
          deleteHref: `/customers/${customer.id}/delete?returnTo=${encodeURIComponent(
            buildCustomersListHref({
              search,
              status,
              page: result.page,
              perPage: result.perPage
            })
          )}`
        })),
        customerCount,
        hasSearchFilters: Boolean(search || status !== "all"),
        notice: getNotice(req.query.notice),
        pagination,
        search,
        status,
        perPage: result.perPage,
        perPageOptions: CUSTOMER_PER_PAGE_OPTIONS,
        statusTabs: getStatusTabs(search, result.page, result.perPage, status)
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.get("/customers/import", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const batches = await listImportBatches();

      return res.render("pages/customers/import", {
        title: "Customers Import",
        appTitle: options.appTitle,
        email: session.email,
        latestBatches: batches.slice(0, 5),
        summary: null,
        errors: []
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  // The CSRF token of a multipart submission is only readable once multer has
  // parsed the body, so validation runs here instead of in the global middleware.
  const importCsrfGuard = requireCsrfToken({ appTitle: options.appTitle });

  router.get("/customers/companies-house/search", companiesHouseRateLimit, async (req, res, next) => {
    try {
      await requireAdminSession(req.headers.cookie, loadSession);
      const outcome = await searchCompanies({
        query: typeof req.query.q === "string" ? req.query.q : "",
        apiKey: await getCompaniesHouseApiKey()
      });
      if (outcome.status === "found") return res.json({ ok: true, results: outcome.results });
      const messages: Record<string, string> = {
        "too-short": "Type at least 3 letters of the company name.",
        "not-configured": "The Companies House API key is not set. Add it in Settings → Booking integrations.",
        "rate-limited": "Companies House is busy. Try again in a few minutes.",
        "failed": "Companies House could not be reached. Enter the details manually."
      };
      return res.json({ ok: false, message: messages[outcome.status] });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.status(401).json({ ok: false, message: "Sign in again." });
      if (error instanceof Error && error.message === "forbidden") return res.status(403).json({ ok: false, message: "Not allowed." });
      return next(error);
    }
  });

  router.get("/customers/companies-house/:companyNumber", companiesHouseRateLimit, async (req, res, next) => {
    try {
      await requireAdminSession(req.headers.cookie, loadSession);
      const result = await lookupCompany({
        companyNumber: String(req.params.companyNumber),
        apiKey: await getCompaniesHouseApiKey()
      });
      if (result.status === "found") return res.json({ ok: true, company: result });
      const messages: Record<string, string> = {
        "invalid-number": "Enter a company number of 6 to 8 letters or digits.",
        "not-found": "Companies House has no company with this number.",
        "rate-limited": "Companies House is busy. Try again in a few minutes.",
        "not-configured": "The Companies House API key is not set. Add it in Settings → Booking integrations.",
        "failed": "Companies House could not be reached. Enter the details manually."
      };
      return res.status(result.status === "invalid-number" ? 422 : 200).json({ ok: false, message: messages[result.status] });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.status(401).json({ ok: false, message: "Sign in again." });
      if (error instanceof Error && error.message === "forbidden") return res.status(403).json({ ok: false, message: "Not allowed." });
      return next(error);
    }
  });

  router.post("/customers/import", upload.single("bookingsCsv"), importCsrfGuard, async (req, res, next) => {
    let sessionContext: { email: string } | null = null;

    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      sessionContext = session;
      const uploadedFile = req.file;

      if (!uploadedFile || !uploadedFile.buffer || uploadedFile.size === 0) {
        const batches = await listImportBatches();
        return res.status(400).render("pages/customers/import", {
          title: "Customers Import",
          appTitle: options.appTitle,
          email: session.email,
          latestBatches: batches.slice(0, 5),
          summary: null,
          errors: ["Please upload a non-empty CSV file."]
        });
      }

      const result = await importCabcherBookings({
        csvContent: uploadedFile.buffer.toString("utf-8"),
        originalFilename: uploadedFile.originalname,
        uploadedBy: session.email
      });
      const batches = await listImportBatches();

      return res.render("pages/customers/import", {
        title: "Customers Import",
        appTitle: options.appTitle,
        email: session.email,
        latestBatches: batches.slice(0, 5),
        summary: result.summary,
        errors: []
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      if (error instanceof MissingRequiredColumnsError) {
        const batches = await listImportBatches().catch(() => []);
        return res.status(400).render("pages/customers/import", {
          title: "Customers Import",
          appTitle: options.appTitle,
          email: sessionContext?.email || "",
          latestBatches: batches.slice(0, 5),
          summary: null,
          errors: [`Missing required columns: ${error.missingColumns.join(", ")}`]
        });
      }

      return next(error);
      }
    }
  );


  router.get("/customers/register", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const requestedType = String(req.query.type || "").trim().toLowerCase();
      const customerType = requestedType === "private" || requestedType === "business" ? requestedType : "";
      const mapConfiguration = readMapConfiguration();

      return res.render("pages/customers/register", {
        title: "New Customer",
        appTitle: options.appTitle,
        email: session.email,
        customerType,
        formData: {},
        errors: [],
        mapView: getRegisterMapView(),
        mapBrowserApiKey: mapConfiguration.browserApiKey,
        mapId: mapConfiguration.mapId
      });

    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.post("/customers/register", async (req, res, next) => {
    let sessionContext: { email: string } | null = null;

    try {
      sessionContext = await requireAdminSession(req.headers.cookie, loadSession);
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }

    if (req.body.customerType === "business") {
      const validation = validateBusinessCustomer(req.body);
      const renderBusinessForm = (status: number, fieldErrors: BusinessFieldError[]) => {
        const configuration = readMapConfiguration();
        return res.status(status).render("pages/customers/register", {
          title: "New Business Customer",
          appTitle: options.appTitle,
          email: sessionContext.email,
          customerType: "business",
          formData: validation.data,
          errors: fieldErrors.map((error) => error.message),
          fieldErrors,
          mapView: getRegisterMapView(),
          mapBrowserApiKey: configuration.browserApiKey,
          mapId: configuration.mapId
        });
      };
      if (validation.errors.length || !validation.input) {
        return renderBusinessForm(400, validation.fieldErrors);
      }
      try {
        const customer = await saveBusinessCustomer(validation.input);
        return res.redirect(buildCustomerHref(customer.id, { notice: "customer-created", returnTo: "/customers" }));
      } catch (error) {
        if (error instanceof DuplicateActiveCustomerEmailError) {
          return renderBusinessForm(409, [
            { field: "officeEmail", message: "An active customer with this email address already exists." }
          ]);
        }
        return next(error);
      }
    }

    const registerFormData = {
      title: String(req.body.title || "").trim(),
      givenName: String(req.body.givenName || "").trim(),
      surname: String(req.body.surname || "").trim(),
      email: String(req.body.email || "").trim(),
      phone: String(req.body.phone || "").trim(),
      company: String(req.body.company || "").trim(),
      addressSearch: String(req.body.addressSearch || req.body.address || "").trim(),
      houseNameNumber: String(req.body.houseNameNumber || "").trim(),
      addressLine1: String(req.body.addressLine1 || "").trim(),
      addressLine2: String(req.body.addressLine2 || "").trim(),
      addressLine3: String(req.body.addressLine3 || "").trim(),
      cityTown: String(req.body.cityTown || "").trim(),
      county: String(req.body.county || "").trim(),
      state: String(req.body.state || "").trim(),
      postcode: String(req.body.postcode || "").trim(),
      address: String(req.body.address || "").trim(),
      latitude: String(req.body.latitude || "").trim(),
      longitude: String(req.body.longitude || "").trim(),
      notes: String(req.body.notes || "").trim(),
      preferredContact: String(req.body.preferredContact || "Unknown"),
      customerDiscountPercentage: typeof req.body.customerDiscountPercentage === "string" ? req.body.customerDiscountPercentage.trim() : ""
    };

    const registerErrors: string[] = [];

    if (!registerFormData.givenName) registerErrors.push("First name is required.");
    if (!registerFormData.surname) registerErrors.push("Surname is required.");
    registerErrors.push(...collectStructuredAddressErrors(registerFormData, true));
    if (registerFormData.email && !isValidEmail(registerFormData.email)) {
      registerErrors.push("Email address is not valid.");
    }
    const normalizedPhone = normalizePhoneToE164(registerFormData.phone);
    if (!registerFormData.phone) {
      registerErrors.push("Phone number is required.");
    } else if (!normalizedPhone) {
      registerErrors.push("Phone number is not valid.");
    }
    let customerDiscountPercentage: string | null = null;
    try {
      customerDiscountPercentage = normalizeCustomerDiscountPercentage(registerFormData.customerDiscountPercentage);
    } catch (error) {
      if (!(error instanceof InvalidCustomerDiscountError)) throw error;
      registerErrors.push(error.message);
    }

    if (registerErrors.length > 0) {
      const mapConfiguration = readMapConfiguration();
      return res.status(400).render("pages/customers/register", {
        title: "New Customer",
        appTitle: options.appTitle,
        email: sessionContext.email,
        customerType: "private",
        formData: registerFormData,
        errors: registerErrors,
        mapView: getRegisterMapView(),
        mapBrowserApiKey: mapConfiguration.browserApiKey,
        mapId: mapConfiguration.mapId
      });
    }

    try {
      const addressData = await resolveCustomerAddressPersistence(registerFormData);
      const structuredAddress = toStructuredAddressPersistenceInput(registerFormData);
      const newCustomer = await saveCustomer({
        title: registerFormData.title || null,
        givenName: registerFormData.givenName,
        surname: registerFormData.surname,
        email: registerFormData.email || null,
        phone: normalizedPhone,
        company: registerFormData.company || null,
        address: addressData.address,
        ...structuredAddress,
        latitude: addressData.latitude,
        longitude: addressData.longitude,
        geocodedAt: addressData.geocodedAt,
        geocodeStatus: addressData.geocodeStatus,
        notes: registerFormData.notes || null,
        customerDiscountPercentage,
        preferredContact: ["WhatsApp", "Email", "Phone", "Unknown"].includes(registerFormData.preferredContact)
          ? (registerFormData.preferredContact as "WhatsApp" | "Email" | "Phone" | "Unknown")
          : "Unknown"
      });

      return res.redirect(
        buildCustomerHref(newCustomer.id, { notice: "customer-created", returnTo: "/customers" })
      );
    } catch (err) {
      if (err instanceof DuplicateActiveCustomerEmailError) {
        const mapConfiguration = readMapConfiguration();
        return res.status(409).render("pages/customers/register", {
          title: "New Customer",
          appTitle: options.appTitle,
          email: sessionContext.email,
          customerType: "private",
          formData: registerFormData,
          errors: ["An active customer with this email address already exists."],
          mapView: getRegisterMapView(),
          mapBrowserApiKey: mapConfiguration.browserApiKey,
          mapId: mapConfiguration.mapId
        });
      }

      return next(err);
    }
  });

  router.get("/customers/:customerId", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const backToCustomersHref = resolveReturnTo(req.query.returnTo, "/customers");
      const isChildWindow = isChildWindowLayout(req.query.layout);

      if (String(req.query.notice || "") === "edit-customer") {
        return res.redirect(
          buildCustomerEditHref(customer.id, backToCustomersHref, isChildWindow ? "child" : undefined)
        );
      }

      const business = customer.source === "business" ? await loadBusinessCustomer(customer.id) : null;
      const portalAccess = await loadPortalAccessStatus(customer.id);
      const detailViewModel = {
        title: customer.source === "business" ? customer.company || customer.givenName : `${customer.surname}, ${customer.givenName}`,
        appTitle: options.appTitle,
        email: session.email,
        business,
        portalAccess,
        portalAccessError: getPortalAccessErrorMessage(req.query.portalError),
        customer: {
          ...customer,
          formattedCreatedAt: formatDate(customer.createdAt),
          formattedLastLoginAt: formatDateTime(customer.lastLoginAt),
          bookings: customer.bookings.map((booking) => ({
            ...booking,
            formattedServiceDate: formatBookingDate(booking.serviceDate)
          })),
          phoneDisplay: customer.phone ? getPhoneDisplayValue(customer.phone) : null,
          phoneCountry: customer.phone ? getPhoneCountry(customer.phone) : null,
          phoneFlag: customer.phone ? countryFlag(getPhoneCountry(customer.phone)?.isoCode) : "🌐",
          telHref: customer.phone ? getPhoneTelHref(customer.phone) : null,
          whatsappHref: customer.phone ? getWhatsAppHref(customer.phone) : null,
          emailHref: customer.email ? `mailto:${customer.email}` : null,
          deleteHref: `/customers/${customer.id}/delete?returnTo=${encodeURIComponent(backToCustomersHref)}${isChildWindow ? "&layout=child" : ""}`,
          bookingsHref: buildCustomerBookingsHref(customer.id, backToCustomersHref, undefined, isChildWindow ? "child" : undefined),
          newBookingHref: `/bookings/new?customerId=${encodeURIComponent(customer.id)}`,
          editHref: buildCustomerEditHref(customer.id, backToCustomersHref, isChildWindow ? "child" : undefined),
          portalAccessActionHref: `/customers/${encodeURIComponent(customer.id)}/portal-access?returnTo=${encodeURIComponent(backToCustomersHref)}${isChildWindow ? "&layout=child" : ""}`,
          portalAccessRevokeHref: `/customers/${encodeURIComponent(customer.id)}/portal-access/revoke?returnTo=${encodeURIComponent(backToCustomersHref)}${isChildWindow ? "&layout=child" : ""}`,
          portalAccessEnabled: portalAccess.enabled,
          portalAccessEmail: portalAccess.email
        },
        backToCustomersHref,
        isChildWindow,
        notice: getNotice(req.query.notice, customer),
        mapView: getCustomerMapView(customer, business),
        mapEmptyTitle: customer.source === "business" ? "Registered address map is unavailable." : "Home address map is unavailable for this customer.",
        mapEmptyMessage: customer.source === "business"
          ? "A configured map and valid registered-address coordinates are required. The address details remain available below."
          : "A configured map and valid customer coordinates are required.",
        mapBrowserApiKey: readMapConfiguration().browserApiKey,
        mapId: readMapConfiguration().mapId
      };

      return res.render("pages/customers/detail", detailViewModel);
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.post("/customers/:customerId/suspend", async (req, res, next) => {
    try {
      await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const returnTo = resolveReturnTo(req.query.returnTo, "/customers");
      const nextStatus = customer.status === "Suspended" ? "Active" : "Suspended";
      await updateCustomer(customer.id, { status: nextStatus });

      return res.redirect(
        buildCustomerHref(customer.id, {
          returnTo,
          notice: nextStatus === "Suspended" ? "suspend-customer" : "reactivate-customer"
        })
      );
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.post("/customers/:customerId/portal-access", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);
      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      await enablePortalAccess(customer.id, session.id);
      const returnTo = resolveReturnTo(req.query.returnTo, "/customers");
      return res.redirect(buildCustomerHref(customer.id, {
        returnTo,
        notice: "portal-access-enabled",
        layout: isChildWindowLayout(req.query.layout) ? "child" : undefined
      }));
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.redirect("/access");
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      if (error instanceof CustomerPortalAccessError) {
        const returnTo = resolveReturnTo(req.query.returnTo, "/customers");
        const href = buildCustomerHref(req.params.customerId, {
          returnTo,
          layout: isChildWindowLayout(req.query.layout) ? "child" : undefined
        });
        return res.redirect(`${href}${href.includes("?") ? "&" : "?"}portalError=${encodeURIComponent(error.code)}`);
      }
      return next(error);
    }
  });

  router.post("/customers/:customerId/portal-access/revoke", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);
      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      await revokePortalAccess(customer.id, session.id);
      const returnTo = resolveReturnTo(req.query.returnTo, "/customers");
      return res.redirect(buildCustomerHref(customer.id, {
        returnTo,
        notice: "portal-access-revoked",
        layout: isChildWindowLayout(req.query.layout) ? "child" : undefined
      }));
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.redirect("/access");
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  });

  router.get("/customers/:customerId/bookings", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const backToCustomersHref = resolveReturnTo(req.query.returnTo, "/customers");
      const isChildWindow = isChildWindowLayout(req.query.layout);

      return res.render("pages/customers/bookings", {
        title: `${customer.surname}, ${customer.givenName} Bookings`,
        appTitle: options.appTitle,
        email: session.email,
        customer: {
          ...customer,
          formattedCreatedAt: formatDate(customer.createdAt),
          bookings: customer.bookings.map((booking) => ({
            ...booking,
            formattedServiceDate: formatBookingDate(booking.serviceDate)
          }))
        },
        backToCustomersHref,
        notice: getNotice(req.query.notice, customer)
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  const renderBookingAssignmentPage = async (
    res: any,
    session: { email: string },
    customerId: string,
    bookingId: string,
    selection: { driverId?: string; vehicleLicenseId?: string; vehicleLicenseType?: VehicleLicenseType },
    notice?: string,
    errorMessage?: string,
    statusCode = 200
  ) => {
    const page = await getBookingAssignmentPage(bookingId, customerId, selection);
    if (!page) {
      return res.status(404).render("pages/unavailable", {
        title: "Unavailable",
        appTitle: options.appTitle
      });
    }
    return res.status(statusCode).render("pages/customers/booking-assignment", {
      title: `Assign booking ${page.booking.reference}`,
      appTitle: options.appTitle,
      email: session.email,
      page,
      formatEuropeanDate,
      selection,
      notice,
      errorMessage,
      portalAccess: await loadPortalAccessStatus(customerId),
      portalAccessReturnTo: `/customers/${encodeURIComponent(customerId)}/bookings/${encodeURIComponent(bookingId)}/assignment`
    });
  };
  const assignmentCsrfGuard = requireCsrfToken({ appTitle: options.appTitle });

  router.get("/customers/:customerId/bookings/:bookingId/assignment", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const requestedType = typeof req.query.vehicleLicenseType === "string"
        && VEHICLE_LICENSE_TYPES.includes(req.query.vehicleLicenseType as VehicleLicenseType)
        ? req.query.vehicleLicenseType as VehicleLicenseType
        : undefined;
      return await renderBookingAssignmentPage(
        res,
        session,
        req.params.customerId,
        req.params.bookingId,
        {
          driverId: typeof req.query.driverId === "string" ? req.query.driverId : undefined,
          vehicleLicenseId: typeof req.query.vehicleLicenseId === "string" ? req.query.vehicleLicenseId : undefined,
          vehicleLicenseType: requestedType
        },
        typeof req.query.notice === "string" ? req.query.notice : undefined
      );
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") return res.redirect("/access");
      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
      }
      return next(error);
    }
  });

  router.post(
    "/customers/:customerId/bookings/:bookingId/assignment",
    requireBookingAssignmentAdmin,
    bookingAssignmentRateLimit,
    assignmentCsrfGuard,
    async (req, res, next) => {
      try {
        const session = res.locals.bookingAssignmentSession as { id: string; email: string };
        const customerId = typeof req.params.customerId === "string" ? req.params.customerId : "";
        const bookingId = typeof req.params.bookingId === "string" ? req.params.bookingId : "";
        if (!await getBookingAssignmentPage(bookingId, customerId)) {
          return res.status(404).render("pages/unavailable", { title: "Unavailable", appTitle: options.appTitle });
        }
        const action = typeof req.body?.action === "string" ? req.body.action : "assign";
        if (action === "unassign") {
          await unassignBookingVehicle({
            bookingId,
            actorId: session.id,
            source: "customer-booking-management"
          });
          return res.redirect(
            `/customers/${encodeURIComponent(customerId)}/bookings/${encodeURIComponent(bookingId)}/assignment?notice=unassigned`
          );
        }
        if (action !== "assign") {
          return res.status(400).send("Invalid booking assignment action.");
        }
        const driverId = typeof req.body?.driverId === "string" ? req.body.driverId.trim() : "";
        const vehicleLicenseId = typeof req.body?.vehicleLicenseId === "string" ? req.body.vehicleLicenseId.trim() : "";
        const licensingAuthorityId = typeof req.body?.licensingAuthorityId === "string"
          ? req.body.licensingAuthorityId.trim()
          : "";
        const vehicleLicenseType = typeof req.body?.vehicleLicenseType === "string"
          ? req.body.vehicleLicenseType
          : "";
        await assignBookingWithLicensing({
          bookingId,
          driverId,
          vehicleLicenseId,
          licensingAuthorityId,
          vehicleLicenseType: vehicleLicenseType as VehicleLicenseType,
          actorId: session.id,
          source: "customer-booking-management"
        });
        return res.redirect(
          `/customers/${encodeURIComponent(customerId)}/bookings/${encodeURIComponent(bookingId)}/assignment?notice=assigned`
        );
      } catch (error) {
        if (error instanceof BookingAssignmentError) {
          try {
            const session = res.locals.bookingAssignmentSession as { id: string; email: string };
            const requestedType = typeof req.body?.vehicleLicenseType === "string"
              && VEHICLE_LICENSE_TYPES.includes(req.body.vehicleLicenseType as VehicleLicenseType)
              ? req.body.vehicleLicenseType as VehicleLicenseType
              : undefined;
            return await renderBookingAssignmentPage(
              res,
              session,
              typeof req.params.customerId === "string" ? req.params.customerId : "",
              typeof req.params.bookingId === "string" ? req.params.bookingId : "",
              {
                driverId: typeof req.body?.driverId === "string" ? req.body.driverId : undefined,
                vehicleLicenseId: typeof req.body?.vehicleLicenseId === "string" ? req.body.vehicleLicenseId : undefined,
                vehicleLicenseType: requestedType
              },
              undefined,
              error.message,
              400
            );
          } catch (renderError) {
            return next(renderError);
          }
        }
        return next(error);
      }
    }
  );

  router.get("/customers/:customerId/delete", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const backToCustomersHref = resolveReturnTo(req.query.returnTo, "/customers");

      return res.render("pages/customers/delete", {
        title: `Delete ${customer.surname}, ${customer.givenName}`,
        appTitle: options.appTitle,
        email: session.email,
        customer,
        mapView: getCustomerMapView(customer),
        backToCustomersHref
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.post("/customers/:customerId/delete", async (req, res, next) => {
    try {
      await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId);

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const returnTo = resolveReturnTo(req.query.returnTo, "/customers");
      const deleted = await deleteCustomer(customer.id);

      return res.redirect(
        `${returnTo}${returnTo.includes("?") ? "&" : "?"}notice=${deleted ? "customer-deleted" : "delete-customer"}`
      );
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.get("/customers/:customerId/edit", async (req, res, next) => {
    try {
      const session = await requireAdminSession(req.headers.cookie, loadSession);
      const customer = await loadCustomerById(req.params.customerId, undefined, { loadBookings: false });

      if (!customer) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      const backToCustomersHref = resolveReturnTo(req.query.returnTo, "/customers");
      if (customer.source === "business") {
        const business = await loadBusinessCustomer(customer.id);
        if (!business) {
          return res.status(404).render("pages/unavailable", {
            title: "Unavailable",
            appTitle: options.appTitle
          });
        }
        return renderBusinessEditPage(res, {
          appTitle: options.appTitle,
          email: session.email,
          customer,
          backToCustomersHref,
          isChildWindow: isChildWindowLayout(req.query.layout),
          formData: businessEditFormData(business, customer.customerDiscountPercentage)
        });
      }
      const recentBookings = await loadRecentBookings(customer.id, loadRecentBookingsForCustomerList);
      const isChildWindow = isChildWindowLayout(req.query.layout);
      const editActionHref = buildCustomerEditHref(customer.id, backToCustomersHref, isChildWindow ? "child" : undefined);
      const cancelHref = buildCustomerHref(customer.id, {
        returnTo: backToCustomersHref,
        layout: isChildWindow ? "child" : undefined
      });
      const formData = {
        givenName: customer.givenName,
        surname: customer.surname,
        email: customer.email || "",
        phone: customer.phone ? getPhoneDisplayValue(customer.phone) || customer.phone : "",
        company: customer.company || "",
        ...buildCustomerAddressFormData(customer),
        notes: customer.notes || "",
        preferredContact: customer.preferredContact,
        status: customer.status,
        customerDiscountPercentage: customer.customerDiscountPercentage ?? ""
      };

      return res.render("pages/customers/edit", {
        title: `Edit ${customer.surname}, ${customer.givenName}`,
        appTitle: options.appTitle,
        email: session.email,
        customer,
        mapView: getCustomerMapView(customer),
        mapBrowserApiKey: readMapConfiguration().browserApiKey,
        mapId: readMapConfiguration().mapId,
        backToCustomersHref,
        cancelHref,
        editActionHref,
        isChildWindow,
        recentBookings: recentBookings.bookings,
        recentBookingsError: recentBookings.error,
        formData,
        errors: []
      });
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }
  });

  router.post("/customers/:customerId/edit", async (req, res, next) => {
    let sessionContext: { email: string } | null = null;

    try {
      sessionContext = await requireAdminSession(req.headers.cookie, loadSession);
    } catch (error) {
      if (error instanceof Error && error.message === "unauthenticated") {
        return res.redirect("/access");
      }

      if (error instanceof Error && error.message === "forbidden") {
        return res.status(403).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return next(error);
    }

    const customer = await loadCustomerById(req.params.customerId);

    if (!customer) {
      return res.status(404).render("pages/unavailable", {
        title: "Unavailable",
        appTitle: options.appTitle
      });
    }

    const backToCustomersHref = resolveReturnTo(req.query.returnTo, "/customers");
    const isChildWindow = isChildWindowLayout(req.query.layout);

    if (customer.source === "business") {
      const validation = validateBusinessCustomer(req.body);
      if (validation.errors.length || !validation.input) {
        return renderBusinessEditPage(res, {
          appTitle: options.appTitle,
          email: sessionContext.email,
          customer,
          backToCustomersHref,
          isChildWindow,
          formData: validation.data,
          errors: validation.fieldErrors.map((error) => error.message),
          fieldErrors: validation.fieldErrors,
          status: 400
        });
      }

      try {
        const updated = await saveBusinessCustomerUpdate(customer.id, validation.input);
        if (!updated) {
          return res.status(404).render("pages/unavailable", {
            title: "Unavailable",
            appTitle: options.appTitle
          });
        }
        return res.redirect(buildCustomerHref(updated.id, {
          notice: "customer-updated",
          returnTo: backToCustomersHref,
          layout: isChildWindow ? "child" : undefined
        }));
      } catch (error) {
        if (error instanceof DuplicateActiveCustomerEmailError) {
          const fieldErrors = [{
            field: "officeEmail",
            message: "An active customer with this email address already exists."
          }];
          return renderBusinessEditPage(res, {
            appTitle: options.appTitle,
            email: sessionContext.email,
            customer,
            backToCustomersHref,
            isChildWindow,
            formData: validation.data,
            errors: fieldErrors.map((item) => item.message),
            fieldErrors,
            status: 409
          });
        }
        return next(error);
      }
    }

    const formData = {
      givenName: String(req.body.givenName || "").trim(),
      surname: String(req.body.surname || "").trim(),
      email: String(req.body.email || "").trim(),
      phone: String(req.body.phone || "").trim(),
      company: String(req.body.company || "").trim(),
      addressSearch: String(req.body.addressSearch || req.body.address || "").trim(),
      address: String(req.body.address || "").trim(),
      houseNameNumber: String(req.body.houseNameNumber || "").trim(),
      addressLine1: String(req.body.addressLine1 || "").trim(),
      addressLine2: String(req.body.addressLine2 || "").trim(),
      addressLine3: String(req.body.addressLine3 || "").trim(),
      cityTown: String(req.body.cityTown || "").trim(),
      county: String(req.body.county || "").trim(),
      state: String(req.body.state || "").trim(),
      postcode: String(req.body.postcode || "").trim(),
      latitude: String(req.body.latitude || "").trim(),
      longitude: String(req.body.longitude || "").trim(),
      notes: String(req.body.notes || "").trim(),
      preferredContact: String(req.body.preferredContact || "Unknown"),
      status: String(req.body.status || "Active"),
      customerDiscountPercentage: typeof req.body.customerDiscountPercentage === "string" ? req.body.customerDiscountPercentage.trim() : ""
    };

    const errors: string[] = [];

    if (!formData.givenName) errors.push("First name is required.");
    if (!formData.surname) errors.push("Surname is required.");
    errors.push(...collectStructuredAddressErrors(formData, false));
    if (formData.email && !isValidEmail(formData.email)) {
      errors.push("Email address is not valid.");
    }
    const normalizedPhone = normalizePhoneToE164(formData.phone);
    if (!formData.phone) {
      errors.push("Phone number is required.");
    } else if (!normalizedPhone) {
      errors.push("Phone number is not valid.");
    }
    let customerDiscountPercentage: string | null = null;
    try {
      customerDiscountPercentage = normalizeCustomerDiscountPercentage(formData.customerDiscountPercentage);
    } catch (error) {
      if (!(error instanceof InvalidCustomerDiscountError)) throw error;
      errors.push(error.message);
    }

    if (errors.length > 0) {
      const recentBookings = await loadRecentBookings(customer.id, loadRecentBookingsForCustomerList);
      return res.status(400).render("pages/customers/edit", {
        title: `Edit ${customer.surname}, ${customer.givenName}`,
        appTitle: options.appTitle,
        email: sessionContext.email,
        customer,
        mapView: getCustomerMapView(customer),
        mapBrowserApiKey: readMapConfiguration().browserApiKey,
        mapId: readMapConfiguration().mapId,
        backToCustomersHref,
        cancelHref: buildCustomerHref(customer.id, {
          returnTo: backToCustomersHref,
          layout: isChildWindow ? "child" : undefined
        }),
        editActionHref: buildCustomerEditHref(customer.id, backToCustomersHref, isChildWindow ? "child" : undefined),
        isChildWindow,
        recentBookings: recentBookings.bookings,
        recentBookingsError: recentBookings.error,
        formData,
        errors
      });
    }

    try {
      const addressData = await resolveCustomerAddressPersistence(formData, customer);
      const structuredAddress = toStructuredAddressPersistenceInput(formData);
      const updated = await saveCustomerUpdate(customer.id, {
        givenName: formData.givenName,
        surname: formData.surname,
        email: formData.email || null,
        phone: normalizedPhone,
        company: formData.company || null,
        address: addressData.address,
        ...structuredAddress,
        latitude: addressData.latitude,
        longitude: addressData.longitude,
        geocodedAt: addressData.geocodedAt,
        geocodeStatus: addressData.geocodeStatus,
        notes: formData.notes || null,
        customerDiscountPercentage,
        preferredContact: ["WhatsApp", "Email", "Phone", "Unknown"].includes(formData.preferredContact)
          ? (formData.preferredContact as "WhatsApp" | "Email" | "Phone" | "Unknown")
          : "Unknown",
        status: (["Active", "Suspended"] as const).includes(
          formData.status as "Active" | "Suspended"
        )
          ? (formData.status as "Active" | "Suspended")
          : undefined
      });

      if (!updated) {
        return res.status(404).render("pages/unavailable", {
          title: "Unavailable",
          appTitle: options.appTitle
        });
      }

      return res.redirect(
        buildCustomerHref(updated.id, {
          notice: "customer-updated",
          returnTo: backToCustomersHref,
          layout: isChildWindow ? "child" : undefined
        })
      );
    } catch (error) {
      if (error instanceof DuplicateActiveCustomerEmailError) {
        const recentBookings = await loadRecentBookings(customer.id, loadRecentBookingsForCustomerList);
        return res.status(409).render("pages/customers/edit", {
          title: `Edit ${customer.surname}, ${customer.givenName}`,
          appTitle: options.appTitle,
          email: sessionContext.email,
          customer,
          mapView: getCustomerMapView(customer),
          mapBrowserApiKey: readMapConfiguration().browserApiKey,
          mapId: readMapConfiguration().mapId,
          backToCustomersHref,
          cancelHref: buildCustomerHref(customer.id, {
            returnTo: backToCustomersHref,
            layout: isChildWindowLayout(req.query.layout) ? "child" : undefined
          }),
          editActionHref: buildCustomerEditHref(
            customer.id,
            backToCustomersHref,
            isChildWindowLayout(req.query.layout) ? "child" : undefined
          ),
          isChildWindow: isChildWindowLayout(req.query.layout),
          recentBookings: recentBookings.bookings,
          recentBookingsError: recentBookings.error,
          formData,
          errors: ["An active customer with this email address already exists."]
        });
      }

      return next(error);
    }
  });

  return router;
}
