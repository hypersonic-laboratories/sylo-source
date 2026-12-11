/**
 * Where the phone is, for the guided start's place step (client protocol, change `opening_place`). The one module that reads the phone's position:
 * `expo-location` is imported here and nowhere else (tools/src/expo-location-seam.test.ts), so the permission, the position and the geocoder are in one place to read.
 *
 * What leaves this file is a line of words: the city, the region and the country the phone's own geocoder named, and nothing else. The position, the street and the
 * postcode live in local variables of `lookupPlace` and are gone when it returns; none is stored, logged or sent. The line goes to the person's Sylo as the same
 * `place_set` the routines page sends, after the person has seen the OS ask for the permission.
 */
import { isPlaceText, typedPlace } from "../../routines/place-text";

/** What a lookup came to: a place as words, the person said no to the OS prompt, or no place could be made of it. */
export type PlaceLookup = { readonly text: string } | { readonly denied: true } | { readonly failed: true };

/** One position, read once and held only while it is turned into a place. */
export interface Position {
  readonly latitude: number;
  readonly longitude: number;
}

/** The parts of a geocoder's row this module reads: a row also holds a street, a number and a postcode, which are never taken. */
export interface Address {
  readonly city?: string | null | undefined;
  readonly region?: string | null | undefined;
  readonly country?: string | null | undefined;
}

/** What a lookup does things with: the device's own, or a test's. */
export interface LocationPorts {
  /** Asks for foreground permission only; whether the person gave it. */
  permitted(): Promise<boolean>;
  /** One coarse position, within a time limit: a recent one the phone already has, or else a fresh one. */
  position(): Promise<Position>;
  /** The phone's own geocoder: the rows it names for a position. */
  addresses(at: Position): Promise<readonly Address[]>;
}

/** How long one position may take before the lookup gives up and the person types it in. */
export const POSITION_TIMEOUT_MS = 15_000;

/** A place's words from a geocoder row: its city, region and country alone, each once, kept to what the wire takes (80 characters, letters, marks, digits and `.,'’()-`). */
export function placeLine(address: Address): string | undefined {
  const parts: string[] = [];
  for (const raw of [address.city, address.region, address.country]) {
    const part = typedPlace(
      Array.from(raw ?? "")
        .filter((char) => /[\p{L}\p{M}\p{N} .,'’()-]/u.test(char))
        .join(""),
    );
    if (part !== undefined && !parts.some((each) => each.toLowerCase() === part.toLowerCase())) {
      parts.push(part);
    }
  }
  // the parts that do not fit are left off from the country back, so what remains still reads as a place
  while (parts.length > 1 && parts.join(", ").length > 80) {
    parts.pop();
  }
  const line = parts.join(", ");
  return line !== "" && isPlaceText(line) ? line : undefined;
}

/** Asks for the permission, reads one position and names the place; a position is never returned, kept or logged. */
export async function lookupPlace(ports: LocationPorts, seen: () => void = () => undefined): Promise<PlaceLookup> {
  try {
    if (!(await ports.permitted())) {
      return { denied: true };
    }
    const at = await ports.position();
    seen();
    const text = (await ports.addresses(at)).map(placeLine).find((line) => line !== undefined);
    return text === undefined ? { failed: true } : { text };
  } catch {
    return { failed: true };
  }
}

/** A last known position this old, at this accuracy, is as good as a fresh one for a city: 30 minutes, 5 km. */
export const LAST_KNOWN_MAX_AGE_MS = 30 * 60 * 1000;
export const LAST_KNOWN_ACCURACY_M = 5_000;

/** The part of `expo-location` the ports use; a test hands in its own. */
export type ExpoLocation = typeof import("expo-location");

/** The device's own ports, over `expo-location`: loaded when the person taps Enable location, never at the app's start. */
export function portsOver(Location: ExpoLocation): LocationPorts {
  const find = async (): Promise<Position> => {
    const known = await Location.getLastKnownPositionAsync({ maxAge: LAST_KNOWN_MAX_AGE_MS, requiredAccuracy: LAST_KNOWN_ACCURACY_M }).catch(() => null);
    if (known !== null) {
      return { latitude: known.coords.latitude, longitude: known.coords.longitude };
    }
    // Lowest is network-only on Android and never finds a fix indoors; Low still reads as coarse under the coarse-only permission.
    const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low });
    return { latitude: coords.latitude, longitude: coords.longitude };
  };
  return {
    // A grant already held asks nothing: the permission dialog sends the app to the background, which a re-tap would repeat for nothing.
    permitted: async () => {
      const held = await Location.getForegroundPermissionsAsync().catch(() => undefined);
      return held?.granted === true || (await Location.requestForegroundPermissionsAsync()).granted;
    },
    position: async () => {
      // the limit holds the whole search, the cached read included, so the card always moves on
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("position timed out")), POSITION_TIMEOUT_MS);
      });
      try {
        return await Promise.race([find(), late]);
      } finally {
        clearTimeout(timer);
      }
    },
    addresses: (at) => Location.reverseGeocodeAsync(at),
  };
}

/** Enable location: the permission, one coarse position and the phone's own geocoder. */
export async function lookupHere(seen?: () => void): Promise<PlaceLookup> {
  try {
    // A `require` at first use keeps the module lazy without a bundle of its own, which Metro would serve as an `import()`.
    return await lookupPlace(portsOver(require("expo-location") as ExpoLocation), seen);
  } catch {
    return { failed: true };
  }
}

/** What the phone says of the app's location permission: held, never asked or still askable, or refused (`canAskAgain` false: only the phone's settings can change it). */
export interface LocationAccess {
  readonly state: "granted" | "undetermined" | "denied";
  readonly canAskAgain: boolean;
}

/** The permission as it stands, asking nothing; `undefined` where there is nothing to turn on (the web, which takes a typed place) or the module cannot say. */
export async function readLocationAccess(): Promise<LocationAccess | undefined> {
  try {
    const Location = require("expo-location") as ExpoLocation;
    const held = await Location.getForegroundPermissionsAsync();
    const state = held.granted ? "granted" : held.status === "undetermined" ? "undetermined" : "denied";
    return { state, canAskAgain: held.canAskAgain };
  } catch {
    return undefined;
  }
}
