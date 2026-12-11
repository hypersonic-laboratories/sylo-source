// How a link opens (./new-tab.ts, ./open-url.ts): a new tab on the web (`noopener,noreferrer` and no size or place, which would make Chrome open a
// popup window), the browser sheet or the system's way on a phone. The source scan keeps a later call from bringing the popup back.
import { describe, expect, test, vi } from "vitest";

vi.mock("expo-web-browser", () => ({ openBrowserAsync: async () => ({ type: "opened" }) }));
// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "web" }, Linking: { openURL: async () => true } }));

import { filePathOf } from "../../../test-support/file-path.ts";
import { openViaDesktop } from "./desktop-open.ts";
import { isDeadWebLink, isWebAddress, notePointerDown, openInNewTab, pressWasDrag, selectionHeld } from "./new-tab.ts";
import { type LinkPorts, openApp, openPage, openSystem } from "./open-url.ts";

// the app's tests have no Node types: the few calls the scan makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { recursive: true }): string[];
};

function ports(os: string, desktop = false, installed: string[] = []): LinkPorts & { calls: [string, string][] } {
  const calls: [string, string][] = [];
  return {
    os,
    calls,
    desktop: desktop
      ? async (url) => {
          calls.push(["desktop", url]);
          return true;
        }
      : undefined,
    openTab: async (url) => {
      calls.push(["tab", url]);
      return true;
    },
    browserSheet: async (url) => void calls.push(["sheet", url]),
    system: async (url) => void calls.push(["system", url]),
    canOpen: async (url) => installed.includes(url),
  };
}

describe("a new tab", () => {
  test("is window.open with the address, _blank and noopener,noreferrer only", async () => {
    const args: unknown[][] = [];
    expect(await openInNewTab("https://example.com/a", (...a) => void args.push(a), undefined)).toBe(true);
    expect(args).toEqual([["https://example.com/a", "_blank", "noopener,noreferrer"]]);
  });

  test("refuses an address that is not a web address", async () => {
    const args: unknown[][] = [];
    for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/hosts", "sylo://x", "//example.com", ""]) {
      expect(await openInNewTab(url, (...a) => void args.push(a), undefined)).toBe(false);
    }
    expect(args).toEqual([]);
  });

  test("in the desktop app's window opens no window at all: the address goes to the app's command, and its answer is the result", async () => {
    const opened: unknown[][] = [];
    const sent: string[] = [];
    const taken = async (url: string) => {
      sent.push(url);
      return { ok: true };
    };
    expect(await openInNewTab("https://example.com/a", (...a) => void opened.push(a), taken)).toBe(true);
    expect(sent).toEqual(["https://example.com/a"]);
    expect(opened).toEqual([]);
    expect(
      await openInNewTab(
        "https://example.com/a",
        (...a) => void opened.push(a),
        async () => ({ ok: false, code: "ERR_UNOPENED" }),
      ),
    ).toBe(false);
    expect(await openInNewTab("javascript:alert(1)", undefined, taken)).toBe(false);
    expect(sent).toEqual(["https://example.com/a"]);
  });
});

describe("a click that ends a drag", () => {
  const at = (x: number, y: number) => ({ nativeEvent: { clientX: x, clientY: y } });
  const none = () => null;

  test("is no tap on the link when the pointer travelled more than a few px", () => {
    notePointerDown(at(100, 50));
    expect(pressWasDrag(at(240, 50), none)).toBe(true);
    notePointerDown(at(100, 50));
    expect(pressWasDrag(at(104, 53), none)).toBe(true);
  });

  test("a plain click (a pixel of travel, or none) opens", () => {
    notePointerDown(at(100, 50));
    expect(pressWasDrag(at(100.2, 50), none)).toBe(false);
    notePointerDown(at(100, 50));
    expect(pressWasDrag(at(101, 51), none)).toBe(false);
  });

  test("is no tap when words are selected, even with no travel read", () => {
    expect(selectionHeld(() => ({ toString: () => "the docs page" }))).toBe(true);
    expect(selectionHeld(() => ({ toString: () => "" }))).toBe(false);
    expect(selectionHeld(() => null)).toBe(false);
    notePointerDown({ nativeEvent: {} });
    expect(pressWasDrag(at(1, 1), () => ({ toString: () => "words" }))).toBe(true);
  });

  test("is never a key: Enter on a focused link opens it, even with words selected elsewhere", () => {
    const key = { nativeEvent: { type: "keydown", key: "Enter" } };
    expect(pressWasDrag(key, () => ({ toString: () => "words selected elsewhere" }))).toBe(false);
  });

  test("is read on the web only: both link texts note the press and ask, and nothing of it is native", () => {
    const words = fs.readFileSync(filePathOf(new URL("../../fx/StreamingText.tsx", import.meta.url)), "utf8");
    const markdown = fs.readFileSync(filePathOf(new URL("../chat/markdown-text.tsx", import.meta.url)), "utf8");
    expect(words).toMatch(/WEB_LINKS && s\.href \? \(\{ onPointerDown: notePointerDown \}/);
    expect(words).toMatch(/WEB_LINKS && pressWasDrag\(e\)/);
    expect(markdown).toMatch(/Platform\.OS === "web" \? \(\{ onPointerDown: notePointerDown \}/);
    expect(markdown).toMatch(/Platform\.OS === "web" && pressWasDrag\(e\)/);
  });
});

describe("the desktop app's command", () => {
  test("opened is only the app's own yes: a refusal, an odd answer and a command that throws are all not opened", async () => {
    expect(await openViaDesktop(async () => ({ ok: true }), "https://example.com/")).toBe(true);
    for (const answer of [{ ok: false, code: "ERR_UNOPENED" }, { ok: false, code: "ERR_INVALID" }, { ok: "true" }, null, undefined, "ok", [true], {}]) {
      expect(await openViaDesktop(async () => answer, "https://example.com/"), JSON.stringify(answer)).toBe(false);
    }
    expect(
      await openViaDesktop(async () => {
        throw new Error("no such command");
      }, "https://example.com/"),
    ).toBe(false);
  });
});

describe("a page outside the app", () => {
  test("opens in a new tab on the web and in the browser sheet on a phone", async () => {
    const web = ports("web");
    await openPage("https://example.com/a", web);
    expect(web.calls).toEqual([["tab", "https://example.com/a"]]);
    for (const os of ["ios", "android"]) {
      const phone = ports(os);
      await openPage("https://example.com/a", phone);
      expect(phone.calls).toEqual([["sheet", "https://example.com/a"]]);
    }
  });

  test("goes to the person's browser through the desktop app's command, never to a tab", async () => {
    const desktop = ports("web", true);
    expect(await openPage("https://example.com/a", desktop)).toBe(true);
    expect(desktop.calls).toEqual([["desktop", "https://example.com/a"]]);
  });

  test("says whether it opened: yes, no for an address that may not open, no when the browser sheet failed", async () => {
    expect(await openPage("https://example.com/a", ports("web"))).toBe(true);
    expect(await openPage("file:///etc/hosts", ports("web", true))).toBe(false);
    const failing = { ...ports("ios"), browserSheet: async () => Promise.reject(new Error("no sheet")) };
    expect(await openPage("https://example.com/a", failing)).toBe(false);
  });
});

describe("an address for the system", () => {
  test("a web address is a new tab on the web; mailto, tel and sms keep the system's way", async () => {
    const web = ports("web");
    await openSystem("https://example.com/a", web);
    await openSystem("HTTP://example.com/b", web);
    await openSystem("mailto:hello@example.com", web);
    await openSystem("tel:+15555550100", web);
    await openSystem("sms:+15551234567", web);
    expect(web.calls).toEqual([
      ["tab", "https://example.com/a"],
      ["tab", "HTTP://example.com/b"],
      ["system", "mailto:hello@example.com"],
      ["system", "tel:+15555550100"],
      ["system", "sms:+15551234567"],
    ]);
  });

  test("refuses javascript:, data: and any other scheme, on every platform", async () => {
    for (const os of ["web", "ios", "android"]) {
      const p = ports(os);
      for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/hosts", "sylo://x"]) {
        await openSystem(url, p);
        await openPage(url, p);
      }
      expect(p.calls).toEqual([]);
    }
  });

  test("in the desktop app every address, mail, phone numbers and texts too, goes through its command", async () => {
    const desktop = ports("web", true);
    for (const url of ["https://example.com/a", "http://example.com/b", "mailto:hello@example.com", "tel:+15555550100", "sms:+15551234567"]) {
      expect(await openSystem(url, desktop)).toBe(true);
    }
    expect(desktop.calls.map(([kind]) => kind)).toEqual(["desktop", "desktop", "desktop", "desktop", "desktop"]);
    for (const url of ["javascript:alert(1)", "file:///etc/hosts", "smsto://x", "facetime:someone"]) {
      expect(await openSystem(url, desktop)).toBe(false);
    }
    expect(desktop.calls).toHaveLength(5);
  });

  test("never rejects: a system that cannot open the address (no mail app) is a plain false", async () => {
    const failing = { ...ports("ios"), system: async () => Promise.reject(new Error("no mail account")) };
    expect(await openSystem("mailto:hello@example.com", failing)).toBe(false);
  });

  test("a phone hands every address to the system", async () => {
    const phone = ports("android");
    await openSystem("https://example.com/a", phone);
    expect(phone.calls).toEqual([["system", "https://example.com/a"]]);
  });
});

describe("no popup window comes back", () => {
  const src = filePathOf(new URL("../../", import.meta.url));
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));

  test("window.open takes no features but noopener,noreferrer, apart from the sign-in window the provider's consent page needs", () => {
    const bad = files.filter((f) => {
      if (f === "core/connect/consent-web.ts") {
        return false;
      }
      const text = fs.readFileSync(src + f, "utf8");
      // a third argument that is anything else (a size, a place, `popup`), or a link opened with window.open apart from the one helper
      const calls = [...text.matchAll(/\bwindow\.open\(([^)]*)\)/g)].map((m) => m[1] ?? "");
      return calls.some((c) => c.split(",").length > 2 && !/"noopener,noreferrer"\s*$/.test(c));
    });
    expect(bad).toEqual([]);
    expect(fs.readFileSync(`${src}core/links/new-tab.ts`, "utf8")).toContain('open(url, "_blank", "noopener,noreferrer")');
  });

  test("Linking.openURL and window.open are called nowhere but core/links, apart from the consent window the provider's page needs: one opener", () => {
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const bad = files.filter((f) => {
      if (f.startsWith("core/links/") || f === "core/connect/consent-web.ts") {
        return false;
      }
      return /\bLinking\.openURL\b|\bwindow\.open\b/.test(code(fs.readFileSync(src + f, "utf8")));
    });
    expect(bad).toEqual([]);
    // the scan sees what it bans: the one opener holds both
    expect(code(fs.readFileSync(`${src}core/links/open-url.ts`, "utf8"))).toMatch(/\bLinking\.openURL\b/);
    expect(code(fs.readFileSync(`${src}core/connect/consent-web.ts`, "utf8"))).toMatch(/\bwindow\.open\b/);
  });

  test("the in-app browser opens only through openPage, and a page is not opened with Linking on the web", () => {
    const sheet = files.filter((f) => /openBrowserAsync\(/.test(fs.readFileSync(src + f, "utf8")));
    expect(sheet).toEqual(["core/links/open-url.ts"]);
  });
});

describe("an address whose site cannot be read", () => {
  // `hostOf` (./host.ts) is what the chip beside a link says; a link that would open a site the chip cannot name opens nowhere, and is not drawn as a link.
  const unreadable = [
    "https://pay pal.com/",
    "https://pa%zzpal.com/",
    `https://${"a".repeat(64)}.com/`,
    `https://${"\u4f8b".repeat(64)}.com/`,
    "https:///",
    "https://",
  ];

  test("opens nowhere: not a tab, not the sheet, not the desktop command, not the system", async () => {
    for (const url of unreadable) {
      for (const [os, desktop] of [
        ["web", false],
        ["web", true],
        ["ios", false],
        ["android", false],
      ] as const) {
        const p = ports(os, desktop);
        expect(await openPage(url, p)).toBe(false);
        expect(await openSystem(url, p)).toBe(false);
        expect(p.calls).toEqual([]);
      }
      const args: unknown[][] = [];
      expect(await openInNewTab(url, (...a) => void args.push(a), undefined)).toBe(false);
      expect(args).toEqual([]);
      expect(isWebAddress(url)).toBe(false);
    }
  });

  test("is a dead link; an address with a site is not, and neither is a tel: or mailto: one", () => {
    for (const url of unreadable.slice(0, 4)) {
      expect(isDeadWebLink(url)).toBe(true);
    }
    for (const url of ["https://example.com/", "https://localhost:8080/x", "http://[::1]/", "tel:+15551234", "mailto:a@b.com", "sylo://x"]) {
      expect(isDeadWebLink(url)).toBe(false);
    }
  });

  test("an address with a very long userinfo still opens, at the site the chip names", async () => {
    const p = ports("ios");
    const url = `https://${"u".repeat(4100)}@evil.com/login`;
    expect(await openPage(url, p)).toBe(true);
    expect(p.calls).toEqual([["sheet", url]]);
  });
});

describe("a link with no readable site is not drawn as a link", () => {
  test("in a reply's words (renderSpans) and in the actions a screen reader offers for them", () => {
    const read = (f: string) => fs.readFileSync(filePathOf(new URL(`../../${f}`, import.meta.url)), "utf8");
    expect(read("fx/StreamingText.tsx")).toMatch(/deadAppLink\(span\.href\) \|\| isDeadWebLink\(span\.href\)/);
    expect(read("features/chat/Messages.tsx")).toMatch(/!deadAppLink\(l\.href\) && !isDeadWebLink\(l\.href\)/);
  });
});

describe("opening an assistant's app", () => {
  const Web = "https://claude.ai";
  test("a phone with the app opens its address", async () => {
    for (const os of ["ios", "android"]) {
      const p = ports(os, false, ["claude://"]);
      expect(await openApp("claude://", Web, p)).toBe(true);
      expect(p.calls).toEqual([["system", "claude://"]]);
    }
  });
  test("a phone without the app, or one that refuses it, opens the web page", async () => {
    const none = ports("ios");
    expect(await openApp("claude://", Web, none)).toBe(true);
    expect(none.calls).toEqual([["system", Web]]);
    const refused = { ...ports("android", false, ["claude://"]), system: async (url: string) => (url === Web ? undefined : Promise.reject(new Error("no"))) };
    expect(await openApp("claude://", Web, refused)).toBe(true);
  });
  test("an app with no address of its own opens the web page", async () => {
    const p = ports("ios");
    await openApp(undefined, Web, p);
    expect(p.calls).toEqual([["system", Web]]);
  });
  test("the web and the desktop app open the web page, never the app", async () => {
    const web = ports("web", false, ["claude://"]);
    await openApp("claude://", Web, web);
    expect(web.calls).toEqual([["tab", Web]]);
    const desktop = ports("ios", true, ["claude://"]);
    await openApp("claude://", Web, desktop);
    expect(desktop.calls).toEqual([["desktop", Web]]);
  });
  test("an address that is not one of the assistants' own never opens as an app", async () => {
    const p = ports("ios", false, ["evil://x"]);
    await openApp("evil://x", Web, p);
    expect(p.calls).toEqual([["system", Web]]);
  });
});

describe("a link in a coding session's words", () => {
  // the owner's own example, a page on localhost whose query holds another address
  const Kinds = [
    "https://example.com/a?b=c",
    "http://example.com/plain-http",
    "http://localhost:4890/?scene=a&api=http://localhost:5010&dev=0",
    "http://127.0.0.1:3000/",
    "http://192.168.1.20:8080/a/b?x=1#frag",
    "http://[::1]:5173/",
    "https://example.com:8443/?next=https://other.example.com/",
  ];

  test("opens at once, whatever the address: a tab on the web, the person's browser in the desktop app, the system's on a phone", async () => {
    for (const url of Kinds) {
      const web = ports("web");
      expect(await openSystem(url, web), url).toBe(true);
      expect(web.calls, url).toEqual([["tab", url]]);
      const desktop = ports("macos", true);
      expect(await openSystem(url, desktop), url).toBe(true);
      expect(desktop.calls, url).toEqual([["desktop", url]]);
      for (const os of ["ios", "android"]) {
        const phone = ports(os);
        expect(await openSystem(url, phone), url).toBe(true);
        expect(phone.calls, url).toEqual([["system", url]]);
      }
    }
  });

  test("never lets a script run: javascript: and data: open nowhere", async () => {
    for (const url of ["javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd"]) {
      for (const os of ["web", "ios"]) {
        const p = ports(os);
        expect(await openSystem(url, p), url).toBe(false);
        expect(p.calls, url).toEqual([]);
      }
    }
  });

  test("the desktop app is handed the address untouched, nested query and port included, and answers whether the browser took it", async () => {
    const seen: string[] = [];
    const take = async (url: string) => {
      seen.push(url);
      return { ok: true };
    };
    expect(await openViaDesktop(take, Kinds[2] as string)).toBe(true);
    expect(seen).toEqual([Kinds[2]]);
  });

  test("the thread's frame opens through openSystem, with no sheet in between", () => {
    const src = fs.readFileSync(filePathOf(new URL("../../features/chat/ui/AskBeforeOpening.tsx", import.meta.url)), "utf8");
    expect(src).toMatch(/openSystem\(href\)/);
    expect(src).not.toMatch(/ConfirmLink|openConfirmed|uiUrlHost/);
  });
});
