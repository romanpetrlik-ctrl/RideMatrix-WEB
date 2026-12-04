import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync("public/css/app.css", "utf8");

test("customer, driver and booking cards use the shared square surface", () => {
  assert.match(css, /\.rm-card,\s*\.panel,\s*\.customer-list-card,\s*\.staff-card,\s*\.vehicle-card\s*\{[^}]*border:\s*1px solid var\(--rm-border\);[^}]*border-radius:\s*0;[^}]*background:\s*var\(--rm-surface\);[^}]*box-shadow:\s*var\(--rm-shadow-soft\);/);
  assert.match(css, /\.vehicle-list-page \.vehicle-card\.rm-card\s*\{\s*padding:\s*0;\s*\}/);
  assert.match(css, /\.new-booking-page \.new-booking-block\.rm-card\s*\{\s*padding:\s*1\.25rem;\s*\}/);

  const customers = readFileSync("src/views/pages/customers/index.ejs", "utf8");
  const drivers = readFileSync("src/views/pages/drivers/index.ejs", "utf8");
  const bookings = readFileSync("src/views/pages/bookings/new.ejs", "utf8");
  assert.match(customers, /class="rm-card customer-list-card"/);
  assert.match(drivers, /class="rm-card vehicle-card"/);
  assert.match(bookings, /class="panel rm-card new-booking-block/);
});

test("page templates version the global stylesheet so browsers fetch its updates", () => {
  const head = readFileSync("src/views/partials/head.ejs", "utf8");
  const authorization = readFileSync("src/views/pages/booking-authorization.ejs", "utf8");
  assert.match(head, /href="\/css\/app\.css\?v=20261203-2"/);
  assert.match(authorization, /href="\/css\/app\.css\?v=20261201-3"/);
});

test("public booking widget date and time controls use matching bold labels and heights", () => {
  const widget = readFileSync("src/views/partials/booking-widget-markup.ejs", "utf8");
  const widgetCss = readFileSync("public/css/booking-widget.css", "utf8");
  assert.match(widget, /<label for="widget-date">Date<\/label>/);
  assert.match(widget, /<label class="form-field__label" for="widget-hour">Time \(24-hour\)<\/label>/);
  assert.match(widgetCss, /\.booking-widget__field > \.form-field__label \{[^}]*font-weight:\s*700;[^}]*line-height:\s*1\.5rem;/);
  assert.match(widgetCss, /\.booking-widget__row > \.booking-widget__field\s*\{[^}]*grid-template-rows:\s*1\.5rem 3rem;/);
  assert.match(widgetCss, /\.booking-widget__row \.booking-widget__field > input,\s*\.booking-widget__row \.new-booking-time,\s*\.booking-widget__row \.new-booking-time select\s*\{[^}]*height:\s*3rem;[^}]*min-height:\s*3rem;/);
});

test("booking payment indicators have a wider color rail", () => {
  assert.match(css, /\.booking-dashboard__summary > \.booking-payment-rail\s*\{[^}]*width:\s*0\.75rem;/);
  assert.match(css, /\.booking-payment-rail\s*\{[^}]*width:\s*0\.75rem;/);
});

test("customer booking actions keep standard buttons aligned side by side", () => {
  assert.match(css, /\.customers-table__actions-list\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*white-space:\s*nowrap;/);
  const bookings = readFileSync("src/views/pages/account/bookings.ejs", "utf8");
  assert.match(bookings, /class="button button--primary button--small"/);
  assert.match(bookings, /class="button button--secondary button--small"/);
});
