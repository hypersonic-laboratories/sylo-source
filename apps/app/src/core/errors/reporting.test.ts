// What the app hands the SDK for an error it reports: a stand-in, and for an error with no frames of its own, the frames of where it was
// reported, as a cause of their own. The SDK itself is stood in for: what it makes of the stand-in is the diagnostics package's to test.
import { REPORTED_FROM, REPORTED_FROM_TEXT } from "@sylo/diagnostics/error-event";
import { parseStack } from "@sylo/diagnostics/stack";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ captured: [] as unknown[], hints: [] as unknown[] }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./client.ts", () => ({
  init: () => undefined,
  captureException: (error: unknown, hint: unknown) => {
    sdk.captured.push(error);
    sdk.hints.push(hint);
    return "a".repeat(32);
  },
}));

const { reportError, reportNative, startErrorReporting } = await import("./reporting.ts");

const CANARY = "canary-0c4e7a91-app";

beforeAll(() => {
  expect(startErrorReporting("https://testkey@errors.sylo.im/7", "staging", "abc1234")).toBe("on");
});

beforeEach(() => {
  sdk.captured.length = 0;
  sdk.hints.length = 0;
});

function functionsOf(error: unknown): (string | undefined)[] {
  return error instanceof Error ? parseStack(error.stack ?? "").map((frame) => frame.function) : [];
}

describe("reportError", () => {
  it("hands a value that isn't an Error, which has no frames, with the frames of where it was reported, marked as theirs", () => {
    function reportingSite(): void {
      reportError(`Keychain said ${CANARY}`, "device.open");
    }
    reportingSite();
    const [standIn] = sdk.captured;
    expect(standIn).toBeInstanceOf(Error);
    expect(standIn).toMatchObject({ name: "NonError", message: "", stack: "NonError" });
    const site = (standIn as Error).cause;
    expect(site).toMatchObject({ name: REPORTED_FROM, message: REPORTED_FROM_TEXT });
    expect(functionsOf(site)).toContain("reportingSite");
    expect(JSON.stringify({ standIn, site, stacks: [(standIn as Error).stack, (site as Error).stack] })).not.toContain(CANARY);
  });

  it("hands an error with frames of its own as it is, with no report site", () => {
    function failing(): Error {
      return new Error(`could not open ${CANARY}`);
    }
    reportError(failing(), "device.open");
    const [standIn] = sdk.captured;
    expect(functionsOf(standIn)).toContain("failing");
    expect((standIn as Error).cause).toBeUndefined();
  });
});

describe("reportNative", () => {
  it("hands a panic of the desktop app's native side as its place alone, tagged as the native side's", () => {
    reportNative({ site: "desktop.panic", code: "hands", system: "macos", at: { file: "src/hands/exec.rs", line: 412 } });
    const [standIn] = sdk.captured;
    expect(standIn).toMatchObject({ name: "NativePanic", message: "" });
    expect(parseStack((standIn as Error).stack ?? "")).toEqual([
      { function: "hands", filename: "src/hands/exec.rs", abs_path: "src/hands/exec.rs", lineno: 412, colno: 1, in_app: true },
    ]);
    expect((standIn as Error).cause).toBeUndefined();
    expect(sdk.hints).toEqual([{ tags: { component: "desktop-native", site: "desktop.panic", platform: "macos", error_code: "hands" } }]);
  });

  it("hands a run that never ended cleanly with the reporting code's frames, as it has none", () => {
    reportNative({ site: "desktop.unclean_exit", code: "desktop.unclean_exit", system: "windows" });
    const [standIn] = sdk.captured;
    expect(standIn).toMatchObject({ name: "UncleanExit", message: "", stack: "UncleanExit" });
    expect((standIn as Error).cause).toMatchObject({ name: REPORTED_FROM });
    expect(sdk.hints).toEqual([
      { tags: { component: "desktop-native", site: "desktop.unclean_exit", platform: "windows", error_code: "desktop.unclean_exit" } },
    ]);
  });
});
