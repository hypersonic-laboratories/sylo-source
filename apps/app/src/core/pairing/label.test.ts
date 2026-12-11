// The label this device writes in the web build: a browser tab names its browser, the desktop app's window names the app on its system, though
// its web view's User-Agent names a browser too (WebView2's says Edge, WebKitGTK's says Safari).
import { STAGING_APP_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deviceLabel, labelFrom } from "./label.ts";

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-device", () => ({ modelName: null, manufacturer: null, osName: "Windows", osVersion: "10" }));

const WEBVIEW2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0";
const WEBKITGTK = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const WKWEBVIEW = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

afterEach(() => {
  vi.unstubAllGlobals();
});

function page(protocol: string, hostname: string, platform: string, userAgent: string) {
  vi.stubGlobal("location", { protocol, hostname });
  vi.stubGlobal("navigator", { platform, userAgent });
}

describe("the label the desktop app's window writes", () => {
  it("is the app on its system, never the browser its web view's User-Agent names", () => {
    page("https:", "tauri.localhost", "Win32", WEBVIEW2);
    expect(deviceLabel()).toBe("Sylo on Windows");
    page("tauri:", "localhost", "Linux x86_64", WEBKITGTK);
    expect(deviceLabel()).toBe("Sylo on Linux");
    page("tauri:", "localhost", "MacIntel", WKWEBVIEW);
    expect(deviceLabel()).toBe("Sylo on Mac");
  });

  it("leaves a browser tab named by its browser, Edge on Windows included", () => {
    page("https:", STAGING_APP_HOST, "Win32", WEBVIEW2);
    expect(deviceLabel()).toBe("Edge on Windows");
  });

  it("takes the desktop system over every other fact", () => {
    expect(labelFrom({ model: null, os: "Windows", version: "10", userAgent: WEBVIEW2, desktop: "windows" })).toBe("Sylo on Windows");
    expect(labelFrom({ model: null, os: "Windows", version: "10", userAgent: WEBVIEW2 })).toBe("Edge on Windows");
  });
});
