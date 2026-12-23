// Error reporting while a build that offers a server of the person's own reads its pin (./reporting.ts): held, then sent, or dropped if pinned.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ inits: 0, captured: [] as unknown[] }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./client.ts", () => ({
  init: () => {
    sdk.inits += 1;
  },
  captureException: (error: unknown) => void sdk.captured.push(error),
}));

const DSN = "https://testkey@errors.sylo.im/7";

async function fresh() {
  vi.resetModules();
  sdk.inits = 0;
  sdk.captured.length = 0;
  return import("./reporting.ts");
}

beforeEach(() => {
  sdk.captured.length = 0;
});

describe("error reporting held for the pin", () => {
  it("sends what was caught meanwhile once the install turns out to have no pin", async () => {
    const reporting = await fresh();
    reporting.holdErrorReporting();
    reporting.reportError(new Error("early"), "app.unhandled");
    expect(sdk.captured).toHaveLength(0);
    expect(reporting.startErrorReporting(DSN, "staging", "abc1234")).toBe("on");
    expect(sdk.captured).toHaveLength(1);
  });

  it("sends nothing, then or later, from an install pinned to a person's server", async () => {
    const reporting = await fresh();
    reporting.holdErrorReporting();
    reporting.reportError(new Error("early"), "app.unhandled");
    expect(reporting.startErrorReporting(DSN, "staging", "abc1234", { pinned: true })).toBe("off");
    reporting.reportError(new Error("later"), "app.unhandled");
    expect(sdk.inits).toBe(0);
    expect(sdk.captured).toHaveLength(0);
  });

  it("stops for good in a run where the person chose a server", async () => {
    const reporting = await fresh();
    reporting.startErrorReporting(DSN, "staging", "abc1234");
    reporting.stopErrorReporting();
    reporting.reportError(new Error("after"), "app.unhandled");
    expect(sdk.captured).toHaveLength(0);
    expect(reporting.reportingNow()).toBe("off");
  });

  it("holds at most the first few", async () => {
    const reporting = await fresh();
    reporting.holdErrorReporting();
    for (let n = 0; n < 50; n += 1) {
      reporting.reportError(new Error(`e${n}`), "app.unhandled");
    }
    reporting.startErrorReporting(DSN, "staging", "abc1234");
    expect(sdk.captured).toHaveLength(20);
  });
});

describe("error reporting started for the install's pin", () => {
  const pinOf = { keyId: "k" } as never;
  const known = (pin: unknown) => ({ offered: true, now: () => ({ known: true as const, pin: pin as never }) });

  it("starts at once, as it always did, in a build that offers no server", async () => {
    const reporting = await fresh();
    reporting.startForPin({ offered: false, now: () => ({ known: true, pin: undefined }) }, DSN, "staging", "abc1234");
    expect(reporting.reportingNow()).toBe("on");
    expect(sdk.inits).toBe(1);
  });

  // Breaks if a pin known at once is waited for: the window with no pin would start its reporting a turn late, and miss what that turn throws
  it("starts in the same turn where the pin is known already, on for none and off for a pin", async () => {
    let reporting = await fresh();
    reporting.startForPin(known(undefined), DSN, "staging", "abc1234");
    expect(reporting.reportingNow()).toBe("on");
    reporting = await fresh();
    reporting.startForPin(known(pinOf), DSN, "staging", "abc1234");
    reporting.reportError(new Error("later"), "app.unhandled");
    expect(reporting.reportingNow()).toBe("off");
    expect(sdk.inits).toBe(0);
    expect(sdk.captured).toHaveLength(0);
  });

  it("holds what is caught until a pin being read is known, and sends none for a pin or for one that can't be read", async () => {
    for (const [reading, sent] of [
      [Promise.resolve(undefined), 1],
      [Promise.resolve(pinOf), 0],
      [Promise.reject(new Error("refused")), 0],
    ] as const) {
      const reporting = await fresh();
      reading.catch(() => undefined);
      reporting.startForPin({ offered: true, now: () => ({ known: false, reading }) }, DSN, "staging", "abc1234");
      reporting.reportError(new Error("early"), "app.unhandled");
      expect(sdk.captured).toHaveLength(0);
      await reading.catch(() => undefined);
      await Promise.resolve();
      expect(sdk.captured).toHaveLength(sent);
    }
  });
});
