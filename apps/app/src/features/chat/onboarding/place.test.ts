import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  type Address,
  type ExpoLocation,
  LAST_KNOWN_ACCURACY_M,
  LAST_KNOWN_MAX_AGE_MS,
  type LocationPorts,
  lookupPlace,
  POSITION_TIMEOUT_MS,
  type Position,
  placeLine,
  portsOver,
} from "./place";

// What a phone's geocoder gives back holds far more than a place: a street, a number, a postcode, a neighbourhood and the position itself.
const OAKLAND = {
  city: "Oakland",
  region: "California",
  country: "United States",
  subregion: "Alameda County",
  district: "Rockridge",
  street: "College Ave",
  streetNumber: "5100",
  name: "5100 College Ave",
  postalCode: "94618",
  isoCountryCode: "US",
  latitude: 37.8441,
  longitude: -122.2519,
};
const HERE: Position = { latitude: 37.8441, longitude: -122.2519 };

function ports(patch: Partial<LocationPorts> = {}): LocationPorts & { readonly seen: Position[] } {
  const seen: Position[] = [];
  return {
    permitted: async () => true,
    position: async () => HERE,
    addresses: async (at) => {
      seen.push(at);
      return [OAKLAND];
    },
    seen,
    ...patch,
  };
}

describe("a place as words", () => {
  test("is built from the city, the region and the country alone: never the street, the number, the postcode, the neighbourhood or the position", () => {
    const line = placeLine(OAKLAND);
    expect(line).toBe("Oakland, California, United States");
    for (const never of ["College", "5100", "94618", "Rockridge", "Alameda", "37.84", "122.25", "US"]) {
      expect(line).not.toContain(never);
    }
  });

  test("leaves out a part the geocoder has none of, says a name that is the same twice once, and has no place when it names none", () => {
    expect(placeLine({ city: "Singapore", region: "Singapore", country: "Singapore" })).toBe("Singapore");
    expect(placeLine({ city: null, region: "Bavaria", country: "Germany" })).toBe("Bavaria, Germany");
    expect(placeLine({ city: "  ", region: undefined, country: null })).toBeUndefined();
    expect(placeLine({ street: "College Ave" } as Address)).toBeUndefined();
  });

  test("is cleaned to what the wire takes: no mark-up or control, and cut by the parts that do not fit, never in the middle of one", () => {
    expect(placeLine({ city: "Oak<script>land", region: "Cali\nfornia", country: "US" })).toBe("Oakscriptland, California, US");
    const long = placeLine({ city: "A".repeat(50), region: "B".repeat(20), country: "C".repeat(30) });
    expect(long).toBe(`${"A".repeat(50)}, ${"B".repeat(20)}`);
    expect(long?.length).toBeLessThanOrEqual(80);
    expect(placeLine({ city: "Zürich", region: "Zürich", country: "Schweiz" })).toBe("Zürich, Schweiz");
  });
});

describe("the lookup", () => {
  test("names the place of the position it read, and returns words alone", async () => {
    const device = ports();
    const result = await lookupPlace(device);
    expect(result).toEqual({ text: "Oakland, California, United States" });
    expect(device.seen).toEqual([HERE]);
    expect(JSON.stringify(result)).not.toMatch(/37\.8|122\.2|94618|College/u);
  });

  test("reads no position and asks no geocoder when the permission is denied", async () => {
    let read = false;
    const device = ports({
      permitted: async () => false,
      position: async () => {
        read = true;
        return HERE;
      },
    });
    expect(await lookupPlace(device)).toEqual({ denied: true });
    expect(read).toBe(false);
    expect(device.seen).toEqual([]);
  });

  test("fails, rather than throws, when the position times out, the geocoder errs or it names nothing", async () => {
    expect(await lookupPlace(ports({ position: async () => Promise.reject(new Error("timed out")) }))).toEqual({ failed: true });
    expect(await lookupPlace(ports({ addresses: async () => Promise.reject(new Error("no network")) }))).toEqual({ failed: true });
    expect(await lookupPlace(ports({ addresses: async () => [] }))).toEqual({ failed: true });
    expect(await lookupPlace(ports({ addresses: async () => [{ street: "College Ave" } as Address] }))).toEqual({ failed: true });
  });

  test("takes the first row that names a place", async () => {
    expect(await lookupPlace(ports({ addresses: async () => [{ city: null }, OAKLAND] }))).toEqual({ text: "Oakland, California, United States" });
  });
});

const request = vi.fn();
const lastKnown = vi.fn();
const current = vi.fn();
const held = vi.fn();
const expoLocation = {
  getForegroundPermissionsAsync: () => held(),
  Accuracy: { Lowest: 1, Low: 2 },
  requestForegroundPermissionsAsync: () => request(),
  getLastKnownPositionAsync: (options: unknown) => lastKnown(options),
  getCurrentPositionAsync: (options: unknown) => current(options),
  reverseGeocodeAsync: async () => [{ city: "Lisbon", region: "Lisbon", country: "Portugal" }],
} as unknown as ExpoLocation;
const lookupHere = () => lookupPlace(portsOver(expoLocation));

describe("the device's position", () => {
  const fix = (latitude: number) => ({ coords: { latitude, longitude: 1 } });

  beforeEach(() => {
    request.mockReset().mockResolvedValue({ granted: true });
    held.mockReset().mockResolvedValue({ granted: false });
    lastKnown.mockReset();
    current.mockReset();
  });

  test("uses a recent coarse last known position and asks for no fresh one", async () => {
    lastKnown.mockResolvedValue(fix(38.7));
    expect(await lookupHere()).toEqual({ text: "Lisbon, Portugal" });
    expect(lastKnown).toHaveBeenCalledWith({ maxAge: LAST_KNOWN_MAX_AGE_MS, requiredAccuracy: LAST_KNOWN_ACCURACY_M });
    expect(current).not.toHaveBeenCalled();
  });

  test("asks for a fresh position at balanced power, not the lowest (network-only on Android), when there is none", async () => {
    lastKnown.mockResolvedValue(null);
    current.mockResolvedValue(fix(38.7));
    expect(await lookupHere()).toEqual({ text: "Lisbon, Portugal" });
    expect(current).toHaveBeenCalledWith({ accuracy: 2 });
  });

  test("still falls to the typed field when there is no position in time", async () => {
    vi.useFakeTimers();
    try {
      lastKnown.mockResolvedValue(null);
      current.mockReturnValue(new Promise(() => {}));
      const pending = lookupHere();
      await vi.advanceTimersByTimeAsync(POSITION_TIMEOUT_MS + 1);
      expect(await pending).toEqual({ failed: true });
    } finally {
      vi.useRealTimers();
    }
  });

  test("the time limit holds a cached read that never answers too", async () => {
    vi.useFakeTimers();
    try {
      lastKnown.mockReturnValue(new Promise(() => {}));
      const pending = lookupHere();
      await vi.advanceTimersByTimeAsync(POSITION_TIMEOUT_MS + 1);
      expect(await pending).toEqual({ failed: true });
      expect(current).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("asks nothing of the OS when the permission is already held, and asks when it is not", async () => {
    lastKnown.mockResolvedValue(fix(38.7));
    held.mockResolvedValue({ granted: true });
    expect(await lookupHere()).toEqual({ text: "Lisbon, Portugal" });
    expect(request).not.toHaveBeenCalled();
    held.mockResolvedValue({ granted: false });
    await lookupHere();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
