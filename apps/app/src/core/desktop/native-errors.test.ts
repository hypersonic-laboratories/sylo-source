// What the page reports for the desktop app's native side: a panic's place and category, a run that never ended cleanly, and an update that
// stopped short, each once.
import { describe, expect, it, vi } from "vitest";

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));

const { nativeEvents, reportNativeDiagnostics, reportUpdateFailure } = await import("./native-errors.ts");
type Reported = import("../errors/reporting.ts").NativeEvent;

describe("the native side's reports", () => {
  it("become a panic's event and an unclean exit's", () => {
    expect(
      nativeEvents({
        panic: { file: "src/hands/exec.rs", line: 412, category: "hands", version: "1.4.0" },
        uncleanExit: true,
        system: "linux",
        version: "1.4.0",
      }),
    ).toEqual([
      { site: "desktop.panic", code: "hands", system: "linux", at: { file: "src/hands/exec.rs", line: 412 } },
      { site: "desktop.unclean_exit", code: "desktop.unclean_exit", system: "linux" },
    ]);
    expect(nativeEvents({ panic: undefined, uncleanExit: false, system: "macos", version: "1.4.0" })).toEqual([]);
  });

  it("are taken once at a launch, and nothing is reported where there is none", async () => {
    const reported: Reported[] = [];
    await reportNativeDiagnostics(
      () => Promise.resolve({ panic: undefined, uncleanExit: true, system: "windows", version: "1.4.0" }),
      (event) => reported.push(event),
    );
    expect(reported).toEqual([{ site: "desktop.unclean_exit", code: "desktop.unclean_exit", system: "windows" }]);
    await reportNativeDiagnostics(
      () => Promise.resolve(undefined),
      (event) => reported.push(event),
    );
    await reportNativeDiagnostics(
      () => Promise.reject(new Error("no window")),
      (event) => reported.push(event),
    );
    expect(reported).toHaveLength(1);
  });

  it("report an update that stopped short by its code, once a run for each version and reason", () => {
    const reported: Reported[] = [];
    const report = (event: Reported) => reported.push(event);
    reportUpdateFailure({ state: "current" }, report);
    reportUpdateFailure({ state: "failed", code: "signature", version: "1.4.1" }, report);
    reportUpdateFailure({ state: "failed", code: "signature", version: "1.4.1" }, report);
    reportUpdateFailure({ state: "failed", code: "download", version: "1.4.1" }, report);
    reportUpdateFailure(undefined, report);
    // a build held that Restart couldn't put in place is an install that failed, with the reason in the code
    reportUpdateFailure({ state: "ready", version: "1.4.1" }, report);
    reportUpdateFailure({ state: "ready", version: "1.4.1", problem: "permission" }, report);
    reportUpdateFailure({ state: "ready", version: "1.4.1", problem: "permission" }, report);
    expect(reported).toEqual([
      { site: "desktop.update", code: "update.signature_refused", system: "windows" },
      { site: "desktop.update", code: "update.download_failed", system: "windows" },
      { site: "desktop.update", code: "update.install_failed.permission", system: "windows" },
    ]);
  });
});
