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
