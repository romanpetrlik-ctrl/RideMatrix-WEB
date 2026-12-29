import { registerIntelliFlightModule } from "./intelliflight";

let registered = false;

/** Single place where optional modules are plugged into the core. Safe to call more than once. */
export function registerAllModules(): void {
  if (registered) return;
  registered = true;
  registerIntelliFlightModule();
}
