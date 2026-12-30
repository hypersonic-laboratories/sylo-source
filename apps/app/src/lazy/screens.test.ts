// The web build fetches every route's screen from one table (./screens). A route file that asks for a key the table lacks draws nothing, and a screen the table holds
// that no route asks for is code the late chunk carries for nothing: both are caught here.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { isRemoteThread, layoutOpensThread, REMOTE_LAYOUT } from "./remoteThread";

// TypeScript's own reader: the app's tests have no Node types, so no fileURLToPath. On Windows a file URL's path is /B:/..., read without that slash.
function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

/** The tables' keys (the late chunk's and Remote's own), read from their text: loading them would load every screen. */
function tableKeys(): string[] {
  return ["./screens.ts", "./screens-remote.ts"].flatMap((file) => {
    const text = ts.sys.readFile(pathOf(file)) ?? "";
    return [...text.matchAll(/^ {2}"?([^":]+)"?: \(\) => s\d+,$/gm)].map((match) => match[1] ?? "");
  });
}

function routeKeys(): string[] {
  const root = pathOf("../app");
  const keys: string[] = [];
  for (const file of ts.sys.readDirectory(root, [".tsx"])) {
    const text = ts.sys.readFile(file) ?? "";
    for (const match of text.matchAll(/lateScreen\("([^"]+)"\)/g)) {
      // the file's own address must be the key it asks for
      expect(file.endsWith(`${match[1]}.tsx`), `${file} asks for ${match[1]}`).toBe(true);
      keys.push(match[1] ?? "");
    }
  }
  return keys.sort();
}

describe("the late screens", () => {
  const asked = routeKeys();
  const table = tableKeys();

  it("holds a screen for every route file that asks for one", () => {
    expect(asked.length).toBeGreaterThan(50);
    expect(asked.filter((key) => !table.includes(key))).toEqual([]);
  });

  it("imports each screen under a name of its own, in each table", () => {
    // two branches taking the same next name each pass alone and break the merged web build ("already declared")
    for (const file of ["./screens.ts", "./screens-remote.ts"]) {
      const names = [...(ts.sys.readFile(pathOf(file)) ?? "").matchAll(/^import (s\d+) from /gm)].map((match) => match[1] ?? "");
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    }
  });

  it("keeps Remote's routes in Remote's table and no other route there", () => {
    const text = ts.sys.readFile(pathOf("./screens-remote.ts")) ?? "";
    const keys = [...text.matchAll(/^ {2}"?([^":]+)"?: \(\) => s\d+,$/gm)].map((match) => match[1] ?? "");
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => !key.startsWith("(app)/code/"))).toEqual([]);
    const late = ts.sys.readFile(pathOf("./screens.ts")) ?? "";
    expect(late).not.toContain("(app)/code/");
    // the web's lookup sends exactly these to the chunk of their own
    expect(ts.sys.readFile(pathOf("./screen.web.ts")) ?? "").toContain('key.startsWith("(app)/code/")');
  });

  it("keeps the dev lab out of release bundles: the table reaches it only through ./lab-gate's guarded require", () => {
    // a plain import of the lab would put its sections, specimens and glyph sets in the late chunk of every release build, which only ever redirects away from it
    expect(ts.sys.readFile(pathOf("./screens.ts")) ?? "").not.toContain('"@/screens/lab"');
    const gate = ts.sys.readFile(pathOf("./lab-gate.tsx")) ?? "";
    expect(gate).toMatch(/__DEV__\s*\?\s*createElement\(require\("@\/screens\/lab"\)/);
    expect(gate).not.toMatch(/^import [^;]*@\/screens\/lab"/m);
  });

  it("holds no screen that no route asks for", () => {
    expect(table.filter((key) => !asked.includes(key))).toEqual([]);
  });

  it("holds the layouts a route file asks for too", () => {
    expect(asked.filter((key) => key.endsWith("_layout")).length).toBeGreaterThan(5);
  });

  it("is asked for ahead by every address it serves, and by none of Chat's or onboarding's", () => {
    // the first segment of every route a screen is asked for (a tab's folder is "(app)": its address has no segment for it); Chat's own pages past its
    // first (the desktop window's chats with people) by their second, as Chat's address asks for nothing ahead
    const segments = asked.map((key) => key.replace(/^\(app\)\//, "").split("/"));
    const inChat = segments.filter((parts) => parts[0] === "chat").map((parts) => parts[1] ?? "");
    const wanted = new Set(
      segments.map((parts) => parts[0] ?? "").filter((first) => first !== "" && first !== "_layout" && first !== "index" && first !== "chat"),
    );
    const text = ts.sys.readFile(pathOf("./prefetch.web.ts")) ?? "";
    const listOf = (name: string) =>
      new Set([...(text.match(new RegExp(`${name}[^=]*= \\[([^\\]]*)\\]`))?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""));
    const listed = listOf("LATE_FIRST_SEGMENTS");
    expect([...wanted].filter((first) => !listed.has(first))).toEqual([]);
    expect([...listed].filter((first) => !wanted.has(first))).toEqual([]);
    for (const early of ["chat", "arrival", "sign-in", "egg", "name"]) expect(listed.has(early), early).toBe(false);
    expect(inChat.length).toBeGreaterThan(0);
    expect([...listOf("LATE_CHAT_PAGES")].sort()).toEqual([...new Set(inChat)].sort());
  });
});

describe("the first frame of a Remote route (the web fallback)", () => {
  const remote = routeKeys().filter((key) => key.startsWith("(app)/code/"));

  it("is the thread's bones for the routes that draw a thread, never for the layout or the settings page", () => {
    expect(remote).toContain("(app)/code/_layout");
    expect(remote).toContain("(app)/code/settings");
    expect(remote.filter(isRemoteThread).sort()).toEqual(remote.filter((key) => !key.endsWith("/_layout") && !key.endsWith("/settings")).sort());
    expect(isRemoteThread("(app)/code/_layout")).toBe(false);
    expect(isRemoteThread("(app)/code/settings")).toBe(false);
    expect(isRemoteThread("(app)/code/[id]")).toBe(true);
    expect(isRemoteThread("(app)/chat/index")).toBe(false);
  });

  it("is the page being opened for the layout: the thread's bones for every Remote address but the settings page", () => {
    expect(REMOTE_LAYOUT).toBe("(app)/code/_layout");
    for (const path of ["/code", "/code/", "/code/r000000000000000d", "/code/new"]) expect(layoutOpensThread(path), path).toBe(true);
    for (const path of ["/code/settings", "/code/settings/"]) expect(layoutOpensThread(path), path).toBe(false);
  });

  it("is chosen by that rule, nothing else", () => {
    const text = ts.sys.readFile(pathOf("./fallback.tsx")) ?? "";
    expect(text).toMatch(/isRemoteThread\(key\) \? BareCanvas/);
    expect(text).toMatch(/if \(key === REMOTE_LAYOUT\) return createElement\(RemoteLayoutFallback\)/);
    expect(text).toMatch(/layoutOpensThread\(pathname\) \? RemoteWait : SettingsWait/);
    // never a tab's title over a list's bones for the settings page (it drew "Remote" and rows for ~300 ms before the page)
    expect(text).not.toMatch(/layoutOpensThread\(pathname\) \? RemoteWait : TabFallback/);
    expect(text).toMatch(/if \(key === REMOTE_SETTINGS\) return createElement\(SettingsWait\)/);
  });
});
