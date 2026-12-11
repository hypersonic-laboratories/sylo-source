// The switch that has a browser log in through a phone: off, every page keeps the web build's interim device as before; on, a browser is a
// companion and makes no device, while the desktop app's window, which runs the same web build, and the phones keep theirs. It is on where
// the build says so, or where its environment is listed and the build says nothing.
import { STAGING_APP_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPANION_ENVIRONMENTS, isDesktopWindow, type PageAddress, type PageFacts, pageLoginOf, thisPageLogin } from "./web-login.ts";

const STAGING: PageAddress = { protocol: "https:", hostname: STAGING_APP_HOST };
const LOCAL: PageAddress = { protocol: "http:", hostname: "localhost" };
const MAC_WINDOW: PageAddress = { protocol: "tauri:", hostname: "localhost" };
const WINDOWS_WINDOW: PageAddress = { protocol: "https:", hostname: "tauri.localhost" };
const browser = (facts: Partial<PageFacts>): PageFacts => ({ setting: undefined, environment: "staging", platform: "web", address: STAGING, ...facts });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the web login switch", () => {
  it("is on, with the build saying nothing, in the environments the list names and in no other", () => {
    for (const environment of COMPANION_ENVIRONMENTS) {
      expect(pageLoginOf(browser({ environment }))).toBe("companion");
    }
    expect(pageLoginOf(browser({ environment: "elsewhere" }))).toBe("device");
  });

  // The interim web device is a dev device, which a production chain refuses: a production browser can only log in through a full device.
  it("is on for production's browsers, which hold no keys of their own", () => {
    expect(COMPANION_ENVIRONMENTS).toEqual(["staging", "production"]);
    expect(pageLoginOf(browser({ environment: "production" }))).toBe("companion");
    expect(pageLoginOf(browser({ environment: "production", address: MAC_WINDOW }))).toBe("device");
  });

  it("off for every environment, keeps the interim device in every browser and window", () => {
    for (const setting of [undefined, "", "0", "true", "on", " 1"]) {
      for (const address of [STAGING, LOCAL, MAC_WINDOW, WINDOWS_WINDOW]) {
        for (const environment of [undefined, "local", "staging"]) {
          expect(pageLoginOf(browser({ setting, environment, address }), [])).toBe("device");
        }
      }
    }
  });

  it("on by the build, has a browser log in through a phone", () => {
    expect(pageLoginOf(browser({ setting: "1" }))).toBe("companion");
    expect(pageLoginOf(browser({ setting: "1", environment: undefined, address: LOCAL }))).toBe("companion");
  });

  it("on for an environment, has its browsers log in through a phone unless the build says no, and no other environment's", () => {
    const flipped = ["staging"];
    expect(pageLoginOf(browser({}), flipped)).toBe("companion");
    expect(pageLoginOf(browser({ setting: "0" }), flipped)).toBe("device");
    expect(pageLoginOf(browser({ environment: "local", address: LOCAL }), flipped)).toBe("device");
    expect(pageLoginOf(browser({ environment: undefined, address: LOCAL }), ["local"])).toBe("companion");
  });

  it("on, leaves the desktop window its device, on macOS and Linux as on Windows", () => {
    expect(isDesktopWindow(MAC_WINDOW)).toBe(true);
    expect(isDesktopWindow(WINDOWS_WINDOW)).toBe(true);
    expect(isDesktopWindow(STAGING)).toBe(false);
    for (const address of [MAC_WINDOW, WINDOWS_WINDOW]) {
      expect(pageLoginOf(browser({ setting: "1", address }))).toBe("device");
      expect(pageLoginOf(browser({ address }), ["staging"])).toBe("device");
    }
  });

  it("on, never touches a phone build", () => {
    for (const platform of ["ios", "android"]) {
      expect(pageLoginOf(browser({ setting: "1", platform, address: undefined }), ["staging"])).toBe("device");
    }
  });

  it("reads the build's switch and environment and the page's own address", () => {
    vi.stubGlobal("location", STAGING);
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_WEB_COMPANION", "0");
    expect(thisPageLogin("web")).toBe("device");
    vi.stubEnv("EXPO_PUBLIC_SYLO_WEB_COMPANION", "1");
    expect(thisPageLogin("web")).toBe("companion");
    vi.stubGlobal("location", WINDOWS_WINDOW);
    expect(thisPageLogin("web")).toBe("device");
    vi.stubGlobal("location", undefined);
    expect(thisPageLogin("ios")).toBe("device");
  });
});
