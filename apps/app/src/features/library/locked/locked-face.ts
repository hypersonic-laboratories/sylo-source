/**
 * What Locked is to the person right now, in one answer for the Drive card, the Add menu, the set-up sheet and the Locked route (spec 2.3.10). It is the one place that
 * decides whether "Set up Locked folder" may be offered: only a real world on a connection that takes Locked, whose record is read and says not set up, on a device
 * that can sign for it. A member a world does not answer is never read as "known" or "can".
 */
import { type LockedWorld, noWorld } from "./locked-world";

export type LockedFace =
  /** The app has not yet had its chance to register the device's Locked host: custody is not known. */
  | "starting"
  /** No Locked here: no host, or a build with none. No card; the route says so and offers Drive. */
  | "none"
  /** A world exists but the connection does not take Locked yet: waiting for the connection. */
  | "waiting"
  /** The connection takes Locked and its record is not read yet. */
  | "checking"
  /** This device cannot sign for Locked (the 2.3.9 words), whether or not it is set up. */
  | "why"
  /** Not set up and this device is not the place to do it (a browser). */
  | "elsewhere"
  /** Not set up, and this device may set it up: the only face that offers set-up. */
  | "setup"
  /** Set up: opened with the check or the password. */
  | "closed";

/**
 * `connected` is whether the live connection takes Locked now. The device's host is registered by a backend round trip, so with no connection (airplane mode, a cold
 * start) it never arrives: the person is told it is the connection being waited for, not that Locked is being checked.
 */
export function lockedFace(world: LockedWorld, hostKnown: boolean, connected = true): LockedFace {
  if (world === noWorld) return hostKnown ? "none" : connected ? "starting" : "waiting";
  if (!world.available()) return "waiting";
  if (world.loaded?.() !== true) return "checking";
  if (world.checkWhy?.() !== undefined) return "why";
  if (world.isSetUp()) return "closed";
  return world.canSetUp?.() === true ? "setup" : "elsewhere";
}

/** The faces that show the Drive card. */
export const showsCard = (face: LockedFace): boolean => face === "checking" || face === "why" || face === "elsewhere" || face === "setup" || face === "closed";
