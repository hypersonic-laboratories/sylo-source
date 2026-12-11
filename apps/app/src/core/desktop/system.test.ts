import { STAGING_APP_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it, vi } from "vitest";

import { desktopSystem, desktopSystemOf } from "./system.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the desktop window's system", () => {
  it("is Windows at the address WebView2 serves the app at, whatever platform it reports", () => {
    expect(desktopSystemOf({ protocol: "https:", hostname: "tauri.localhost" }, "Win32")).toBe("windows");
    expect(desktopSystemOf({ protocol: "https:", hostname: "tauri.localhost" }, undefined)).toBe("windows");
  });

  it("is macOS or Linux at tauri://localhost, by the platform the web view reports", () => {
    expect(desktopSystemOf({ protocol: "tauri:", hostname: "localhost" }, "MacIntel")).toBe("macos");
    expect(desktopSystemOf({ protocol: "tauri:", hostname: "localhost" }, "Linux x86_64")).toBe("linux");
    expect(desktopSystemOf({ protocol: "tauri:", hostname: "localhost" }, undefined)).toBeUndefined();
  });

  it("is none in a browser tab, whatever its browser and system", () => {
    expect(desktopSystemOf({ protocol: "https:", hostname: STAGING_APP_HOST }, "Win32")).toBeUndefined();
    expect(desktopSystemOf({ protocol: "http:", hostname: "localhost" }, "MacIntel")).toBeUndefined();
    expect(desktopSystemOf(undefined, "Win32")).toBeUndefined();
  });

  it("reads this page's address and platform, and is none where the page has no address", () => {
    expect(desktopSystem()).toBeUndefined();
    vi.stubGlobal("location", { protocol: "https:", hostname: "tauri.localhost" });
    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0" });
    expect(desktopSystem()).toBe("windows");
    vi.stubGlobal("location", { protocol: "tauri:", hostname: "localhost" });
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    expect(desktopSystem()).toBe("linux");
  });
});
