// The desktop window's right-click: the page menu a browser would show (Back, Reload, Print) never opens in the app's window, while
// fields, links and a selection keep their own menu, and a browser tab keeps its menu everywhere.
import { afterEach, describe, expect, it, vi } from "vitest";

type Listener = (e: MenuEvent) => void;
type MenuEvent = { target: { closest: (selector: string) => object | null } | null; defaultPrevented: boolean; preventDefault: () => void };

/** The module as a page at this address loads it, with the listeners it adds to the document. */
async function load(href: string, selection = "") {
  const url = new URL(href);
  const listeners: Listener[] = [];
  vi.stubGlobal("location", { protocol: url.protocol, hostname: url.hostname });
  vi.stubGlobal("document", { addEventListener: (type: string, fn: Listener) => type === "contextmenu" && listeners.push(fn) });
  vi.stubGlobal("window", { getSelection: () => ({ isCollapsed: selection === "" }) });
  vi.resetModules();
  const mod = await import("./desktop.web.ts");
  mod.installDesktopWindow();
  /** A right-click on an element matching `on` (a tag or attribute the selector names), or on a plain one. */
  const rightClick = (on?: "input" | "a[href]") => {
    const e: MenuEvent = {
      target: { closest: (selector: string) => (on && selector.includes(on) ? {} : null) },
      defaultPrevented: false,
      preventDefault: () => {
        e.defaultPrevented = true;
      },
    };
    for (const fn of listeners) fn(e);
    return { menu: !e.defaultPrevented };
  };
  return { desktop: mod.DESKTOP, rightClick };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the desktop window's right-click", () => {
  it("shows no page menu in the macOS and Linux window", async () => {
    const page = await load("tauri://localhost/chat");
    expect(page.desktop).toBe(true);
    expect(page.rightClick().menu).toBe(false);
  });

  it("shows no page menu in the Windows window", async () => {
    const page = await load("https://tauri.localhost/");
    expect(page.desktop).toBe(true);
    expect(page.rightClick().menu).toBe(false);
  });

  it("keeps the menu on a field, a link and selected words", async () => {
    const page = await load("tauri://localhost/");
    expect(page.rightClick("input").menu).toBe(true);
    expect(page.rightClick("a[href]").menu).toBe(true);
    expect((await load("tauri://localhost/", "some words")).rightClick().menu).toBe(true);
  });

  it("leaves a browser tab alone", async () => {
    const page = await load("https://app.example.com/chat");
    expect(page.desktop).toBe(false);
    expect(page.rightClick().menu).toBe(true);
  });
});

describe("a click on one of the app's notifications", () => {
  /** The module as the window at `href` loads it, with a window that dispatches events to what was added. */
  async function loaded(href: string) {
    const url = new URL(href);
    const target = new EventTarget();
    vi.stubGlobal("location", { protocol: url.protocol, hostname: url.hostname });
    vi.stubGlobal("window", target);
    vi.resetModules();
    return { mod: await import("./desktop.web.ts"), target };
  }

  it("opens the place of the kind the app names, and nothing for anything else", async () => {
    const { mod, target } = await loaded("tauri://localhost/chat");
    const opened: string[] = [];
    const stop = mod.onNotificationClick((kind) => opened.push(kind));
    for (const detail of ["message", "card", "task", "devices", "<img src=x>", 7]) target.dispatchEvent(new CustomEvent("sylo:notify", { detail }));
    target.dispatchEvent(new Event("sylo:notify"));
    expect(opened).toEqual(["message", "card", "task"]);
    stop();
    target.dispatchEvent(new CustomEvent("sylo:notify", { detail: "message" }));
    expect(opened).toHaveLength(3);
  });

  it("is never heard in a browser tab", async () => {
    const { mod, target } = await loaded("https://app.example.com/chat");
    const opened: string[] = [];
    mod.onNotificationClick((kind) => opened.push(kind));
    target.dispatchEvent(new CustomEvent("sylo:notify", { detail: "message" }));
    expect(opened).toEqual([]);
  });
});

describe("the chat refused as too old", () => {
  it("has the desktop window tell this Mac's agent, and a browser tab tells nobody", async () => {
    const sent: string[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", {
      invoke: (command: string) => {
        sent.push(command);
        return Promise.resolve({ ok: true });
      },
    });
    await load("tauri://localhost/chat");
    const { tellOutdated } = await import("../core/chat/outdated.ts");
    tellOutdated();
    await Promise.resolve();
    expect(sent).toEqual(["home_update_needed"]);
    sent.length = 0;
    await load("https://app.example.com/chat");
    (await import("../core/chat/outdated.ts")).tellOutdated();
    await Promise.resolve();
    expect(sent).toEqual([]);
  });
});
