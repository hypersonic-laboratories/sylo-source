/**
 * The paint stage: what the web chat shows from the first few kilobytes of script, before the app has loaded. A page that is a web login (a companion) on the
 * chat's address, whose kept login has its cache, reads the paint slot (core/cache/paint-slot.ts) and draws it over `#root`; the app takes over when the real
 * chat is drawn at its newest message (./link.ts `leave`). Anything else, or any failure, draws nothing and costs nothing: the app boots exactly as it does without.
 *
 * Read-only, in every way that counts. It reads the login the page kept and the cache key kept for that login (`CacheKeyReader.get`: never makes, replaces or
 * deletes one), loads the cache's shelf with that key's codec and opens it over a shelf that refuses every write, through the same `SealedCache` the app uses,
 * for the owner this login names; another owner's shelf, another key, a login with less than a day left, a wiped shelf: nothing is read, nothing drawn.
 * It parses no frame and knows no protocol type; the slot is its own, drawn through the whitelist (./whitelist.ts), never as markup.
 *
 * Imports: no React, react-native, expo, zod, router, protocol client or Lingui module, so no language catalog (../entry-graph.guard.test.ts walks its closure).
 */

import { loadIdbShelf } from "../../core/cache/idb-shelf.ts";
import { isPaintSlot, PAINT_SHELF, PAINT_SLOT, type PaintSlot, widthClassOf } from "../../core/cache/paint-slot.ts";
import { CACHE_LIMITS, type CacheSealer, type CacheShelf, SealedCache } from "../../core/cache/sealed-cache.ts";
import { atRestUnder, companionOwner, indexedDbCacheKeys, KEEP_CACHE_LEFT_MS } from "../../core/companion/companion-cache.ts";
import { LOGIN_KEY, loginOfText } from "../../core/companion/login.ts";
import { fieldKey } from "../../features/chat/field-key.ts";
import * as link from "./link.ts";
import { type BuildDoc, type BuiltElement, type BuiltEvent, buildChildren, cleanSheet } from "./whitelist.ts";

/** The hard cap: the painted chat leaves by then whatever has or has not been said (core/chat/first-frame.ts FIRST_FRAME_HARD_CAP_MS). */
export const PAINT_HARD_CAP_MS = 8000;

/** The overlay's id, and its sheet's. */
export const OVERLAY_ID = "sylo-paint";
export const SHEET_ID = "sylo-paint-style";

/** The part of the page's document the stage draws with. */
export interface StageDoc extends BuildDoc {
  createElement(tag: string): StageElement;
  createElementNS(namespace: string, tag: string): StageElement;
  /** The page's own element the overlay goes into, and the head the painted sheet goes into. */
  readonly body: StageElement;
  readonly head: StageElement;
  /** The element with focus, to compare with the composer's field. */
  activeElement(): unknown;
}

export interface StageElement extends BuiltElement {
  remove(): void;
  textContent?: string | null;
}

/** The parts of a keyboard or click event the stage reads. */
export type StageEvent = BuiltEvent;

/** What the stage needs of the page, so a test needs no browser. */
export interface StageEnv {
  /** The page logs in as a companion, and is not the desktop window (core/companion/web-login.ts). */
  readonly isCompanion: boolean;
  readonly doc: StageDoc;
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string };
  /** What local storage holds under `key`, or null. */
  readonly stored: (key: string) => string | null;
  readonly idb: IDBFactory | undefined;
  readonly subtle: SubtleCrypto | undefined;
  readonly now: () => number;
  readonly width: number;
  readonly isDark: () => boolean;
  readonly isFinePointer: () => boolean;
  /** The page's background colour now (the overlay stands on it), as CSS. */
  readonly canvas: () => string;
  readonly later: (run: () => void, ms: number) => () => void;
}

/** What `runStage` did, for the test and the log's sake. */
export type StageResult = { readonly kind: "painted"; readonly leave: (reason: link.LeaveReason) => void } | { readonly kind: "nothing"; readonly why: string };

const NOTHING = (why: string): StageResult => ({ kind: "nothing", why });

/** The chat's addresses: the entry (which redirects to it) and `/chat`, with no query or fragment that would take the app somewhere else. */
export function isChatAddress(location: StageEnv["location"]): boolean {
  return (location.pathname === "/" || location.pathname === "/chat" || location.pathname === "/chat/") && location.search === "" && location.hash === "";
}

/** A shelf that reads and never writes: the stage's cache over it can neither clear another owner's shelf nor drop a slot. */
function readOnly(shelf: CacheShelf): CacheShelf {
  return {
    getBytes: (key) => shelf.getBytes(key),
    getText: (key) => shelf.getText(key),
    setBytes: () => undefined,
    setText: () => undefined,
    remove: () => undefined,
    clear: () => undefined,
  };
}

/** A sealer for a shelf that is already encrypted at rest under the login's key: it seals nothing of its own (core/cache/cache.ts `passThrough`). */
function passThrough(owner: string): CacheSealer {
  return { owner, seal: (_slot, plaintext) => plaintext.slice(), open: (_slot, envelope) => envelope.slice() };
}

/** The owner a shelf names for itself: sealed-cache.ts writes it under this key. A test holds the two together. */
const OWNER_KEY = "owner";

/** The slot this page's login kept, or why there is none. Opens the shelf and lets go of it in the same breath; writes nothing. */
async function readSlot(env: StageEnv): Promise<{ slot: PaintSlot } | { why: string }> {
  const login = loginOfText(env.stored(LOGIN_KEY));
  if (login === undefined) {
    return { why: "no login" };
  }
  if (login.exp - env.now() <= KEEP_CACHE_LEFT_MS) {
    return { why: "login ends within a day" };
  }
  if (env.subtle === undefined || env.idb === undefined) {
    return { why: "no crypto or storage" };
  }
  const key = await indexedDbCacheKeys(env.idb).get({ account: login.account, grant: login.id });
  if (key === undefined) {
    return { why: "no key for this login" };
  }
  const shelf = await loadIdbShelf(PAINT_SHELF, env.idb, atRestUnder(env.subtle, key));
  if (shelf === undefined) {
    return { why: "no shelf" };
  }
  try {
    const owner = companionOwner(login);
    // another owner's shelf (it opened under this key all the same) reads nothing
    if (shelf.getText(OWNER_KEY) !== owner) {
      return { why: "shelf of another owner" };
    }
    const cache = new SealedCache(readOnly(shelf), passThrough(owner), CACHE_LIMITS, env.now);
    const slot = cache.read(PAINT_SLOT, isPaintSlot);
    return slot === undefined ? { why: "no slot" } : { slot };
  } finally {
    // synchronously, so nothing the cache scheduled is written
    shelf.close();
  }
}

/** Whether a slot may be drawn into this page now: the same width class and colour scheme as it was taken in. */
export function fits(slot: PaintSlot, env: Pick<StageEnv, "width" | "isDark">): boolean {
  return slot.width === widthClassOf(env.width) && slot.scheme === (env.isDark() ? "dark" : "light");
}

const COLOUR = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9a-z%.,\s/+-]*\)|[a-z]{3,24})$/i;

/**
 * Draws the page's last chat over `#root`, when there is one to draw. Never throws and never waits on the app; a page that draws nothing resolves to why.
 */
export async function runStage(env: StageEnv): Promise<StageResult> {
  try {
    if (!env.isCompanion) {
      return NOTHING("not a companion page");
    }
    if (!isChatAddress(env.location)) {
      return NOTHING("not the chat's address");
    }
    const read = await readSlot(env);
    if ("why" in read) {
      return NOTHING(read.why);
    }
    const { slot } = read;
    if (!fits(slot, env)) {
      return NOTHING("another width or colour scheme");
    }
    // the real chat may be up already (a fast warm load): nothing to cover
    if (link.hasLeft()) {
      return NOTHING("the app was there first");
    }
    return draw(env, slot);
  } catch {
    return NOTHING("failed");
  }
}

function draw(env: StageEnv, slot: PaintSlot): StageResult {
  const { doc } = env;
  const sheet = doc.createElement("style");
  sheet.setAttribute("id", SHEET_ID);
  sheet.textContent = cleanSheet(slot.style);
  const overlay = doc.createElement("div");
  overlay.setAttribute("id", OVERLAY_ID);
  const canvas = env.canvas();
  // the page's own ground, so the app's first frames under the overlay never show through; the layout is #root's (display:flex, the page's height)
  overlay.setAttribute(
    "style",
    `position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483000;display:flex;overflow:hidden${COLOUR.test(canvas) ? `;background-color:${canvas}` : ""}`,
  );
  const made = buildChildren(doc, slot.tree, overlay);
  doc.head.appendChild(sheet);
  doc.body.appendChild(overlay);
  for (const each of made.scrollEnds) {
    each.scrollTop = each.scrollHeight ?? 0;
  }

  let isPressed = false;
  const field = made.live.composer;
  const words = () => (field?.value ?? "").trim();
  field?.addEventListener?.("keydown", (event) => {
    const act = fieldKey(
      { key: event.key ?? "", shiftKey: event.shiftKey, isComposing: event.isComposing, keyCode: event.keyCode },
      { replying: false, finePointer: env.isFinePointer },
    );
    if (act === "enter") {
      // as the real field: never a stray new line, with words or without; with words, a send, performed by the real composer at the handoff
      event.preventDefault();
      isPressed = isPressed || words() !== "";
    }
  });
  // the hint stands while the field holds nothing, as the real composer's does
  const hint = made.hint;
  field?.addEventListener?.("input", () => {
    hint?.element.setAttribute("style", (field.value ?? "") === "" ? hint.style : `${hint.style};display:none`);
  });
  made.live.send?.addEventListener?.("click", () => {
    isPressed = isPressed || words() !== "";
  });
  if (field !== undefined && env.isFinePointer()) {
    // a desktop's keys go to the message field on arrival, as the real chat does (features/chat/Transcript.web.tsx)
    field.focus?.({ preventScroll: true });
  }

  let isGone = false;
  let cancelCap = () => {};
  let stopListening = () => {};
  const finish = (reason: link.LeaveReason) => {
    if (isGone) {
      return;
    }
    isGone = true;
    cancelCap();
    stopListening();
    const text = field?.value ?? "";
    const hadFocus = field !== undefined && env.doc.activeElement() === field;
    // in one frame, no fade: the real chat is under it
    overlay.remove();
    sheet.remove();
    if (text !== "" || isPressed) {
      // a send is performed only for the chat that is drawn (or one that will be: no keys, no cache): an app that opens elsewhere keeps the words, not a send
      link.carry({ text, focus: hadFocus, send: isPressed && reason !== "away" && text.trim() !== "" });
    }
  };
  cancelCap = env.later(() => finish("stuck"), PAINT_HARD_CAP_MS);
  stopListening = link.onLeave(finish);
  return { kind: "painted", leave: finish };
}
