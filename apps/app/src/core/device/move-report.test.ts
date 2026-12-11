// The event a failed move sends: the SDK is stood in for, so the exception and tags it is handed are the app's own.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PRODUCTION_GLITCHTIP_HOST } from "../errors/options.ts";
import { startErrorReporting } from "../errors/reporting.ts";
import { reportMoveFailure, reportOpenFailure, reportScopesFailure } from "./move-report.ts";

const sentry = vi.hoisted(() => ({ captured: [] as [unknown, unknown][] }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

vi.mock("../errors/client.ts", () => ({
  init: (): void => undefined,
  captureException: (error: unknown, hint: unknown): string => {
    sentry.captured.push([error, hint]);
    return "a".repeat(32);
  },
}));

describe("reportMoveFailure", () => {
  beforeAll(() => {
    expect(startErrorReporting(`https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`, "staging", "abc1234")).toBe("on");
  });

  it("sends the failure's code as the event's error code, where it was caught, and no message", () => {
    reportMoveFailure("keys:ERR_KEY_FAILURE:-34018");
    expect(sentry.captured).toHaveLength(1);
    const [error, hint] = sentry.captured[0] ?? [];
    expect(hint).toEqual({ tags: { component: "app", site: "device.move", platform: "ios", error_code: "keys:ERR_KEY_FAILURE:-34018" } });
    expect(error).toMatchObject({ name: "DeviceMoveError", message: "" });
  });

  it("sends a failed open's code the same way, under its own site", () => {
    reportOpenFailure("open:keys:tag:TypeError");
    const [error, hint] = sentry.captured.at(-1) ?? [];
    expect(hint).toEqual({ tags: { component: "app", site: "device.open", platform: "ios", error_code: "open:keys:tag:TypeError" } });
    expect(error).toMatchObject({ name: "DeviceOpenError", message: "" });
  });

  it("sends a failed addition of scopes the same way, under its own site", () => {
    reportScopesFailure("scopes:post:bundle_refused");
    const [error, hint] = sentry.captured.at(-1) ?? [];
    expect(hint).toEqual({ tags: { component: "app", site: "device.scopes", platform: "ios", error_code: "scopes:post:bundle_refused" } });
    expect(error).toMatchObject({ name: "DeviceScopesError", message: "" });
  });
});
