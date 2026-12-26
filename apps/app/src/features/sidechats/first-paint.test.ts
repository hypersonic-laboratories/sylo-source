// The sidebar's side chats (their names, pins and order) draw from the first frame: the list as it last showed for this account is in the store before any
// sync (`hydrateSideChats`, features/sidechats/store.ts). Guard: it fails if the first paint comes back to defaults (an empty list) while a cached list exists,
// and if another account's list is ever drawn. The pure part is run here; the wiring is read from the source (the store itself needs the whole app).
import { describe, expect, test, vi } from "vitest";

import { showRecord } from "@/apps/places";
import { ShellSnapshot, shellOwnerOf } from "../../core/cache/shell-snapshot";
import { CHROME_CAP_MS, settled } from "../../nav/chrome-ready";
import { isSignedOutLaunch } from "../../session/launch-wipe";

import { firstPaintList, firstPaintMainUnread, forAccount, type Kept, readKept } from "./kept";
import { chatListRows } from "./rows";
import type { SideChat } from "./store";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const read = (relative: string) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

const kept = (id: string, over: Partial<Kept> = {}): Kept => ({
  id,
  title: `Chat ${id}`,
  named: true,
  createdAt: 1,
  updatedAt: 1,
  pinned: false,
  archived: false,
  ...over,
});
// what hydrateSideChats puts in the store: each kept chat, read, with nothing parked
const asThreads = (list: Kept[]): SideChat[] => list.map((k) => ({ ...k, unread: k.unread === true, parked: { items: [], conversationId: null, draft: "" } }));
const rowsOf = (list: Kept[]) => chatListRows({ threads: asThreads(list), current: null, tab: "chat", mainUnread: false, showArchived: false });

describe("the sidebar's first paint", () => {
  test("draws the last list, pins first, before any sync", () => {
    const json = forAccount("user-a", [kept("a", { updatedAt: 5 }), kept("b", { pinned: true, updatedAt: 1 }), kept("c", { updatedAt: 9 })]);
    // the main chat leads; the pinned chat is first of the side chats; then the newest
    expect(rowsOf(firstPaintList(json, "user-a")).map((r) => r.id)).toEqual([null, "b", "c", "a"]);
  });

  test("keeps names, and an archived chat is not in the list", () => {
    const list = firstPaintList(forAccount("user-a", [kept("a", { title: "Lisbon trip" }), kept("z", { archived: true })]), "user-a");
    expect(rowsOf(list).map((r) => r.id)).toEqual([null, "a"]);
    expect(list.find((t) => t.id === "a")?.title).toBe("Lisbon trip");
  });

  test("another account's list, no account, nothing kept and a damaged list draw nothing", () => {
    const json = forAccount("user-a", [kept("a")]);
    expect(firstPaintList(json, "user-b")).toEqual([]);
    expect(firstPaintList(json, "")).toEqual([]);
    expect(firstPaintList(undefined, "user-a")).toEqual([]);
    expect(firstPaintList("{not json", "user-a")).toEqual([]);
    expect(firstPaintList(forAccount("user-a", "nope"), "user-a")).toEqual([]);
  });
});

describe("the sidebar's first paint: the dots", () => {
  test("a row's dot is in the first frame: the kept list holds which rows had a reply not opened, for this account only", () => {
    const json = forAccount("user-a", [kept("a", { unread: true }), kept("b")]);
    const list = firstPaintList(json, "user-a");
    expect(list.map((t) => t.unread === true)).toEqual([true, false]);
    expect(rowsOf(list).flatMap((r) => (r.kind === "side" ? [[r.id, r.thread.unread]] : []))).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(firstPaintList(json, "user-b")).toEqual([]);
    // an entry that says nothing of it is read
    expect(readKept([{ id: "x", title: "t" }])[0]?.unread).toBeUndefined();
  });

  test("the main chat's dot is the account's own, and nothing else is a yes", () => {
    expect(firstPaintMainUnread(forAccount("user-a", true), "user-a")).toBe(true);
    expect(firstPaintMainUnread(forAccount("user-a", true), "user-b")).toBe(false);
    expect(firstPaintMainUnread(forAccount("user-a", "yes"), "user-a")).toBe(false);
    expect(firstPaintMainUnread(undefined, "user-a")).toBe(false);
    expect(firstPaintMainUnread(forAccount("", true), "")).toBe(false);
  });

  test("the store hydrates the rows' dots and the main chat's, and writes both with the list it keeps", () => {
    const store = read("./store.ts");
    const at = store.indexOf("export function hydrateSideChats");
    const body = store.slice(at, store.indexOf("\n}\n", at));
    expect(body).toContain("unread: k.unread === true");
    expect(body).toContain("firstPaintMainUnread(kv.getString(MAIN_UNREAD_KEY), account)");
    expect(store).toContain("...(unread ? { unread: true } : null)");
    expect(store).toContain("kv.set(MAIN_UNREAD_KEY, forAccount(whose(), true))");
  });

  test("a mirror before the sync seeds nothing: the sync is told to the store, and the link passes it", () => {
    expect(read("./store.ts")).toContain("replies.settle(sync.hasSynced, summaries, mainReply, sync.newest);");
    expect(read("../chat/link.ts")).toContain("{ hasSynced: snapshot.hasSynced, newest: newestSeq(snapshot) }");
  });

  test("the sidebar's button keeps its dot for the next launch, for an unopened reply as for a waiting card", () => {
    expect(read("../../nav/sylonav/useBar.ts")).toContain("dot: asks || unread }");
  });
});

describe("the sidebar's first paint: where it is wired", () => {
  test("the session hydrates it after it settles whose launch it is and before it publishes the kept sign-in", () => {
    const bridge = read("../../session/owner.ts");
    const start = bridge.indexOf("readKept(store, { isCompanion })");
    const adopt = bridge.indexOf("shell.adopt(shellOwnerOf(kept.credential))", start);
    const hydrate = bridge.indexOf("hydrateSideChats(chatAccountOf(kept.credential)", start);
    const publish = bridge.indexOf("o.loadKept(kept)", start);
    expect(adopt).toBeGreaterThan(start);
    expect(hydrate).toBeGreaterThan(adopt);
    expect(publish).toBeGreaterThan(hydrate);
  });

  test("the store hydrates from the account's kept list, only over an empty list, and writes nothing", () => {
    const store = read("./store.ts");
    const at = store.indexOf("export function hydrateSideChats");
    const body = store.slice(at, store.indexOf("\n}\n", at));
    expect(body).toContain("firstPaintList(kv.getString(LIVE_KEY), account)");
    expect(body).toContain("useSideChats.getState().threads.length > 0");
    expect(body).not.toContain("kv.set");
    // the first sync adds only what the store lacks, so a hydrated list is not doubled
    expect(store).toContain("kept.filter((k) => !threads.some((t) => t.id === k.id))");
  });

  test("a chat linked later (a browser under the switch) hydrates too, before its first sync", () => {
    expect(read("../chat/link.ts")).toContain("hydrateSideChats(account)");
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The rest of the shell's chrome: the apps' order and places, and the avatar and icons. Staging web drew the build's default order for a frame and then
// jumped: a browser under the switch has no credential for the launch to read, so the launch settled "whose it is" as nobody and deleted the snapshot.

const SHIPPED = new Set(["chat", "tasks", "feed", "ideas", "mepedia", "library"]);
const CUSTOM = [
  { app: "chat", place: "tab" },
  { app: "tasks", place: "tab" },
  { app: "ideas", place: "tab" },
  { app: "mepedia", place: "tab" },
  { app: "library", place: "tab" },
  { app: "feed", place: "sidebar" },
] as const;

/** A device's storage, and a launch over it. */
function device() {
  let text: string | undefined;
  const store = { get: () => text, set: (next: string) => void (text = next), remove: () => void (text = undefined) };
  return { launch: () => new ShellSnapshot({ store, isApp: (id) => SHIPPED.has(id) }) };
}

describe("the apps' order on the first frame", () => {
  const companion = shellOwnerOf({ kind: "session", user: "person-1" });
  const phone = shellOwnerOf({ kind: "session", user: "person-1" });

  test("a browser under the switch names its account as a phone does, so the same snapshot is theirs", () => {
    expect(companion).toBeDefined();
    expect(companion).toBe(phone);
  });

  test("a run keeps the order, and the next launch draws it, not the build's default, as soon as the account is known", () => {
    const disk = device();
    const first = disk.launch();
    first.adopt(companion);
    first.keepApps([...CUSTOM]);
    first.flush();
    const next = disk.launch();
    // before the account is known nothing is drawn from it; after, the person's order, and the record shows it over the default
    expect(next.entries()).toBeUndefined();
    next.adopt(companion);
    const kept = next.entries();
    expect(kept?.map((e) => e.app)).toEqual(["chat", "tasks", "ideas", "mepedia", "library", "feed"]);
    const frame = showRecord(true, false, undefined, undefined, kept);
    expect(frame.entries.map((e) => e.app).slice(0, 6)).toEqual(["chat", "tasks", "ideas", "mepedia", "library", "feed"]);
    expect(frame.send).toBeUndefined();
  });

  test("settling a launch as nobody's (what a browser without a credential did at every load) deletes it: the load must not do that for a browser", () => {
    const disk = device();
    const first = disk.launch();
    first.adopt(companion);
    first.keepApps([...CUSTOM]);
    first.flush();
    disk.launch().adopt(undefined);
    expect(disk.launch().entries()).toBeUndefined();
  });

  test("the session settles a browser's account from its kept login, in an effect that runs before the first frame, and not as nobody's at load", () => {
    const bridge = read("../../session/owner.ts");
    const load = bridge.indexOf("readKept(store, { isCompanion })");
    const adopt = bridge.indexOf("shell.adopt(shellOwnerOf(kept.credential))", load);
    expect(bridge.slice(bridge.lastIndexOf("\n", adopt - 60), adopt)).toContain("if (!isCompanion) {");
    expect(bridge).toContain("if (!isCompanion) shell.adopt(undefined)");
    const effect = bridge.indexOf('useEffect(() => {\n    if (!isCompanion || companionLogin.state === "loading") return;');
    expect(effect).toBeGreaterThan(0);
    const body = bridge.slice(effect, bridge.indexOf("}, [isCompanion, companionLogin.state, companionOwner]);", effect));
    expect(body).toContain('shell.adopt(shellOwnerOf(companionOwner === undefined ? undefined : { kind: "session", user: companionOwner }))');
    expect(body).toContain("hydrateSideChats(companionOwner)");
  });
});

describe("a browser's launch is not a launch with nobody signed in", () => {
  // The root cause of staging web's default order (and, with it, the empty side chats list on a reload): SessionBridge wiped the cache and the shell's snapshot
  // whenever the device held no credential, and a browser under the switch never holds one; its login is the companion core's.
  const loaded = { credential: undefined };
  test("a browser whose login is being read or kept is not signed out", () => {
    expect(isSignedOutLaunch({ loaded, isCompanion: true, companion: "loading" })).toBe(false);
    expect(isSignedOutLaunch({ loaded, isCompanion: true, companion: "kept" })).toBe(false);
  });
  test("a browser with no login is signed out, and so is a phone or a device with no credential", () => {
    expect(isSignedOutLaunch({ loaded, isCompanion: true, companion: "none" })).toBe(true);
    expect(isSignedOutLaunch({ loaded, isCompanion: false, companion: "none" })).toBe(true);
    expect(isSignedOutLaunch({ loaded: { credential: {} }, isCompanion: false, companion: "none" })).toBe(false);
  });
  test("nothing is wiped before the device's read has ended", () => {
    expect(isSignedOutLaunch({ loaded: undefined, isCompanion: false, companion: "none" })).toBe(false);
    expect(isSignedOutLaunch({ loaded: undefined, isCompanion: true, companion: "none" })).toBe(false);
  });
  test("the session wipes only through it", () => {
    const bridge = read("../../session/owner.ts");
    expect(bridge).toContain("const signedOut = isSignedOutLaunch({ loaded, isCompanion, companion: companionLogin.state });");
    expect(bridge).toContain("if (signedOut) wipes.signedOut(isUnsure);");
    expect(bridge).not.toContain("!hasCredential");
  });
});

describe("the avatar and the icons on the first frame", () => {
  test("the app's first screen waits for the chrome, for no longer than the cap, and never for a file that fails", async () => {
    const never = new Promise<void>(() => undefined);
    const waits: number[] = [];
    const wait = vi.fn((ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    });
    await settled([never], CHROME_CAP_MS, wait);
    expect(waits).toEqual([CHROME_CAP_MS]);
    // a task that fails is not a wait; all done before the cap resolves
    let done = false;
    await settled([Promise.reject(new Error("no file")), Promise.resolve()], CHROME_CAP_MS, () => new Promise<void>(() => undefined)).then(() => {
      done = true;
    });
    expect(done).toBe(true);
  });

  test("the root layout holds its routes until the chrome is in", () => {
    const layout = read("../../app/_layout.tsx");
    expect(layout).toContain("const chrome = useChromeReady();");
    expect(layout).toContain("const loading = settling || !chrome;");
  });

  test("the web loads the icon font and decodes the idle still from the bundle's start, and the phones wait for nothing", () => {
    const web = read("../../nav/chrome-ready.web.ts");
    expect(web).toContain("loadSymbolFont()");
    expect(web).toContain("clipAssets.idle.still");
    expect(web).toContain(".decode()");
    expect(read("../../nav/chrome-ready.ts")).toMatch(/useChromeReady\(\): boolean \{\n {2}return true;/);
  });

  test('the web\'s file takes the cap and the wait from a file of their own: on the web "./chrome-ready" is that file, and importing it recursed forever', () => {
    const web = read("../../nav/chrome-ready.web.ts");
    expect(web).toContain('from "./chrome-cap"');
    expect(web).not.toMatch(/from "\.\/chrome-ready(\.ts)?"/);
  });

  test("the web decodes the person's own creature's still too, not only the site's hedgehog", () => {
    const web = read("../../nav/chrome-ready.web.ts");
    expect(web).toContain("useOnboarding.getState()");
    expect(web).toContain('stillOf(species, "idle", look)');
    expect(web).toContain("...avatarStills().map(");
  });

  test("the focused tab is in the store before the first paint, so the Main chat row and the Chat glyph are lit in the first frame", () => {
    const layout = read("../../app/(app)/_layout.tsx");
    expect(layout).toMatch(/useLayoutEffect\(\(\) => \{\n\s+useShell\.getState\(\)\.setTab\(lit\);/);
  });

  test("the sidebar reads the URL's tab when the shell has not set one yet, so its Main chat row mounts lit instead of fading in", () => {
    // the hook is ./follow-tab.ts's (the body takes the tab from it)
    expect(read("./SidebarBody.tsx")).toContain("useTabWhileShown(");
    const hook = read("./follow-tab.ts");
    expect(hook).toContain("const focusedTab = (): AppId | null => useShell.getState().tab ?? currentUrlTab();");
    expect(hook).toContain("useState(focusedTab)");
    expect(hook).toContain("useShell.subscribe((s) => setTab((was) => followedTab(was, s.tab ?? currentUrlTab(), liveNow.current)))");
    expect(read("../../nav/url-tab.ts")).toContain("export function currentUrlTab()");
  });

  test("a symbol on the web draws its glyph in the frame it mounts when the font is in, and the web build takes this view in place of the package's", () => {
    const view = read("../../stubs/expo-symbols-web.tsx");
    expect(view).toContain("useState(() => isLoaded(SYMBOL_FONT))");
    expect(read("../../../metro.config.js")).toContain('"expo-symbols": path.join(__dirname, "src/stubs/expo-symbols-web.tsx")');
  });
});
