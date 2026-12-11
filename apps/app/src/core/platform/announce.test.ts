import { afterEach, describe, expect, it, vi } from "vitest";

import { speak, type Voices } from "./announce.ts";

// the real react-native cannot be parsed by Node: `speak` is pure, and `announce` is tested below with the platform each time
// biome-ignore lint/style/useNamingConvention: React Native's own names
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AccessibilityInfo: {} }));

/** The three voices, each recording what it was told. */
function voices() {
  const said: string[] = [];
  const v: Voices = {
    ios: (m, assertive) => void said.push(`ios:${assertive ? "high" : "queue"}:${m}`),
    android: (m) => void said.push(`android:${m}`),
    web: (m, assertive) => void said.push(`web:${assertive ? "assertive" : "polite"}:${m}`),
  };
  return { said, v };
}

describe("speak: one call, every platform", () => {
  it("iOS keeps its queued and high-priority speech", () => {
    const { said, v } = voices();
    speak("ios", v, "Tap to copy");
    speak("ios", v, "That code didn't work.", { assertive: true });
    expect(said).toEqual(["ios:queue:Tap to copy", "ios:high:That code didn't work."]);
  });

  it("Android speaks through TalkBack's announcement", () => {
    const { said, v } = voices();
    speak("android", v, "Tap to copy");
    speak("android", v, "That code didn't work.", { assertive: true });
    expect(said).toEqual(["android:Tap to copy", "android:That code didn't work."]);
  });

  it("the web writes to its live region, polite or assertive", () => {
    const { said, v } = voices();
    speak("web", v, "Tap to copy");
    speak("web", v, "That code didn't work.", { assertive: true });
    expect(said).toEqual(["web:polite:Tap to copy", "web:assertive:That code didn't work."]);
  });

  it("says nothing for nothing", () => {
    const { said, v } = voices();
    for (const os of ["ios", "android", "web"]) {
      speak(os, v, "");
      speak(os, v, null);
      speak(os, v, undefined);
    }
    expect(said).toEqual([]);
  });

  it("a line a live region already carries is left to it where the platform reads live regions, and said on iOS, which does not", () => {
    const { said, v } = voices();
    for (const os of ["ios", "android", "web"]) {
      speak(os, v, "Saved", { shownIn: "live-region" });
    }
    expect(said).toEqual(["ios:queue:Saved"]);
  });

  it("a line an alert node already carries is left to the browser, and said on both phones", () => {
    const { said, v } = voices();
    for (const os of ["ios", "android", "web"]) {
      speak(os, v, "Wrong code", { assertive: true, shownIn: "alert" });
    }
    expect(said).toEqual(["ios:high:Wrong code", "android:Wrong code"]);
  });

  it("an unknown platform says nothing rather than guessing", () => {
    const { said, v } = voices();
    speak("windows", v, "Tap to copy");
    expect(said).toEqual([]);
  });
});

describe("announce, the helper the app calls, on each platform", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("react-native");
    vi.doUnmock("./live-announcer.ts");
  });

  /** `announce` as a device of `os` runs it, with the platform's own speech replaced by spies. */
  async function on(os: "ios" | "android" | "web") {
    const info = { announceForAccessibility: vi.fn(), announceForAccessibilityWithOptions: vi.fn() };
    const web = vi.fn();
    vi.resetModules();
    // biome-ignore lint/style/useNamingConvention: React Native's own names
    vi.doMock("react-native", () => ({ Platform: { OS: os }, AccessibilityInfo: info }));
    vi.doMock("./live-announcer.ts", () => ({ announceOnWeb: web }));
    const { announce } = await import("./announce.ts");
    return { announce, info, web };
  }

  it("iOS: VoiceOver with a queue, or high priority for an error; nothing on the web or through Android's call", async () => {
    const { announce, info, web } = await on("ios");
    announce("Tap to copy");
    announce("Wrong code", { assertive: true });
    expect(info.announceForAccessibilityWithOptions.mock.calls).toEqual([
      ["Tap to copy", { queue: true, priority: "default" }],
      ["Wrong code", { queue: false, priority: "high" }],
    ]);
    expect(info.announceForAccessibility).not.toHaveBeenCalled();
    expect(web).not.toHaveBeenCalled();
  });

  it("iOS: falls back to the plain announcement where the options one is missing", async () => {
    const { announce, info } = await on("ios");
    info.announceForAccessibilityWithOptions.mockImplementation(() => {
      throw new Error("not on this version");
    });
    announce("Tap to copy");
    expect(info.announceForAccessibility).toHaveBeenCalledWith("Tap to copy");
  });

  it("Android: AccessibilityInfo.announceForAccessibility (it was silent before)", async () => {
    const { announce, info, web } = await on("android");
    announce("Tap to copy");
    expect(info.announceForAccessibility).toHaveBeenCalledWith("Tap to copy");
    expect(info.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
    expect(web).not.toHaveBeenCalled();
  });

  it("web: the page's live region (it was silent before)", async () => {
    const { announce, info, web } = await on("web");
    announce("Tap to copy");
    announce("Wrong code", { assertive: true });
    expect(web.mock.calls).toEqual([
      ["Tap to copy", { assertive: false }],
      ["Wrong code", { assertive: true }],
    ]);
    expect(info.announceForAccessibility).not.toHaveBeenCalled();
    expect(info.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
  });
});
