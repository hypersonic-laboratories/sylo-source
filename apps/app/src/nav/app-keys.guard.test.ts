/**
 * ⌘K is the search of the app on show: Remote (Sylo Code) opens its own, Chat opens the app's one over every chat, and any other page does nothing.
 * The shell owns no jump to Chat for it (⌘K from any page once landed on the main chat tab). Read from the sources, as the nav's other guards are.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { provideAppKey, runAppKey } from "./app-keys";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("the app keys", () => {
  const off: (() => void)[] = [];
  afterEach(() => off.splice(0).forEach((f) => f()));

  it("hands ⌘K to the app on show's handler alone", () => {
    const chat = vi.fn();
    const code = vi.fn();
    off.push(provideAppKey("chat", "search", chat), provideAppKey("remote", "search", code));
    expect(runAppKey("remote", "search")).toBe(true);
    expect(code).toHaveBeenCalledTimes(1);
    expect(chat).not.toHaveBeenCalled();
    expect(runAppKey("chat", "search")).toBe(true);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a page that registered none", () => {
    const chat = vi.fn();
    off.push(provideAppKey("chat", "search", chat));
    expect(runAppKey("settings" as never, "search")).toBe(false);
    expect(runAppKey(null, "search")).toBe(false);
    expect(chat).not.toHaveBeenCalled();
  });

  it("takes a handler away when its screen goes", () => {
    const run = vi.fn();
    provideAppKey("chat", "search", run)();
    expect(runAppKey("chat", "search")).toBe(false);
  });
});

describe("the shell's ⌘K", () => {
  const nav = read("./sylonav/SyloNav.web.tsx");
  const at = nav.indexOf("SHORTCUTS.search.key");
  const branch = nav.slice(at, nav.indexOf("const to = isChord", at));

  it("asks the app on show and never goes to Chat", () => {
    expect(branch).toContain('runAppKey(tab, "search")');
    expect(branch).not.toMatch(/go\(|composerFocus|router/);
    expect(nav).not.toContain("SHORTCUTS.ask");
  });

  it("is registered by Sylo Code (its own search) and by Chat (the app's one)", () => {
    expect(read("../apps/code/CodeApp.tsx")).toMatch(/useAppKey\("remote", "search", \(\) => useSearchOpen\.getState\(\)\.show\("", "remote"\)\)/);
    expect(read("../app/(app)/chat/index.tsx")).toMatch(/useAppKey\("chat", "search", \(\) => useSearchOpen\.getState\(\)\.show\(\)\)/);
  });

  it("is listed in the shortcuts dialog as a search, not as Ask", () => {
    const dialog = read("./sylonav/ShortcutsDialog.web.tsx");
    expect(dialog).toContain("SHORTCUTS.search.key");
    expect(dialog).not.toContain("SHORTCUTS.ask");
  });
});
