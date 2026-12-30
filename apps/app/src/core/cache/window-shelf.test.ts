// The desktop window's private shelf: the app's own store of the chats with people, reached through its scheme's `shelf/` routes
// (apps/desktop/src-tauri/src/native.rs, chats/shelf.rs), here against a stand-in that answers as those routes do. A browser gets none, a desktop build
// from before the store gets none, and what the chats keep there is sealed by the device under the chats scope before it is sent.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Door } from "../desktop/native-door.ts";
import { noPhoneCore } from "../device/test-core.ts";
import { windowShelf } from "./window-shelf.ts";

/** The app's names (chats/shelf.rs `SHELVES`, `is_key`). */
const SHELVES = ["sylo-chats"];
const KEY = /^[a-z0-9-]{1,64}(?::[a-z0-9-]{1,64})?$/;

/** What the app's store answers `act` on `values`, as its routes do. */
function answered(values: Map<string, Uint8Array>, act: string, key: string | undefined, body: Uint8Array | string): { status: number; text: string } {
  const value = key === undefined ? undefined : values.get(key);
  switch (act) {
    case "open":
      return { status: key === undefined ? 200 : 404, text: "1" };
    case "clear":
      values.clear();
      return { status: 200, text: "1" };
    case "get":
      return { status: 200, text: value === undefined ? "0" : `1${encodeBase64url(value)}` };
    case "set":
      values.set(key ?? "", typeof body === "string" ? new TextEncoder().encode(body) : body.slice());
      return { status: 200, text: "1" };
    case "remove":
      values.delete(key ?? "");
      return { status: 200, text: "1" };
    default:
      return { status: 404, text: "" };
  }
}

/** The app's store as its routes answer: each shelf's values by key, and every request made. */
function standIn(options: { readonly routes?: boolean; readonly refuses?: string } = {}) {
  const shelves = new Map<string, Map<string, Uint8Array>>();
  const asked: string[] = [];
  const door: Door = (path, body) => {
    asked.push(path);
    const [scope, act = "", shelf = "", key, more] = path.split("/");
    const named = scope === "shelf" && SHELVES.includes(shelf) && more === undefined && (key === undefined || KEY.test(key));
    if (options.routes === false || !named) {
      return { status: 404, text: "" };
    }
    if (options.refuses === act) {
      return { status: 503, text: "" };
    }
    const values = shelves.get(shelf) ?? new Map<string, Uint8Array>();
    shelves.set(shelf, values);
    return answered(values, act, key, body);
  };
  /** Everything kept, as whoever has the app's data folder would read it. */
  const seen = (): string =>
    [...(shelves.get("sylo-chats") ?? new Map<string, Uint8Array>()).entries()]
      .map(([key, value]) => `${key}=${new TextDecoder("latin1").decode(value)}`)
      .join("\n");
  return { door, asked, shelves, seen };
}

describe("the window's private shelf", () => {
  it("keeps, reads, replaces, removes and wipes values through the app's routes", () => {
    const app = standIn();
    const shelf = windowShelf(app.door, "sylo-chats");
    expect(shelf).toBeDefined();
    expect(shelf?.getText("owner")).toBeUndefined();
    shelf?.setText("owner", "QUJD.ZGV2");
    shelf?.setBytes("s:1", Uint8Array.of(0, 1, 254, 255));
    shelf?.setBytes("s:2", new Uint8Array());
    expect(shelf?.getText("owner")).toBe("QUJD.ZGV2");
    expect(shelf?.getBytes("s:1")).toEqual(Uint8Array.of(0, 1, 254, 255));
    expect(shelf?.getBytes("s:2")).toEqual(new Uint8Array());
    shelf?.remove("s:2");
    expect(shelf?.getBytes("s:2")).toBeUndefined();
    shelf?.clear();
    expect(shelf?.getText("owner")).toBeUndefined();
    expect(app.asked[0]).toBe("shelf/open/sylo-chats");
    expect(app.asked).toContain("shelf/set/sylo-chats/s:1");
    expect(app.asked).toContain("shelf/clear/sylo-chats");
  });

  it("is none for a shelf the app doesn't keep, a build from before the store, or a door that fails", () => {
    const app = standIn();
    expect(windowShelf(app.door, "sylo-cache")).toBeUndefined();
    expect(windowShelf(app.door, "../sylo-chats")).toBeUndefined();
    expect(app.asked).toEqual([]);
    expect(windowShelf(standIn({ routes: false }).door, "sylo-chats")).toBeUndefined();
    expect(windowShelf(standIn({ refuses: "open" }).door, "sylo-chats")).toBeUndefined();
    expect(
      windowShelf(() => {
        throw new Error("the web view refused the request");
      }, "sylo-chats"),
    ).toBeUndefined();
  });

  it("names no value outside the app's safe set, and throws where the app refuses, so nothing is taken for kept", () => {
    const app = standIn();
    const shelf = windowShelf(app.door, "sylo-chats");
    const before = app.asked.length;
    for (const key of ["../keys/x", "Owner", ".index", "s:1:2", "a/b", ""]) {
      expect(() => shelf?.getBytes(key)).toThrow();
      expect(() => shelf?.setBytes(key, Uint8Array.of(1))).toThrow();
    }
    expect(app.asked).toHaveLength(before);
    const refusing = windowShelf(standIn({ refuses: "set" }).door, "sylo-chats");
    expect(() => refusing?.setBytes("s:1", Uint8Array.of(1))).toThrow();
    const broken = windowShelf((path) => (path.startsWith("shelf/get/") ? { status: 200, text: "1!!" } : { status: 200, text: "1" }), "sylo-chats");
    expect(() => broken?.getBytes("owner")).toThrow();
  });
});

describe("the private shelf the chats lie on", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The page as the desktop window has it: Tauri's internals, synchronous requests to the scheme, answered by `app`. */
  function inTheWindow(app: ReturnType<typeof standIn>): void {
    class SchemeRequest {
      #path = "";
      status = 0;
      responseText = "";
      open(_method: "POST", url: string): void {
        this.#path = url.replace("sylo://localhost/", "");
      }
      send(body: Uint8Array | string): void {
        const answer = app.door(this.#path, body);
        this.status = answer.status;
        this.responseText = answer.text;
      }
    }
    vi.stubGlobal("document", {});
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => Promise.resolve(undefined) });
    vi.stubGlobal("XMLHttpRequest", SchemeRequest);
    vi.stubGlobal("location", { protocol: "tauri:" });
  }

  it("is the app's own store in the desktop window, and none in a browser or a build from before it", async () => {
    vi.stubGlobal("document", {});
    expect((await import("./shelf.ts")).privateShelfNamed("sylo-chats")).toBeUndefined();
    vi.resetModules();
    inTheWindow(standIn({ routes: false }));
    expect((await import("./shelf.ts")).privateShelfNamed("sylo-chats")).toBeUndefined();
    vi.resetModules();
    const app = standIn();
    inTheWindow(app);
    const { privateShelfNamed } = await import("./shelf.ts");
    privateShelfNamed("sylo-chats")?.setText("owner", "an account.a device");
    expect(app.seen()).toBe("owner=an account.a device");
  });

  it("owes a wipe the app refused over a restart, in its own store, and makes it before that store opens again", async () => {
    const app = standIn();
    // what the app refuses now, by act
    const refused = new Set<string>();
    const door: Door = (path, body) => (refused.has(path.split("/")[1] ?? "") ? { status: 503, text: "" } : app.door(path, body));
    inTheWindow({ ...app, door });
    const { plainDevice } = await import("../chats/test-store.ts");
    const { made } = await import("../chats/test-world.ts");
    const chat = "d.8Tvc0rD2Hl3hWjyaprAw5-GgTY1Tk5-h1lP0Bd-bRn8";
    const waiting = [{ id: made("One", 16), words: "Are you coming on Friday?", at: 5, with: "QmVu" }];
    const [ann, device] = [made("Ann's account", 32), made("a device", 16)];
    const run = async () => {
      vi.resetModules();
      return { ...(await import("../chats/chat-shelf.ts")), ...(await import("./cache.ts")) };
    };
    const first = await run();
    await (await first.openKeptChats(plainDevice(ann, device)))?.keepWaiting(chat, waiting);
    refused.add("clear");
    // signed out: the app refuses the wipe, and the word that it is owed lies in its store, beside what it didn't wipe
    first.closeCache({ wipe: true });
    expect(app.seen()).toContain("Friday");
    expect(app.seen()).toContain("wipe=1");
    // the same person signs in again after a restart: nothing is had before the wipe is made
    const second = await run();
    await expect(second.openKeptChats(plainDevice(ann, device))).rejects.toThrow(second.ChatsShut);
    refused.clear();
    const third = await run();
    expect((await third.openKeptChats(plainDevice(ann, device)))?.waiting(chat)).toEqual([]);
    expect(app.seen()).not.toContain("wipe=");
    // owed once: what is kept from now on stays over a restart
    await (await third.openKeptChats(plainDevice(ann, device)))?.keepWaiting(chat, waiting);
    expect((await (await run()).openKeptChats(plainDevice(ann, device)))?.waiting(chat)).toEqual(waiting);
  });

  it.skipIf(noPhoneCore)("holds the chats sealed by the device under the chats scope, which open for this device alone, and is wiped at sign-out", async () => {
    const app = standIn();
    inTheWindow(app);
    const { newPhone, start } = await import("../people/test-talk.ts");
    const { openKeptChats } = await import("../chats/chat-shelf.ts");
    const { chatsOf } = await import("../chats/test-store.ts");
    const { closeCache } = await import("./cache.ts");
    const { made } = await import("../chats/test-world.ts");
    const chat = "d.8Tvc0rD2Hl3hWjyaprAw5-GgTY1Tk5-h1lP0Bd-bRn8";
    const waiting = [{ id: made("One", 16), words: "Are you coming on Friday?", at: 5, with: "QmVu" }];
    const mine = await newPhone();
    expect(await (await openKeptChats(chatsOf(mine.device)))?.keepWaiting(chat, waiting)).toBe(true);
    expect(app.shelves.get("sylo-chats")?.size).toBeGreaterThan(2);
    for (const hidden of ["Friday", chat]) {
      expect(app.seen()).not.toContain(hidden);
    }
    expect((await openKeptChats(chatsOf((await start(mine)).device)))?.waiting(chat)).toEqual(waiting);
    // another device of another account opens none of it: the store is wiped for it
    expect((await openKeptChats(chatsOf((await newPhone()).device)))?.waiting(chat)).toEqual([]);
    await (await openKeptChats(chatsOf(mine.device)))?.keepWaiting(chat, waiting);
    closeCache({ wipe: true });
    expect(app.shelves.get("sylo-chats")?.size).toBe(0);
  });
});
