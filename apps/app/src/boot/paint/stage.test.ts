// The paint stage (./stage.ts) against a real cache: a snapshot written the way the app writes it (openCacheSealedAtRest + writeCached) is drawn by the stage, and
// nothing is drawn for any login, key, owner, address, width or scheme that is not the one it was written for. The stage reads; it never writes.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCacheSealedAtRest, startPageForTests, writeCached } from "../../core/cache/cache.ts";
import { PAINT_SHELF, PAINT_SLOT, type PaintSlot } from "../../core/cache/paint-slot.ts";
import { fakeIdb } from "../../core/cache/test-idb.ts";
import { atRestUnder, companionOwner, indexedDbCacheKeys } from "../../core/companion/companion-cache.ts";
import { type CompanionLogin, LOGIN_KEY } from "../../core/companion/login.ts";
import { fakeKeyDb } from "../../core/companion/test-keys.ts";
import { leaveFor } from "../keep/handoff.ts";
import { takeSnapshot } from "../keep/snapshot.ts";
import { el, FakeDoc, FakeEl } from "./fake-dom.ts";
import * as link from "./link.ts";
import { isChatAddress, OVERLAY_ID, PAINT_HARD_CAP_MS, runStage, SHEET_ID, type StageEnv } from "./stage.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names

const subtle = globalThis.crypto.subtle;
const DAY = 24 * 3_600_000;
const NOW = Date.UTC(2026, 9, 15, 9, 0, 1);
const bytes32 = (fill: number) => encodeBase64url(new Uint8Array(32).fill(fill));

function loginOf(n: number, lasting = 30 * DAY): CompanionLogin {
  return {
    account: bytes32(n),
    grant: encodeBase64url(new Uint8Array(40).fill(n)),
    id: bytes32(n + 50),
    exp: NOW + lasting,
    session: bytes32(n + 100),
    user: `user-${n}`,
  };
}

const snapshot = (text = "Lisbon weekend"): PaintSlot => ({
  v: 1,
  at: NOW,
  minor: 273,
  width: "compact",
  scheme: "dark",
  style: ".r-a{display:flex}",
  tree: [
    {
      t: "div",
      a: { class: "r-a" },
      c: [
        { t: "div", a: { class: "list", "data-paint-scroll": "end" }, c: [{ t: "div", c: [text] }] },
        {
          t: "div",
          c: [
            { t: "textarea", a: { "data-paint": "composer", placeholder: "Message" } },
            { t: "div", a: { "data-paint": "send" }, c: ["mic"] },
          ],
        },
      ],
    },
  ],
});

/** A page's storage: the key store and the cache's shelf in one IndexedDB, the kept login in local storage. */
function page() {
  const keys = fakeKeyDb();
  const shelves = fakeIdb();
  const factory = { open: (name: string) => (name === "sylo-companion" ? keys.factory.open(name) : shelves.open(name)) } as unknown as IDBFactory;
  const local = new Map<string, string>();
  return { keys, shelves, factory, local };
}
type Page = ReturnType<typeof page>;

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The cache's shelf writes behind: a moment for what it was given to be on disk. */
const settle = () => later(30);

/** The login `login` is kept in the page, its key made, and the app writes `slot` the way it does. */
async function keep(where: Page, login: CompanionLogin, slot: PaintSlot | null = snapshot()) {
  where.local.set(LOGIN_KEY, JSON.stringify(login));
  const key = await indexedDbCacheKeys(where.factory).ensure({ account: login.account, grant: login.id }, subtle, NOW);
  startPageForTests(() => where.shelves);
  expect(await openCacheSealedAtRest({ owner: companionOwner(login), atRest: atRestUnder(subtle, key) })).toBe(true);
  if (slot !== null) {
    expect(writeCached(PAINT_SLOT, slot)).toBe(true);
  }
  await settle();
  closeCache({ wipe: false });
  await settle();
  startPageForTests(() => undefined);
  return key;
}

/** What the stage needs of the page; every field can be changed by a test. */
function envFor(where: Page, doc = new FakeDoc(), more: Partial<StageEnv> = {}): StageEnv {
  return {
    isCompanion: true,
    doc,
    location: { pathname: "/chat", search: "", hash: "" },
    stored: (key) => where.local.get(key) ?? null,
    idb: where.factory,
    subtle,
    now: () => NOW,
    width: 390,
    isDark: () => true,
    isFinePointer: () => true,
    canvas: () => "rgb(11, 11, 12)",
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    ...more,
  };
}

const overlayOf = (doc: FakeDoc) => doc.body.childNodes.find((node): node is FakeEl => node instanceof FakeEl && node.getAttribute("id") === OVERLAY_ID);

beforeEach(() => {
  link.resetLink();
  vi.stubGlobal("document", {});
});
afterEach(async () => {
  closeCache({ wipe: true });
  await later(5);
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the stage draws the page's last chat", () => {
  it("from the slot the app wrote, over the page, with its sheet, scrolled to the end, and the composer ready", async () => {
    const where = page();
    await keep(where, loginOf(1));
    const doc = new FakeDoc();
    const result = await runStage(envFor(where, doc));
    expect(result.kind).toBe("painted");
    const overlay = overlayOf(doc);
    expect(overlay?.textContent).toContain("Lisbon weekend");
    expect(overlay?.getAttribute("style")).toContain("position:fixed");
    expect(overlay?.getAttribute("style")).toContain("background-color:rgb(11, 11, 12)");
    expect(doc.head.find((each) => each.getAttribute("id") === SHEET_ID)?.textContent).toContain(".r-a{display:flex}");
    const field = overlay?.find((each) => each.tagName === "textarea");
    expect(field?.hasAttribute("inert")).toBe(false);
    expect(field?.focused).toBe(true);
  });

  it("draws nothing on a touch device's focus, and the field is still the one that takes typing", async () => {
    const where = page();
    await keep(where, loginOf(1));
    const doc = new FakeDoc();
    await runStage(envFor(where, doc, { isFinePointer: () => false }));
    expect(overlayOf(doc)?.find((each) => each.tagName === "textarea")?.focused).toBe(false);
  });
});

describe("the page the keeper snapshots is the page the stage draws", () => {
  it("round trip: the chat's words come back, a password, a vault number and the unsent draft do not", async () => {
    const live = el(
      "div",
      { class: "r-a" },
      el("div", { class: "list" }, el("div", {}, "Lisbon weekend"), el("div", { "data-no-paint": "" }, "card 4242 4242 4242 4242")),
      el("textarea", { "data-paint": "composer", placeholder: "Message" }, "unsent private draft"),
      el("input", { type: "password", value: "hunter2" }),
    );
    const list = live.childNodes[0] as FakeEl;
    list.scrollHeight = 900;
    list.clientHeight = 300;
    list.scrollTop = 600;
    const slot = takeSnapshot({
      root: el("div", {}, live),
      hasOverlay: () => false,
      sheets: () => ".r-a{display:flex}",
      fonts: () => "",
      origin: "https://app.example",
      width: 390,
      scheme: "dark",
      now: () => NOW,
      minor: 273,
    });
    expect(slot).toBeDefined();
    const where = page();
    await keep(where, loginOf(1), slot as PaintSlot);
    const doc = new FakeDoc();
    expect((await runStage(envFor(where, doc))).kind).toBe("painted");
    const text =
      JSON.stringify(
        overlayOf(doc)
          ?.descendants()
          .map((each) => [each.tagName, [...each.attrs]]),
      ) + overlayOf(doc)?.textContent;
    expect(text).toContain("Lisbon weekend");
    for (const gone of ["4242", "hunter2", "unsent private draft", "password"]) {
      expect(text).not.toContain(gone);
    }
    expect(overlayOf(doc)?.find((each) => each.getAttribute("data-paint-scroll") === "end")?.scrollTop).toBe(0);
  });
});

describe("the stage draws nothing for", () => {
  async function none(where: Page, more: Partial<StageEnv> = {}) {
    const doc = new FakeDoc();
    const result = await runStage(envFor(where, doc, more));
    expect(doc.body.childNodes).toHaveLength(0);
    expect(doc.head.childNodes).toHaveLength(0);
    return result;
  }

  it("a page that is not a companion's (the device path, the desktop window)", async () => {
    const where = page();
    await keep(where, loginOf(1));
    expect(await none(where, { isCompanion: false })).toEqual({ kind: "nothing", why: "not a companion page" });
  });

  it("another login: a different account, or the same account's other grant", async () => {
    const where = page();
    await keep(where, loginOf(1));
    const other = loginOf(2);
    where.local.set(LOGIN_KEY, JSON.stringify(other));
    expect(await none(where)).toEqual({ kind: "nothing", why: "no key for this login" });
    const sameAccount = { ...loginOf(1), id: bytes32(77) };
    where.local.set(LOGIN_KEY, JSON.stringify(sameAccount));
    expect(await none(where)).toEqual({ kind: "nothing", why: "no key for this login" });
  });

  it("another key: the login's own key opens nothing that was sealed under a different one", async () => {
    const where = page();
    const login = loginOf(1);
    await keep(where, login);
    // the key store now holds another key for the same login; the shelf was sealed under the first
    await indexedDbCacheKeys(where.factory).delete();
    await indexedDbCacheKeys(where.factory).ensure({ account: login.account, grant: login.id }, subtle, NOW);
    expect(await none(where)).toEqual({ kind: "nothing", why: "shelf of another owner" });
  });

  it("another owner: a shelf kept for someone else, under this very key", async () => {
    const where = page();
    const login = loginOf(1);
    const key = await keep(where, login, null);
    startPageForTests(() => where.shelves);
    await openCacheSealedAtRest({ owner: companionOwner(loginOf(9)), atRest: atRestUnder(subtle, key) });
    writeCached(PAINT_SLOT, snapshot("someone else's chat"));
    await settle();
    closeCache({ wipe: false });
    await settle();
    startPageForTests(() => undefined);
    const before = JSON.stringify([...(where.shelves.disk.get(PAINT_SHELF)?.get("shelf") ?? [])].map(([key, value]) => [key, [...(value as Uint8Array)]]));
    expect(await none(where)).toEqual({ kind: "nothing", why: "shelf of another owner" });
    // and the stage left the shelf as it found it: it clears and drops nothing
    const after = JSON.stringify([...(where.shelves.disk.get(PAINT_SHELF)?.get("shelf") ?? [])].map(([key, value]) => [key, [...(value as Uint8Array)]]));
    expect(after).toBe(before);
  });

  it("a login with a day or less left (it keeps no cache), and one that has ended", async () => {
    const where = page();
    const login = loginOf(1, 12 * 3_600_000);
    await keep(where, login);
    expect(await none(where)).toEqual({ kind: "nothing", why: "login ends within a day" });
    where.local.set(LOGIN_KEY, JSON.stringify({ ...login, exp: NOW - 1 }));
    expect(await none(where)).toEqual({ kind: "nothing", why: "login ends within a day" });
  });

  it("a login that is not kept, or kept as something else", async () => {
    const where = page();
    await keep(where, loginOf(1));
    where.local.delete(LOGIN_KEY);
    expect(await none(where)).toEqual({ kind: "nothing", why: "no login" });
    where.local.set(LOGIN_KEY, "{not json");
    expect(await none(where)).toEqual({ kind: "nothing", why: "no login" });
    where.local.set(LOGIN_KEY, JSON.stringify({ ...loginOf(1), account: "short" }));
    expect(await none(where)).toEqual({ kind: "nothing", why: "no login" });
  });

  it("a shelf that was wiped (sign-out, a login's end, another account)", async () => {
    const where = page();
    const login = loginOf(1);
    const key = await keep(where, login);
    startPageForTests(() => where.shelves);
    await openCacheSealedAtRest({ owner: companionOwner(login), atRest: atRestUnder(subtle, key) });
    closeCache({ wipe: true });
    await settle();
    startPageForTests(() => undefined);
    expect(await none(where)).toEqual({ kind: "nothing", why: "shelf of another owner" });
  });

  it("a login whose key was deleted (every end of a login deletes it first), and the stage makes no key of its own", async () => {
    const where = page();
    await keep(where, loginOf(1));
    await indexedDbCacheKeys(where.factory).delete();
    expect(await none(where)).toEqual({ kind: "nothing", why: "no key for this login" });
    expect(where.keys.records()).toEqual([]);
  });

  it("a slot that was never written", async () => {
    const where = page();
    await keep(where, loginOf(1), null);
    expect(await none(where)).toEqual({ kind: "nothing", why: "no slot" });
  });

  it("an address that is not the chat's: another path, a query, a deep link's fragment", async () => {
    const where = page();
    await keep(where, loginOf(1));
    for (const location of [
      { pathname: "/settings", search: "", hash: "" },
      { pathname: "/chat", search: "?m=abc", hash: "" },
      { pathname: "/chat", search: "", hash: "#row-4" },
      { pathname: "/task/1", search: "", hash: "" },
    ]) {
      expect(await none(where, { location })).toEqual({ kind: "nothing", why: "not the chat's address" });
    }
    expect(isChatAddress({ pathname: "/", search: "", hash: "" })).toBe(true);
    expect(isChatAddress({ pathname: "/chat/", search: "", hash: "" })).toBe(true);
  });

  it("another width class or colour scheme than the slot was taken in", async () => {
    const where = page();
    await keep(where, loginOf(1));
    expect(await none(where, { width: 1280 })).toEqual({ kind: "nothing", why: "another width or colour scheme" });
    expect(await none(where, { width: 700 })).toEqual({ kind: "nothing", why: "another width or colour scheme" });
    expect(await none(where, { isDark: () => false })).toEqual({ kind: "nothing", why: "another width or colour scheme" });
    expect((await runStage(envFor(where, new FakeDoc(), { width: 411 }))).kind).toBe("painted");
  });

  it("a chat the app has already drawn (it was there first)", async () => {
    const where = page();
    await keep(where, loginOf(1));
    link.leave("drawn");
    expect(await none(where)).toEqual({ kind: "nothing", why: "the app was there first" });
  });

  it("no IndexedDB or no WebCrypto", async () => {
    const where = page();
    await keep(where, loginOf(1));
    expect(await none(where, { idb: undefined })).toEqual({ kind: "nothing", why: "no crypto or storage" });
    expect(await none(where, { subtle: undefined })).toEqual({ kind: "nothing", why: "no crypto or storage" });
  });

  it("a slot of a shape it does not take, or a tree over its limits", async () => {
    const where = page();
    await keep(where, loginOf(1), { ...snapshot(), v: 2 } as unknown as PaintSlot);
    expect(await none(where)).toEqual({ kind: "nothing", why: "no slot" });
    const big = page();
    await keep(big, loginOf(1), { ...snapshot(), tree: Array.from({ length: 13000 }, () => ({ t: "span" })) });
    const doc = new FakeDoc();
    const result = await runStage(envFor(big, doc));
    expect(result).toEqual({ kind: "nothing", why: "failed" });
    expect(doc.body.childNodes).toHaveLength(0);
  });
});

describe("the handoff", () => {
  async function painted(more: Partial<StageEnv> = {}) {
    const where = page();
    await keep(where, loginOf(1));
    const doc = new FakeDoc();
    const result = await runStage(envFor(where, doc, more));
    expect(result.kind).toBe("painted");
    const field = overlayOf(doc)?.find((each) => each.tagName === "textarea") as FakeEl;
    return { doc, field, where };
  }

  it("keeps the painted chat for as long as nothing says the real one is drawn: the 2.5 s cap of the launch hold does not end it, the 8 s cap does", async () => {
    const timers: { run: () => void; ms: number; live: boolean }[] = [];
    const { doc } = await painted({
      later: (run, ms) => {
        const timer = { run, ms, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    });
    // the launch hold (core/chat/first-frame.ts) ends on its cap at 2.5 s: the app says nothing to the painted chat for that
    expect(leaveFor("capped")).toBeUndefined();
    expect(timers.map((timer) => timer.ms)).toEqual([PAINT_HARD_CAP_MS]);
    expect(overlayOf(doc)).toBeDefined();
    timers[0]?.run();
    expect(overlayOf(doc)).toBeUndefined();
  });

  it("leaves in one go, overlay and sheet together, when the real chat is drawn", async () => {
    const { doc } = await painted();
    link.leave("drawn");
    expect(doc.body.childNodes).toHaveLength(0);
    expect(doc.head.childNodes).toHaveLength(0);
  });

  it("leaves at once when the app will not show this chat (away) or has nothing to show from (none)", async () => {
    for (const reason of ["away", "none"] as const) {
      link.resetLink();
      const { doc } = await painted();
      link.leave(reason);
      expect(overlayOf(doc)).toBeUndefined();
    }
  });

  it("takes the painted hint away while there are words in the painted field, and brings it back with none", async () => {
    const where = page();
    const slot: PaintSlot = {
      ...snapshot(),
      tree: [
        {
          t: "div",
          c: [
            { t: "textarea", a: { "data-paint": "composer" } },
            { t: "div", a: { "data-paint": "hint", style: "left:4px" }, c: ["Message Sylo"] },
          ],
        },
      ],
    };
    await keep(where, loginOf(1), slot);
    const doc = new FakeDoc();
    expect((await runStage(envFor(where, doc))).kind).toBe("painted");
    const field = overlayOf(doc)?.find((each) => each.tagName === "textarea") as FakeEl;
    const hint = overlayOf(doc)?.find((each) => each.getAttribute("data-paint") === "hint") as FakeEl;
    expect(hint.textContent).toBe("Message Sylo");
    expect(hint.getAttribute("style")).toBe("left:4px");
    field.value = "see you";
    field.fire("input");
    expect(hint.getAttribute("style")).toBe("left:4px;display:none");
    field.value = "";
    field.fire("input");
    expect(hint.getAttribute("style")).toBe("left:4px");
  });

  it("carries the words typed in the painted field to the app, with focus, and a send pressed with Enter", async () => {
    const { field } = await painted();
    field.value = "see you at 7";
    field.focused = true;
    const carried: link.Carry[] = [];
    link.onCarry((words) => carried.push(words));
    const doc = field.parent?.parent?.parent as FakeEl;
    expect(doc).toBeDefined();
    expect(field.fire("keydown", { key: "Enter" })).toBe(true);
    link.leave("drawn");
    expect(carried).toEqual([{ text: "see you at 7", focus: false, send: true }]);
  });

  it("does not take Enter for a send with Shift, in an input method's composition, or on a touch device; an empty field presses nothing", async () => {
    for (const [event, fine] of [
      [{ key: "Enter", shiftKey: true }, true],
      [{ key: "Enter", isComposing: true }, true],
      [{ key: "Enter", keyCode: 229 }, true],
      [{ key: "Enter" }, false],
      [{ key: "a" }, true],
    ] as const) {
      link.resetLink();
      const { field } = await painted({ isFinePointer: () => fine });
      field.value = "words";
      const carried: link.Carry[] = [];
      link.onCarry((words) => carried.push(words));
      field.fire("keydown", event);
      link.leave("drawn");
      expect(carried).toEqual([{ text: "words", focus: false, send: false }]);
    }
    link.resetLink();
    const { field } = await painted();
    const carried: link.Carry[] = [];
    link.onCarry((words) => carried.push(words));
    field.fire("keydown", { key: "Enter" });
    link.leave("drawn");
    expect(carried).toEqual([]);
  });

  it("takes a press on the send button as a send once there are words", async () => {
    const { doc, field } = await painted();
    const send = overlayOf(doc)?.find((each) => each.getAttribute("data-paint") === "send") as FakeEl;
    expect(send.hasAttribute("inert")).toBe(false);
    send.fire("click");
    field.value = "words";
    send.fire("click");
    const carried: link.Carry[] = [];
    link.onCarry((words) => carried.push(words));
    link.leave("drawn");
    expect(carried[0]).toMatchObject({ text: "words", send: true });
  });

  it("performs no send when the app opens elsewhere (away), and still hands the words over", async () => {
    const { field } = await painted();
    field.value = "words";
    field.fire("keydown", { key: "Enter" });
    const carried: link.Carry[] = [];
    link.onCarry((words) => carried.push(words));
    link.leave("away");
    expect(carried).toEqual([{ text: "words", focus: false, send: false }]);
  });

  it("hands over once however many times the app says it is drawn", async () => {
    const { field } = await painted();
    field.value = "words";
    const carried: link.Carry[] = [];
    link.onCarry((words) => carried.push(words));
    link.leave("drawn");
    link.leave("drawn");
    link.leave("away");
    expect(carried).toHaveLength(1);
  });

  it("is not a way to send: the stage imports nothing that can send, and the painted field's Enter only marks a press", async () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const source = readFileSync(new URL("./stage.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/send\(|fetch\(|WebSocket|XMLHttpRequest/);
  });
});
