// The screen-reader flag the timers read: react-native-web always says yes, so on the web it must read as off; on a phone it is the system's word.
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "web" }));
const info = vi.hoisted(() => ({ on: true, listeners: new Set<(on: boolean) => void>() }));

vi.mock("react-native", () => ({
  Platform: platform,
  AccessibilityInfo: {
    isScreenReaderEnabled: async () => info.on,
    addEventListener: (_event: string, listener: (on: boolean) => void) => {
      info.listeners.add(listener);
      return { remove: () => info.listeners.delete(listener) };
    },
  },
}));

const { screenReaderEnabled, watchScreenReader } = await import("./screenReader");

beforeEach(() => {
  info.on = true;
  info.listeners.clear();
});

describe("screenReaderEnabled", () => {
  it("reads as off on the web, whatever react-native-web says", async () => {
    platform.OS = "web";
    await expect(screenReaderEnabled()).resolves.toBe(false);
  });

  it("is the system's word on a phone", async () => {
    platform.OS = "ios";
    await expect(screenReaderEnabled()).resolves.toBe(true);
    info.on = false;
    await expect(screenReaderEnabled()).resolves.toBe(false);
  });
});

describe("watchScreenReader", () => {
  it("listens on a phone and stops when told", () => {
    platform.OS = "android";
    const seen: boolean[] = [];
    const stop = watchScreenReader((on) => seen.push(on));
    info.listeners.forEach((l) => l(true));
    stop();
    expect(seen).toEqual([true]);
    expect(info.listeners.size).toBe(0);
  });

  it("never listens on the web", () => {
    platform.OS = "web";
    watchScreenReader(() => undefined)();
    expect(info.listeners.size).toBe(0);
  });
});
