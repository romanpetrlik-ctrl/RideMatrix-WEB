export type AirportPickupWaitSettings = {
  pickupDeferredEnabled: boolean | null;
  pickupDeferredMinutes: number | null;
  pickupFeeCoveredMinutes: number | null;
};

/**
 * Short note for the passenger about the free waiting time at an airport pickup. The allowance is the same one the
 * driver board uses: deferred minutes (when enabled) plus fee-covered minutes. Returns null when nothing is configured.
 */
export function airportPickupWaitNotice(settings: AirportPickupWaitSettings): string | null {
  const deferred = settings.pickupDeferredEnabled ? settings.pickupDeferredMinutes ?? 0 : 0;
  const allowance = deferred + (settings.pickupFeeCoveredMinutes ?? 0);
  if (allowance <= 0) return null;
  return [
    "Airport pickup:",
    `Your driver will wait at the arrivals area for up to ${allowance} minutes free of charge from the time they arrive at the terminal.`,
    "Please keep your phone switched on and let us know if your flight is delayed."
  ].join(" ");
}
