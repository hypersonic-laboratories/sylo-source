// The AI-app list's rules (./assistant-apps.ts) over a fake phone, and the three places the list lives, which must name the same apps: the
// words here, the native module's packages and the manifest's `<queries>`, and iOS's declared schemes.
import { describe, expect, test, vi } from "vitest";

vi.mock("expo-linking", () => ({ canOpenURL: async () => false, openURL: async () => true }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("../../../modules/sylo-apps", () => ({ SyloApps: null }));
vi.mock("../../core/links/open-url", () => ({ openSystem: async () => true }));

import {
  type AppPorts,
  ASSISTANT_APPS,
  assistantAppOpenedAt,
  installedAssistantApps,
  openAddress,
  openAssistantApp,
  preferredAssistantApp,
} from "./assistant-apps";
import { ASSISTANTS } from "./assistants";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const module_ = node.getBuiltinModule("node:module") as { createRequire(url: string): (id: string) => unknown };

function ports(os: string, more: Partial<AppPorts> = {}): AppPorts & { opened: string[] } {
  const opened: string[] = [];
  return {
    os,
    native: null,
    canOpenURL: async () => false,
    openURL: async (url) => void opened.push(url),
    openApp: async (_app, url) => void opened.push(url),
    opened,
    ...more,
  };
}

describe("which AI apps are here", () => {
  test("on Android: the apps the module says it can open, in the list's order", async () => {
    const native = { installed: () => ["gemini", "chatgpt"], open: () => true };
    expect(await installedAssistantApps(ports("android", { native }))).toEqual(["chatgpt", "gemini"]);
    // a word the module invents is not on the list; a build without the module has none
    expect(await installedAssistantApps(ports("android", { native: { installed: () => ["other"], open: () => true } }))).toEqual([]);
    expect(await installedAssistantApps(ports("android"))).toEqual([]);
  });

  test("on iOS: each app whose scheme can be opened; a scheme that throws is not there", async () => {
    const canOpenURL = async (url: string) => {
      if (url === "claude://") return true;
      if (url === "chatgpt://") throw new Error("not declared");
      return false;
    };
    expect(await installedAssistantApps(ports("ios", { canOpenURL }))).toEqual(["claude"]);
  });

  test("on the web: none", async () => {
    expect(await installedAssistantApps(ports("web", { canOpenURL: async () => true, native: { installed: () => ["chatgpt"], open: () => true } }))).toEqual(
      [],
    );
  });

  test("the first installed in the list's order is the pick, ChatGPT when there is none", () => {
    expect(preferredAssistantApp(["gemini", "claude"])).toBe("claude");
    expect(preferredAssistantApp(["gemini"])).toBe("gemini");
    expect(preferredAssistantApp([])).toBe("chatgpt");
    expect(preferredAssistantApp(["something else"])).toBe("chatgpt");
  });
});

describe("opening one", () => {
  test("Android opens the app itself, and its address only when the app won't open", async () => {
    const asked: string[] = [];
    const here = ports("android", { native: { installed: () => ["claude"], open: (word) => (asked.push(word), true) } });
    expect(await openAssistantApp("claude", here)).toBe("app");
    expect(asked).toEqual(["claude"]);
    expect(here.opened).toEqual([]);
    const refuses = ports("android", { native: { installed: () => [], open: () => false } });
    expect(await openAssistantApp("claude", refuses)).toBe("link");
    expect(refuses.opened).toEqual([ASSISTANTS.Claude.url]);
    const throws = ports("android", {
      native: {
        installed: () => [],
        open: () => {
          throw new Error("gone");
        },
      },
    });
    expect(await openAssistantApp("gemini", throws)).toBe("link");
    expect(throws.opened).toEqual([ASSISTANTS.Gemini.url]);
  });

  test("iOS and the web open the app's https address, and a link that fails still answers", async () => {
    const phone = ports("ios");
    expect(await openAssistantApp("chatgpt", phone)).toBe("link");
    expect(phone.opened).toEqual([ASSISTANTS.ChatGPT.url]);
    const broken = ports("web", {
      openURL: async () => {
        throw new Error("blocked");
      },
    });
    expect(await openAssistantApp("claude", broken)).toBe("link");
  });

  test("remembers when an app was last opened from here, and not for a word that is not on the list", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_760_000_000_000);
      await openAssistantApp("claude", ports("web"));
      expect(assistantAppOpenedAt()).toBe(1_760_000_000_000);
      vi.setSystemTime(1_760_000_100_000);
      await openAssistantApp("nonsense", ports("web"));
      expect(assistantAppOpenedAt()).toBe(1_760_000_000_000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a word that is not on the list opens nothing, whatever it says", async () => {
    const native = { installed: () => [], open: vi.fn(() => true) };
    const phone = ports("android", { native });
    expect(await openAssistantApp("com.evil.app", phone)).toBe("link");
    expect(await openAssistantApp("https://example.invalid", phone)).toBe("link");
    expect(native.open).not.toHaveBeenCalled();
    expect(phone.opened).toEqual([]);
  });
});

describe("opening an address", () => {
  const io = () => {
    const calls: string[][] = [];
    return { calls, openTab: (url: string) => void calls.push(["tab", url]), openLink: async (url: string) => void calls.push(["link", url]) };
  };

  test("on the web is a new tab, never the chat's own", async () => {
    const fake = io();
    await openAddress(ASSISTANTS.ChatGPT.url, "web", fake);
    expect(fake.calls).toEqual([["tab", ASSISTANTS.ChatGPT.url]]);
  });

  test("on the web an assistant's app opens through that new tab", async () => {
    const fake = io();
    await openAssistantApp("claude", ports("web", { openURL: (url) => openAddress(url, "web", fake) }));
    expect(fake.calls).toEqual([["tab", ASSISTANTS.Claude.url]]);
  });

  test("on a phone is the system's link", async () => {
    for (const os of ["ios", "android"]) {
      const fake = io();
      await openAddress(ASSISTANTS.Gemini.url, os, fake);
      expect(fake.calls).toEqual([["link", ASSISTANTS.Gemini.url]]);
    }
  });
});

describe("the three places the list lives name the same apps", () => {
  const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
  const plugin = () => module_.createRequire(import.meta.url)("../../../modules/sylo-apps/app.plugin.js") as { ASSISTANT_PACKAGES: string[] };

  test("the module's packages are the manifest's `<queries>`", () => {
    const kotlin = read("../../../modules/sylo-apps/android/src/main/java/expo/modules/sylo/apps/SyloAppsModule.kt");
    const inModule = [...kotlin.matchAll(/"(\w+)" to "([\w.]+)"/g)].map((m) => [m[1], m[2]]);
    expect(inModule.map(([, pkg]) => pkg)).toEqual(plugin().ASSISTANT_PACKAGES);
    expect(inModule.map(([word]) => word)).toEqual(ASSISTANT_APPS.map((app) => app.word));
  });

  test("the plugin adds each package once, however often it runs", () => {
    expect(plugin().ASSISTANT_PACKAGES).toHaveLength(ASSISTANT_APPS.length);
  });

  test("iOS declares each app's scheme", () => {
    const config = JSON.parse(read("../../../app.json")) as { expo: { ios: { infoPlist: { LSApplicationQueriesSchemes?: string[] } } } };
    expect(config.expo.ios.infoPlist.LSApplicationQueriesSchemes).toEqual(ASSISTANT_APPS.map((app) => app.scheme));
  });
});

describe("a phone hands the app's address on", () => {
  test("iOS and Android give openApp the app address and the web page", async () => {
    for (const os of ["ios", "android"]) {
      const seen: (string | undefined)[][] = [];
      await openAssistantApp("claude", ports(os, { openApp: async (app, url) => void seen.push([app, url]) }));
      expect(seen).toEqual([["claude://", ASSISTANTS.Claude.url]]);
    }
  });
});
