import path from "path";
import express from "express";
import dotenv from "dotenv";
import { createAccessRouter } from "./routes/access";
import { createEntryRouter } from "./routes/entry";
import { createAccountRouter } from "./routes/account";
import { createCustomerPortalRouter } from "./routes/customer-portal";
import { createExitRouter } from "./routes/exit";
import { createAuthCallbackRouter } from "./routes/auth-callback";
import { createRoleSectionsRouter } from "./routes/role-sections";
import { createPoiManagementRouter } from "./routes/poi-management";
import { createRecoveryRouter } from "./routes/recovery";
import { createDashboardRouter } from "./routes/dashboard";
import { createCustomersRouter } from "./routes/customers";
import { createCrmContactsRouter } from "./routes/crm-contacts";
import { createBookingsRouter } from "./routes/bookings";
import { createBookingCalendarRouter } from "./routes/booking-calendar";
import { createOtsBookingImportRouter } from "./routes/ots-booking-import";
import { createAggregatorsRouter } from "./routes/aggregators";
import { bookingAuthorizationResponseHeaders, createBookingAuthorizationRouter } from "./routes/booking-authorization";
import { createStaffRouter } from "./routes/staff";
import { createVehiclesRouter } from "./routes/vehicles";
import { createDriversRouter } from "./routes/drivers";
import { createDriverBookingsRouter } from "./routes/driver-bookings";
import { createPluginsRouter } from "./routes/plugins";
import { createBookingIntegrationSettingsRouter } from "./routes/booking-integration-settings";
import { createAuditLogRouter } from "./routes/audit-log";
import { createStripeSettingsRouter } from "./routes/stripe-settings";
import { createBookingPaymentMethodSettingsRouter } from "./routes/booking-payment-method-settings";
import { createPartnerOperatorsRouter } from "./routes/partner-operators";
import { createEmailSettingsRouter } from "./routes/email-settings";
import { createWhatsAppBookingNotificationsRouter } from "./routes/whatsapp-booking-notifications";
import { createOperatorSettingsRouter } from "./routes/operator-settings";
import { createBookingPaymentsRouter } from "./routes/booking-payments";
import { createSetupRouter } from "./routes/setup";
import { errorHandler } from "./middleware/error-handler";
import { createCsrfProtection } from "./middleware/csrf";
import { createWidgetCors } from "./middleware/widget-cors";
import { createSystemStatusBarViewModelMiddleware } from "./middleware/system-status-bar";
import { createLayoutContextMiddleware } from "./middleware/layout-context";
import { createSetupGateMiddleware } from "./middleware/setup-gate";
import { initializeDatabase } from "./database/connection";
import { registerAllModules } from "./modules";
import { configureTrustedProxies } from "./config/trusted-proxies";
import { domainRoutingMiddleware } from "./middleware/domain-routing";
import { createPublicHubRouter } from "./routes/public-hub";
import { createPublicFooterMiddleware } from "./middleware/public-footer";

dotenv.config();
registerAllModules();

async function startServer() {
  const app = express();
  configureTrustedProxies(app, process.env.TRUSTED_PROXY_IPS);
  app.use(domainRoutingMiddleware);
  app.use(createPublicFooterMiddleware());

  // Fail fast when the database cannot be opened or migrated, instead of
  // surfacing the problem on the first customer request.
  await initializeDatabase();

  app.use(createBookingPaymentsRouter());

  const port = Number(process.env.PORT || 5080);
  const appTitle = process.env.APP_TITLE || "RideMatrix";

  app.set("view engine", "ejs");
  app.set("views", path.join(process.cwd(), "src/views"));

  // Add explicit limits to prevent DoS attacks via oversized or excessively parameterized requests.
  // Note: limits do not apply to multipart/form-data (handled separately by multer with 10 MiB limit).
  app.use(express.urlencoded({ extended: true, limit: "100kb", parameterLimit: 1000 }));
  app.use(express.json({ limit: "100kb" }));
  app.use(express.static(path.join(__dirname, "../public")));
  app.use(["/booking-widget", "/public-booking/widget/quote"], createWidgetCors());

  // Issues a signed, cookie-bound CSRF token for every response and validates
  // it on every state-changing request (see docs/csrf-protection.md).
  app.use("/booking-authorization", bookingAuthorizationResponseHeaders);
  app.use(createCsrfProtection({
    appTitle,
    // Logout is exempt so an expired or missing token cannot leave the user on a dead-end 403 page.
    skipPaths: ["/public-booking/widget/quote", "/public-booking/start", "/exit", "/setup/exit"]
  }));
  app.use(createBookingAuthorizationRouter({ appTitle }));
  app.use(createPublicHubRouter({ appTitle }));
  app.use(createLayoutContextMiddleware());
  app.use(createSystemStatusBarViewModelMiddleware());
  app.use(createSetupGateMiddleware());

  app.use(createAccessRouter({ appTitle }));
  app.use(createEntryRouter({ appTitle }));
  app.use(createAccountRouter({ appTitle }));
  app.use(createCustomerPortalRouter({ appTitle }));
  app.use(createExitRouter());
  app.use(createAuthCallbackRouter());
  app.use(createRecoveryRouter({ appTitle }));
  app.use(createSetupRouter({ appTitle }));
  app.use(createDashboardRouter({ appTitle }));
  app.use(createCustomersRouter({ appTitle }));
  app.use(createCrmContactsRouter({ appTitle }));
  app.use(createOtsBookingImportRouter({ appTitle }));
  app.use(createAggregatorsRouter({ appTitle }));
  app.use(createBookingsRouter({ appTitle }));
  app.use(createBookingCalendarRouter({ appTitle }));
  app.use(createDriverBookingsRouter({ appTitle }));
  app.use(createBookingIntegrationSettingsRouter({ appTitle }));
  app.use(createPluginsRouter({ appTitle }));
  app.use(createAuditLogRouter({ appTitle }));
  app.use(createBookingPaymentMethodSettingsRouter({ appTitle }));
  app.use(createPartnerOperatorsRouter({ appTitle }));
  app.use(createStripeSettingsRouter({ appTitle }));
  app.use(createEmailSettingsRouter({ appTitle }));
  app.use(createWhatsAppBookingNotificationsRouter({ appTitle }));
  app.use(createOperatorSettingsRouter({ appTitle }));
  app.use(createStaffRouter({ appTitle }));
  app.use(createDriversRouter({ appTitle }));
  app.use(createVehiclesRouter({ appTitle }));
  app.use(createRoleSectionsRouter({ appTitle }));
  app.use(createPoiManagementRouter({ appTitle }));

  app.use((_req, res) => {
    res.status(404).render("pages/unavailable", {
      title: "Access",
      appTitle
    });
  });

  app.use(errorHandler);

  app.listen(port, () => {
    console.log(`ridematrix-web listening on port ${port}`);
  });
}

startServer().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});