import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { getLandingRoute } from "./auth-callback";
import { buildDashboardBarGroups, dashboardShortcutLinks, operationalMenuRows, withTosBookingMenu } from "./dashboard";
import { availableWorkspaceModules, canAccessWorkspace, workspaceModules } from "./role-sections";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractBlock(source: string, marker: string): string {
  const markerIndex = source.indexOf(marker);
  assert.notEqual(markerIndex, -1, `Missing block marker: ${marker}`);
  const openBraceIndex = source.indexOf("{", markerIndex);
  assert.notEqual(openBraceIndex, -1, `Missing opening brace for: ${marker}`);

  let depth = 0;
  for (let index = openBraceIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex + 1, index);
      }
    }
  }

  assert.fail(`Unterminated block for: ${marker}`);
}

function extractRuleBody(source: string, selector: string): string {
  const expression = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`);
  const match = source.match(expression);
  assert.ok(match, `Missing rule for selector: ${selector}`);
  return match[1];
}

test("workspace selector exposes authorized internal modules", () => {
  assert.deepEqual(workspaceModules.map((module) => module.title), [
    "Administration",
    "Driver journeys",
    "System settings",
    "Plugins",
    "Staff",
    "Technical Support",
    "Manage VPS"
  ]);
  assert.deepEqual(workspaceModules.map((module) => module.href), [
    "/dashboard", "/driver", "/settings", "/plugins", "/staff", "/tech-support", "/vps"
  ]);
});

test("workspace authorization is explicit and never treats customer or staff as VPS access", () => {
  assert.deepEqual(availableWorkspaceModules(["customer", "partner"]), []);
  assert.deepEqual(availableWorkspaceModules(["driver"]).map((module) => module.href), ["/driver"]);
  assert.equal(canAccessWorkspace(["admin"], "administration"), true);
  assert.equal(canAccessWorkspace(["admin"], "staff"), true);
  assert.equal(canAccessWorkspace(["tech_support"], "technical-support"), true);
  assert.equal(canAccessWorkspace(["staff"], "manage-vps"), false);
  assert.equal(canAccessWorkspace(["superuser"], "manage-vps"), true);
});

test("only a single authorized module receives a direct landing route", () => {
  assert.equal(getLandingRoute(["tech_support"]), "/tech-support");
  assert.equal(getLandingRoute(["driver"]), "/driver");
  assert.equal(getLandingRoute(["admin", "superuser"]), "/dashboard");
  assert.equal(getLandingRoute(["customer"]), "/account");
});

test("dashboard operational menu is the canonical navigation", () => {
  assert.deepEqual(operationalMenuRows.map((row) => row.category), [
    "Bookings",
    "Customers",
    "Drivers",
    "Vehicles",
    "Staff",
    "TOS"
  ]);
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "New TOS")?.href, "/settings/aggregators/new");
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "New")?.href, "/bookings/new");
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "All customers")?.href, "/customers");
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "New customer")?.href, "/customers/register");
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "All staff")?.href, "/staff");
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.label === "Help / Recovery"), undefined);
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).find((action) => action.href === "/recovery"), undefined);
  for (const action of operationalMenuRows.flatMap((row) => row.actions)) {
    assert.doesNotMatch(action.href, /^\/dashboard\?tile=/, `${action.label} must not target an unimplemented dashboard tile`);
  }
});

test("drivers and vehicles actions use available operational pages", () => {
  const rows = new Map(operationalMenuRows.map((row) => [row.category, row.actions]));
  assert.deepEqual(rows.get("Drivers"), [{ label: "All drivers", href: "/drivers" }]);
  assert.deepEqual(rows.get("Vehicles"), [
    { label: "Active vehicles", href: "/vehicles?status=active" },
    { label: "All vehicles", href: "/vehicles" }
  ]);
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).filter((action) => action.label === "All drivers").length, 1);
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).filter((action) => action.label === "Active vehicles").length, 1);
  assert.equal(operationalMenuRows.flatMap((row) => row.actions).filter((action) => action.label === "All vehicles").length, 1);
});

test("vehicle directory actions open the real vehicle routes instead of dashboard placeholders", () => {
  const vehicleActions = operationalMenuRows.find((row) => row.category === "Vehicles")?.actions || [];
  for (const label of ["Active vehicles", "All vehicles"]) {
    const href = vehicleActions.find((action) => action.label === label)?.href || "";
    assert.match(href, /^\/vehicles(\?|$)/, `${label} should open the vehicle directory`);
    assert.doesNotMatch(href, /\/dashboard/);
  }
});

test("booking date-range shortcuts open the live booking dashboard", () => {
  const actions = operationalMenuRows.find((row) => row.category === "Bookings")?.actions || [];
  assert.equal(actions.find((action) => action.label === "Today")?.href, "/bookings?view=today");
  assert.equal(actions.find((action) => action.label === "Upcoming")?.href, "/bookings?view=upcoming");
  assert.equal(actions.find((action) => action.label === "Past")?.href, "/bookings?view=past");
  assert.equal(actions.find((action) => action.label === "Calendar")?.href, "/calendar");
});

test("dashboard template renders shortcut buttons and no longer embeds the quick links", () => {
  const template = readFileSync(path.join(process.cwd(), "src/views/pages/dashboard.ejs"), "utf8");
  assert.doesNotMatch(template, /Quick links|operations-menu-prototype/);
  assert.match(template, /barGroups/);
  assert.doesNotMatch(template, /Open in new window/);
  assert.deepEqual(dashboardShortcutLinks.map((link) => link.label), ["New booking", "All customers", "All drivers", "Calendar", "Administration"]);
  assert.equal(dashboardShortcutLinks.find((link) => link.label === "Administration")?.href, "/administration");
  const hrefs = new Set(operationalMenuRows.flatMap((row) => row.actions).map((action) => action.href));
  for (const href of ["/bookings/new", "/customers", "/drivers", "/calendar"]) {
    assert.ok(hrefs.has(href), `${href} stays in the Administration quick links`);
  }
});

test("dashboard button bar follows the requested group order and drops empty groups", () => {
  const modules = workspaceModules.filter((module) => module.href !== "/dashboard");
  const labels = (mods: typeof modules) => buildDashboardBarGroups(mods).map((group) => group.links.map((link) => link.label));
  const all = modules.filter((module) => module.key !== "driver-journeys");
  assert.deepEqual(labels(all), [
    ["Plugins"],
    ["New booking", "Calendar"],
    ["All customers", "All drivers", "Staff"],
    ["Administration"],
    ["System settings", "Technical Support", "Manage VPS"]
  ]);
  const adminOnly = modules.filter((module) => module.allowedRoles.includes("admin") && module.key !== "administration");
  assert.deepEqual(labels(adminOnly), [
    ["New booking", "Calendar"],
    ["All customers", "All drivers", "Staff"],
    ["Administration"]
  ]);
  assert.deepEqual(labels(modules).at(-1), ["Driver journeys"]);
});

test("administration template renders the canonical operational menu", () => {
  const template = readFileSync(path.join(process.cwd(), "src/views/pages/administration.ejs"), "utf8");
  assert.match(template, /Quick links/);
  assert.doesNotMatch(template, /Help \/ Recovery|href="\/recovery"/);
  assert.doesNotMatch(template, /dashboard-layout|Management|Platform/);
  assert.match(template, /class="operations-menu-prototype__action"/);
  assert.doesNotMatch(template, /Static visual mock data|placeholder|Demo status|selectedOperationalAction/);
});

test("dashboard keeps the admin redirect and authorization guard", () => {
  const route = readFileSync(path.join(process.cwd(), "src/routes/dashboard.ts"), "utf8");
  assert.match(route, /router\.get\("\/admin"/);
  assert.match(route, /router\.get\("\/administration"/);
  assert.match(route, /return res\.redirect\("\/dashboard"\)/);
  assert.match(route, /if \(!roles\.includes\("admin"\)\)/);
});

test("choose-role keeps workspace selector structure", () => {
  const template = readFileSync(path.join(process.cwd(), "src/views/pages/choose-role.ejs"), "utf8");

  for (const className of [
    "dashboard-layout",
    "workspace-tile-grid",
    "workspace-tile-form",
    "workspace-tile",
    "workspace-tile__title",
    "workspace-tile__description",
    "workspace-tile__action"
  ]) {
    assert.match(template, new RegExp(`class="[^"]*\\b${escapeRegExp(className)}\\b`));
  }
});

test("workspace and customer-detail CSS rules stay intact", () => {
  const css = readFileSync(path.join(process.cwd(), "public/css/app.css"), "utf8");
  const workspaceGrid = extractRuleBody(css, ".workspace-tile-grid");
  const workspaceTileForm = extractRuleBody(css, ".workspace-tile-form");
  const workspaceTile = extractRuleBody(css, ".workspace-tile");
  const workspaceTileTitle = extractRuleBody(css, ".workspace-tile__title");
  const workspaceTileDescription = extractRuleBody(css, ".workspace-tile__description");
  const workspaceTileAction = extractRuleBody(css, ".workspace-tile__action");
  const mobile820 = extractBlock(css, "@media (max-width: 820px)");
  const customerDetailLayout = extractRuleBody(css, ".customer-detail-layout");
  const customerDetailLayoutChildren = extractRuleBody(css, ".customer-detail-layout > *");
  const customerDetailMap = extractRuleBody(css, ".customer-detail-layout__map");
  const customerToolbarButtons = extractRuleBody(css, ".site-header .context-toolbar .button:focus");
  const operationalAction = extractRuleBody(css, ".operations-menu-prototype__action");

  assert.match(workspaceGrid, /grid-template-columns: repeat\(auto-fit, minmax\(220px, 1fr\)\);/);
  assert.match(workspaceGrid, /gap: 0\.85rem;/);
  assert.match(workspaceTileForm, /height: 100%;/);
  assert.match(workspaceTile, /width: 100%;/);
  assert.match(workspaceTile, /height: 100%;/);
  assert.match(workspaceTile, /min-height: 118px;/);
  assert.match(workspaceTileTitle, /font-weight: 700;/);
  assert.match(workspaceTileDescription, /line-height: 1\.4;/);
  assert.match(workspaceTileAction, /opacity: 0\.75;/);
  assert.match(operationalAction, /min-height: var\(--rm-control-height\);/);
  assert.match(operationalAction, /font-size: var\(--rm-control-font-size\);/);
  assert.match(operationalAction, /padding: var\(--rm-control-padding-block\) var\(--rm-control-padding-inline\);/);
  assert.match(css, /\.operations-menu-prototype__action--amber \{[\s\S]*background: var\(--rm-admin-cta-attention-bg\);/);
  assert.match(css, /\.operations-menu-prototype__warning-icon--warning \{[\s\S]*color: var\(--rm-admin-warning-icon\);/);
  assert.match(css, /\.operations-menu-prototype__action--red \{[\s\S]*background: var\(--rm-admin-cta-attention-bg\);/);
  assert.match(css, /\.button--small \{[\s\S]*min-height: var\(--rm-control-height-compact\);/);
  assert.match(mobile820, /\.dashboard-tile-grid,\s*\.workspace-tile-grid\s*\{[^}]*grid-template-columns: 1fr;/);

  assert.match(customerDetailLayout, /grid-template-columns: minmax\(0, 3fr\) minmax\(16rem, 1fr\);/);
  assert.match(customerDetailLayout, /align-items: stretch;/);
  assert.match(customerDetailLayoutChildren, /height: 100%;/);
  assert.match(customerDetailMap, /display: flex;/);
  assert.match(customerDetailMap, /flex-direction: column;/);
  assert.match(css, /@media \(max-width: 900px\)\s*\{[\s\S]*?\.customer-detail-layout\s*\{[^}]*grid-template-columns: 1fr;/);
  assert.match(customerToolbarButtons, /color: var\(--rm-admin-cta-text\);/);
});

test("TOS Booking dropdown sits right after New booking in the dashboard bar", () => {
  const modules = workspaceModules.filter((module) => module.href !== "/dashboard");
  const groups = withTosBookingMenu(buildDashboardBarGroups(modules), [{ id: "agg 1", name: "OTS" }]);
  const bookings = groups.find((group) => group.key === "bookings");
  assert.deepEqual(bookings?.links.map((link) => link.label), ["New booking", "TOS Booking", "Calendar"]);
  assert.deepEqual(bookings?.links[1].menu?.items, [{ label: "OTS", href: "/bookings/aggregator/agg%201/import" }]);
  assert.equal(bookings?.links[1].menu?.footerItem.href, "/settings/aggregators/new");
});
