/**
 * Core-side module registry. Optional, separately licensed modules (for example IntelliFlight)
 * register here; the core calls them only through the small interfaces below so a module can
 * later be moved out of this repository without touching core code.
 */

export type FlightBadgeRequest = {
  bookingId: string;
  flightNumber: string;
  /** Label of the managed airport pickup stop (the module derives the airport code from it). */
  pickupAirportLabel: string;
  /** Service date as YYYY-MM-DD. */
  serviceDate: string;
  serviceTime: string | null;
};

export type FlightBadgeView = {
  mode: "free" | "licensed";
  /** Appended to booking-dashboard__flight-badge--, e.g. "free", "on-time", "unknown". */
  cssModifier: string;
  label: string;
  note: string | null;
  title: string;
  /** Set only in free mode: external tracking page opened in a new tab. */
  href: string | null;
};

export type FlightBadgeExtension = (requests: FlightBadgeRequest[]) => Promise<Map<string, FlightBadgeView>>;

export type ModuleTier = "free" | "premium";

/** Catalogue data shown on the Plugins page; a module that declares it appears there automatically. */
export type ModuleMetadata = {
  name: string;
  description: string;
  tier: ModuleTier;
  /** Absolute path of the module's own settings page. */
  settingsRoute: string;
  /** Shown on premium cards while the operator has no licence. */
  licenceHint?: string;
};

export type AppModule = {
  key: string;
  /** Plugin catalogue entry. Modules without metadata are not listed on the Plugins page. */
  meta?: ModuleMetadata;
  /** Extension point for the flight badge on booking rows. */
  flightBadges?: FlightBadgeExtension;
  /** Background work, called from the booking integrations job. Returns a short log line. */
  runJob?: (now: Date) => Promise<string>;
};

const modules = new Map<string, AppModule>();

export function registerModule(module: AppModule): void {
  modules.set(module.key, module);
}

export function listModules(): AppModule[] {
  return [...modules.values()];
}

export function resetModulesForTests(): void {
  modules.clear();
}

export type PluginState = "enabled" | "disabled" | "requires-licence";
export type PluginFilter = "all" | "free" | "premium" | "enabled";

export type PluginCard = ModuleMetadata & { key: string; state: PluginState };

export const PLUGIN_FILTERS: readonly PluginFilter[] = ["all", "free", "premium", "enabled"];

export function parsePluginFilter(value: unknown): PluginFilter {
  return PLUGIN_FILTERS.includes(value as PluginFilter) ? (value as PluginFilter) : "all";
}

/**
 * Free plugins are always enabled. A premium plugin is enabled with an enabled entitlement,
 * disabled when the operator switched it off, and requires a licence when no entitlement exists.
 */
export function listPluginCards(entitlements: ReadonlyMap<string, boolean>, filter: PluginFilter = "all"): PluginCard[] {
  const cards: PluginCard[] = [];
  for (const module of modules.values()) {
    if (!module.meta) continue;
    const entitlement = entitlements.get(module.key);
    const state: PluginState = module.meta.tier === "free" || entitlement === true
      ? "enabled"
      : entitlement === false ? "disabled" : "requires-licence";
    cards.push({ ...module.meta, key: module.key, state });
  }
  cards.sort((a, b) => a.name.localeCompare(b.name));
  return cards.filter((card) => filter === "all" || (filter === "enabled" ? card.state === "enabled" : card.tier === filter));
}

/** Never throws: a failing module must not break the page. */
export async function resolveFlightBadges(requests: FlightBadgeRequest[]): Promise<Map<string, FlightBadgeView>> {
  const result = new Map<string, FlightBadgeView>();
  if (requests.length === 0) return result;
  for (const module of modules.values()) {
    if (!module.flightBadges) continue;
    try {
      for (const [id, view] of await module.flightBadges(requests)) result.set(id, view);
    } catch (error) {
      console.error(`[modules] ${module.key} flight badges failed:`, error);
    }
  }
  return result;
}

export async function runModuleJobs(now = new Date()): Promise<string[]> {
  const lines: string[] = [];
  for (const module of modules.values()) {
    if (!module.runJob) continue;
    try {
      lines.push(await module.runJob(now));
    } catch (error) {
      console.error(`[modules] ${module.key} job failed:`, error);
      lines.push(`${module.key}: failed`);
    }
  }
  return lines;
}
