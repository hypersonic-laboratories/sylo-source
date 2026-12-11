// The web fetches the sign-in walk's screens from one table (./walk), a chunk of its own. A walk route file that asks for a key the table lacks draws nothing, a
// screen no route asks for is carried for nothing, and an address of the walk missing from ./walk-addresses is not fetched ahead: each is caught here.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { isWalkAddress, WALK_FIRST_SEGMENTS } from "./walk-addresses";

function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

const text = (relative: string): string => ts.sys.readFile(pathOf(relative)) ?? "";

/** The table's keys, read from its text: loading it would load every screen of the walk. */
function tableKeys(): string[] {
  return [...text("./walk.ts").matchAll(/^ {2}"([^"]+)": \(\) => w\d+,$/gm)].map((match) => match[1] ?? "").sort();
}

/** What each route file of the walk's group asks for, checked to be its own address. */
function routeKeys(): string[] {
  const root = pathOf("../app/(onboarding)");
  return ts.sys
    .readDirectory(root, [".tsx"])
    .map((file) => {
      const asked = /^export default walkScreen\("([^"]+)"\);$/m.exec(ts.sys.readFile(file) ?? "")?.[1];
      expect(asked, `${file} asks the walk's table for its screen`).toBeDefined();
      expect(file.endsWith(`/app/${asked}.tsx`), `${file} asks for ${asked}`).toBe(true);
      return asked ?? "";
    })
    .sort();
}

describe("the walk's screens", () => {
  it("are in the table for every route of the walk, and no other", () => {
    const asked = routeKeys();
    expect(asked.length).toBeGreaterThan(25);
    expect(asked).toContain("(onboarding)/_layout");
    expect(tableKeys()).toEqual(asked);
  });

  it("are each imported under a name of their own", () => {
    const names = [...text("./walk.ts").matchAll(/^import (w\d+) from /gm)].map((match) => match[1] ?? "");
    expect(names.length).toBeGreaterThan(25);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  // breaks when the web's loader imports the table statically: the walk is back in the chunk every page loads
  it("come to the web by import() alone", () => {
    const web = text("./walk-screen.web.ts");
    expect(web).toContain('import("./walk")');
    expect(web).not.toMatch(/^import (?!type )[^;]*from "\.\/walk";/m);
  });

  // breaks when the React compiler is left to memoize what the walk reads outside React (the download, the clock): the built app kept useWalkReady's first
  // answer, so a walk chunk that failed to load, or never answered, held a signed-out visitor on a blank page (seen in a release build; tests run uncompiled)
  it("keep the compiler out of the hook and the screen that read the download", () => {
    const web = text("./walk-screen.web.ts");
    expect(web).toMatch(/export function useWalkReady\(needed: boolean\): boolean \{\n(?: *\/\/[^\n]*\n)* *"use no memo";/);
    expect(web).toMatch(/return function WalkScreen\(props: object\) \{\n(?: *\/\/[^\n]*\n)* *"use no memo";/);
  });

  it("are fetched ahead for every address of the walk, and for no address of the app", () => {
    const wanted = new Set(routeKeys().map((key) => key.replace(/^\(onboarding\)\//, "").split("/")[0] ?? ""));
    wanted.delete("_layout");
    expect([...WALK_FIRST_SEGMENTS].sort()).toEqual([...wanted].sort());
    for (const path of ["/sign-in", "/phone-code?state=wrong", "/join", "/where/waiting", "/egg"]) expect(isWalkAddress(path), path).toBe(true);
    for (const path of ["/", "/chat", "/code", "/settings/connectors", "/web-login", "/pairing/here"]) expect(isWalkAddress(path), path).toBe(false);
  });
});

describe("the walk's chunk on the web", () => {
  afterEach(() => {
    vi.doUnmock("./walk");
    vi.doUnmock("./walk-screen");
    vi.doUnmock("./index");
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** The addresses whose first load asks for the walk's chunk ahead, in a browser keeping `kept` (local storage's keys). */
  async function askedAhead(paths: string[], kept: string[] | "unreadable"): Promise<string[]> {
    const asked: string[] = [];
    let path = "";
    vi.doMock("./walk-screen", () => ({ preloadWalk: () => asked.push(path) }));
    vi.doMock("./index", () => ({ loadLate: () => Promise.resolve(), loadRemote: () => Promise.resolve() }));
    const storage = {
      getItem: (key: string) => {
        if (kept === "unreadable") throw new Error("site data blocked");
        return kept.includes(key) ? "{}" : null;
      },
    };
    vi.stubGlobal("localStorage", storage);
    const { prefetchLate } = await import("./prefetch.web");
    for (path of paths) prefetchLate(path);
    return asked;
  }

  const ADDRESSES = ["/", "/chat", "/settings/connectors", "/code", "/sign-in", "/phone-code", "/join", "/where/waiting"];

  it("is asked for ahead on an address of the walk, and on any address in a browser that keeps no sign-in", async () => {
    expect(await askedAhead(ADDRESSES, ["sylo.credential"])).toEqual(["/sign-in", "/phone-code", "/join", "/where/waiting"]);
    vi.resetModules();
    expect(await askedAhead(ADDRESSES, ["sylo.companion"])).toEqual(["/sign-in", "/phone-code", "/join", "/where/waiting"]);
    vi.resetModules();
    expect(await askedAhead(ADDRESSES, [])).toEqual(ADDRESSES);
    vi.resetModules();
    expect(await askedAhead(ADDRESSES, "unreadable")).toEqual(ADDRESSES);
  });

  it("is asked for once, and again after a failed request", async () => {
    let asks = 0;
    let fail = true;
    vi.doMock("./walk", () => {
      asks += 1;
      if (fail) throw new Error("chunk failed");
      return { WALK_SCREENS: { "(onboarding)/egg": () => () => null } };
    });
    const { loadWalk } = await import("./walk-screen.web");
    await expect(loadWalk()).rejects.toBeInstanceOf(Error);
    fail = false;
    vi.resetModules();
    const again = loadWalk();
    expect(loadWalk()).toBe(again);
    await expect(again).resolves.toHaveProperty(["(onboarding)/egg"]);
    expect(asks).toBe(2);
  });
});
