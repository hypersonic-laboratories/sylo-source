import type { AppsRecord, HubStatus } from "@sylo/protocol/client/apps";
import { type ListedHost, PROTOCOL_MINOR, type SigninFrame, type SyloProfileFrame } from "@sylo/protocol/client/frames";
import type { PrefsChange } from "@sylo/protocol/client/prefs";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import { appPresence } from "../app-presence-platform.ts";
import { liveTrace } from "../browser/live-trace.ts";
import { dropCached, isCacheOpen, onCacheOpen, readCached, WRITE_AFTER_MS, writeCached, writeCachedJson } from "../cache/cache.ts";
import { onMachine } from "../desktop/this-machine.ts";
import { onWake } from "../desktop/wake.ts";
import { chatObserver } from "../diagnostics/start.ts";
import { reportError } from "../errors/reporting.ts";
import { newId, randomFraction } from "../platform/random.ts";
import { inDesktopApp } from "../platform/web-passkey.ts";
import { keepWhere } from "./companion-where.ts";
import { firstFrame } from "./first-frame.ts";
import { followPresence, followWake } from "./follow-presence.ts";
import { chatProbe, healthProbe, healthUrlOf } from "./health.ts";
import { CHAT_SLOT, KEEP_BYTES, KEEP_SIDE, KEPT_VERSION, type KeptChat, readableKept } from "./kept-chat.ts";
import { keepOutbox } from "./kept-outbox.ts";
import { webNetworkEvents } from "./network-events.ts";
import { OfflineWatch } from "./offline-watch.ts";
import { type ChatSnapshot, ChatStore, type ChatStoreOptions, type SigninReplies } from "./store.ts";

export type ChatInput = Pick<
  ChatStoreOptions,
  "url" | "token" | "heldToken" | "tokenFailed" | "renewAhead" | "signer" | "companion" | "client" | "tickets" | "server"
>;

/**
 * The chat with your Sylo while the person is signed in: connected while `input` is given, closed when it goes or changes. It outlives the
 * screens, so onboarding can hear the name your Sylo already has, and the chat pick up the connection it made.
 */
export function chatStore(h: Hooks, input: ChatInput | undefined): ChatStore | undefined {
  const store = h.memo(() => {
    if (input === undefined) {
      return undefined;
    }
    // what this device kept of the chat at its last launch (a web login's cache opens under its own login's key: core/companion/companion-cache.ts)
    const kept = readKeptChat();
    // The connection is the one place that knows whether the phone reaches its Sylo: it asks the edge's health check while its socket isn't
    // open and hears the web's network events (./connection.ts, ./health.ts); a phone has no network event without a native module, and a
    // desktop window pinned to a server asks its server one too, for the token that server's restart refuses (`chatProbe`).
    const probe = chatProbe(Platform.OS, input.url, input.server?.origin);
    const network = Platform.OS === "web" ? webNetworkEvents() : undefined;
    return new ChatStore({
      ...input,
      ...(kept === undefined ? {} : { kept }),
      newId,
      random: randomFraction,
      observer: chatObserver,
      reportError: (error) => reportError(error, "chat.listener"),
      trace: liveTrace,
      ...(probe === undefined ? {} : { probe }),
      ...(network === undefined ? {} : { network }),
    });
  }, [input]);
  h.effect(() => {
    if (store === undefined) {
      return;
    }
    const stopKeeping = keepChat(store);
    // the messages your Sylo hasn't taken yet, on the device the moment they are written (./kept-outbox.ts)
    const stopOutbox = keepOutbox(store);
    const stopRestoring = restoreWhenCacheOpens(store);
    const stopDeclines = keepDeclinedWaits(store);
    // a web login answers no sign-ins and holds no vault: nothing of them is kept on its browser
    const stopSigninReplies = store.getSnapshot().isCompanion ? () => undefined : keepSigninReplies(store);
    // a web login in Chrome with the Sylo extension says which computer it runs on, so Devices names it by that computer
    const stopWhere = Platform.OS === "web" ? keepWhere(store) : () => undefined;
    return () => {
      stopWhere();
      stopSigninReplies();
      stopDeclines();
      stopRestoring();
      stopOutbox();
      stopKeeping();
    };
  }, [store]);
  h.effect(() => {
    if (store === undefined) {
      return;
    }
    store.start();
    // The Mac tells the window which computer it is a moment after the app starts: if the connection came first, it says it again in a new `hello`.
    const stopMachine = store.getSnapshot().isCompanion
      ? undefined
      : onMachine(() => {
          store.stop();
          store.start();
        });
    // In the background the app lets go of its connection, so your Sylo knows no one is looking and notifies the person (backend API spec,
    // rule 111), except through a short trip while a screen holds a live browser, a message waits for its ack, or (on the web) the connection is open: it
    // is kept then, told hidden (../app-presence.ts).
    // Coming back, or back online, connects at once instead of waiting out the backoff; coming back to an open connection asks it whether it is
    // still there.
    // The desktop app is the exception (a full device that answers sign-ins by itself): it stays connected while its window is hidden or closed to the
    // menu bar, and the browser's host waking it connects it at once (./follow-presence.ts).
    const foreground = followPresence(store, appPresence, { staysConnected: inDesktopApp(), keepsOpenWhileHidden: Platform.OS === "web" });
    // started on screen, the app came to the front; one the system started in the background did not
    if (AppState.currentState === "active") {
      store.setInFront(true);
    }
    const woken = followWake(store, onWake);
    // a phone has no network event without a native module: the connection asks the edge's health check while its socket isn't open
    const healthUrl = Platform.OS === "web" ? undefined : healthUrlOf(store.url);
    const probe = healthUrl === undefined ? undefined : healthProbe(healthUrl);
    // minutes without your Sylo while the edge answers are said in the log and to GlitchTip, so a stall can't go unseen (./offline-watch.ts)
    const offline =
      probe === undefined
        ? undefined
        : new OfflineWatch({ probe, stalled: (stall) => chatObserver?.stalled(stall), recovered: (ms) => chatObserver?.recovered(ms) });
    let { status, isOpen } = store.getSnapshot();
    // the first attempt is already under way: a cold open that never gets its `welcome` changes nothing after this
    offline?.watch(isOpen, status);
    const unwatch = offline
      ? store.subscribe(() => {
          const now = store.getSnapshot();
          if (now.status !== status || now.isOpen !== isOpen) {
            ({ status, isOpen } = now);
            offline.watch(isOpen, status);
          }
        })
      : undefined;
    return () => {
      stopMachine?.();
      foreground();
      woken();
      unwatch?.();
      offline?.stop();
      store.stop();
    };
  }, [store]);
  return store;
}

export const useChatStore = (...rest: Rest<typeof chatStore>): ReturnType<typeof chatStore> => chatStore(reactHooks, ...rest);

/** The chat kept by the last launch, when the cache is open and holds one this app can show (`readableKept`). */
export function readKeptChat(): KeptChat | undefined {
  const isOpen = isCacheOpen();
  const value = readCached(CHAT_SLOT, isObject);
  // taken off the shelf as it is read: a kept chat that breaks the first frames breaks one launch, not every one; the chat writes itself
  // back once it changes, the sync's end included
  dropCached(CHAT_SLOT);
  const kept = readableKept(value);
  // a cache that is not open yet says nothing of the chat: the launch screen waits for it (./first-frame.ts)
  if (isOpen) {
    firstFrame.send({ kind: "kept", found: kept !== undefined && kept.frames.length > 0 });
  }
  return kept;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/**
 * Gives `store` the kept chat once the cache opens, when it started before (a device slow to open): without it the chat stays empty until a
 * sync, and with your Sylo out of reach that is for as long as it stays so. A store that already shows anything keeps what it has.
 */
export function restoreWhenCacheOpens(store: ChatStore): () => void {
  let stop: (() => void) | undefined;
  let isDone = false;
  stop = onCacheOpen(() => {
    if (isDone) {
      return;
    }
    isDone = true;
    stop?.();
    if (store.canRestore) {
      const kept = readKeptChat();
      if (kept !== undefined) {
        store.restoreKept(kept);
      }
    }
  });
  if (isDone) {
    stop();
  }
  return () => {
    isDone = true;
    stop?.();
  };
}

/**
 * Keeps `kept`, with fewer of each side thread's messages when all of them would be too large, and, past that, with nothing open: what is open
 * is bounded by its own budget (`OPEN_BYTES`), and the words are what a launch with no connection cannot do without.
 */
export function writeKeptChat(keep: (side: number, openBudget?: number) => Omit<KeptChat, "v" | "minor">): boolean {
  // the bytes the size is read from are the ones written: the chat is turned into text once
  const fitting = (kept: KeptChat) => {
    const json = new TextEncoder().encode(JSON.stringify(kept));
    return json.byteLength <= KEEP_BYTES ? json : undefined;
  };
  for (const side of KEEP_SIDE) {
    const json = fitting({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...keep(side) });
    if (json !== undefined) {
      return writeCachedJson(CHAT_SLOT, json);
    }
  }
  const words = fitting({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...keep(KEEP_SIDE[KEEP_SIDE.length - 1] ?? 0, 0) });
  if (words !== undefined) {
    return writeCachedJson(CHAT_SLOT, words);
  }
  // an older kept copy would bring back what has changed since (a deleted message), so none is better than that one
  dropCached(CHAT_SLOT);
  return false;
}

/** When a chat drawn from what was kept is put back on the shelf, its first frames drawn. */
export const KEEP_BACK_MS = 2000;

/**
 * Whether a change of the chat may change what is kept: any part of it but the thread's items, which change with each word of a reply being written (a
 * change of their stored part is told by the store's `storedChanges`). A snapshot made again with no part changed by reference counts as a change.
 */
function beyondItems(was: ChatSnapshot, now: ChatSnapshot): boolean {
  if (was === now) {
    return false;
  }
  const parts = Object.keys(now) as (keyof ChatSnapshot)[];
  if (parts.length !== Object.keys(was).length) {
    return true;
  }
  const changed = parts.filter((part) => now[part] !== was[part]);
  return changed.length === 0 || changed.some((part) => part !== "items");
}

/**
 * Keeps the chat for the next launch (./kept-chat.ts): a moment after each change of what is kept, and at once when the app goes to the background. A reply
 * being written changes nothing kept (stored messages, their reactions, thread names, what is open), so its words write nothing until it is stored.
 */
export function keepChat(store: ChatStore): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    if (store.isKeepable) {
      writeKeptChat((side, openBudget) => store.keepable(side, openBudget));
    }
  };
  let seen = store.getSnapshot();
  let stored = store.storedChanges;
  let { deletedMessages, erasures } = seen;
  const unsubscribe = store.subscribe(() => {
    const now = store.getSnapshot();
    const changed = stored !== store.storedChanges || beyondItems(seen, now);
    seen = now;
    stored = store.storedChanges;
    // a message deleted or a thread erased is on the shelf at once, not a moment later: the app may be closed before that moment
    if (now.deletedMessages !== deletedMessages || now.erasures !== erasures) {
      ({ deletedMessages, erasures } = now);
      write();
      return;
    }
    if (changed) {
      timer ??= setTimeout(write, WRITE_AFTER_MS);
    }
  });
  // a chat drawn from what was kept (taken off the shelf as it was read) is put back once its first frames are drawn, whatever the sync
  // brings: a launch closed before anything changed must not leave the next one with nothing kept
  if (store.getSnapshot().isRestored) {
    timer ??= setTimeout(write, KEEP_BACK_MS);
  }
  const away = AppState.addEventListener("change", (state) => {
    if (state !== "active" && timer !== undefined) {
      write();
    }
  });
  return () => {
    unsubscribe();
    away.remove();
    if (timer !== undefined) {
      write();
    }
  };
}

/** The slot the "Not now"s of a wait are kept in, and how long one stays good: a day-old one is no longer the person's word about what is on screen now. */
export const DECLINES_SLOT = "declined-waits";
export const DECLINES_KEPT_MS = 60 * 60 * 1000;

interface KeptDeclines {
  readonly [runId: string]: { readonly wait: string; readonly at: number };
}

const isKeptDeclines = (value: unknown): value is KeptDeclines =>
  isObject(value) &&
  Object.values(value).every(
    (one) => isObject(one) && typeof (one as { wait?: unknown }).wait === "string" && typeof (one as { at?: unknown }).at === "number",
  );

/**
 * Keeps the "Not now"s of hand-overs (client protocol, rule 342) across a restart of the app: one the server has not heard is still the person's
 * word, and is sent after the next launch's sync while the run waits on that same wait. Taken back once the cache opens; each change is written.
 */
export function keepDeclinedWaits(store: ChatStore, now: () => number = Date.now): () => void {
  const stamps = new Map<string, number>();
  let restored = false;
  const write = (waits: Readonly<Record<string, string>>) => {
    if (!isCacheOpen() || !restored) {
      return;
    }
    const kept: Record<string, { wait: string; at: number }> = {};
    for (const [runId, wait] of Object.entries(waits)) {
      kept[runId] = { wait, at: stamps.get(runId) ?? now() };
      stamps.set(runId, kept[runId].at);
    }
    if (Object.keys(kept).length === 0) {
      dropCached(DECLINES_SLOT);
    } else {
      writeCached(DECLINES_SLOT, kept);
    }
  };
  const stopWatching = store.watchDeclinedWaits(write);
  const stopOpen = onCacheOpen(() => {
    if (restored) {
      return;
    }
    restored = true;
    const held = readCached(DECLINES_SLOT, isKeptDeclines);
    const fresh: Record<string, string> = {};
    for (const [runId, one] of Object.entries(held ?? {})) {
      if (now() - one.at <= DECLINES_KEPT_MS && one.at <= now()) {
        stamps.set(runId, one.at);
        fresh[runId] = one.wait;
      }
    }
    store.restoreDeclinedWaits(fresh);
  });
  return () => {
    stopWatching();
    stopOpen();
  };
}

/**
 * The slot the person's answers and "Not now"s to sign-in requests are kept in, and how long one is kept: as long as its request can be open, which is
 * a day at most (client protocol, rule 591). A fill seal lasts ten minutes (crypto objects, rule 126), but the person's word is for the request, not the
 * seal: an answer whose seal ran out is sealed again by the device from the choice kept with it (rule 594).
 */
export const SIGNIN_REPLIES_SLOT = "signin-replies";
export const SIGNIN_REPLIES_KEPT_MS = 24 * 60 * 60 * 1000;
/** An answer kept with no choice behind it (one an older build wrote) can only be sent as it is, so it is taken back only while its seal can still be good. */
const SEAL_LIFE_MS = 600_000;
/** The slot a preview build kept the person's choice for a task and site in: gone, with the choice that outlived its request. */
const OLD_DECISIONS_SLOT = "signin-decisions";

interface KeptSigninReplies {
  readonly [requestId: string]: {
    readonly kind: "answer" | "decline";
    readonly how?: "saved" | "seed" | "typed";
    readonly wire: string;
    readonly at: number;
    /** The choice behind an answer, for sealing it again when its seal has run out: ids and times, no secret (`SigninKept`). */
    readonly kept?: { readonly item?: string; readonly exp: number; readonly checked: number; readonly byItself?: true };
    /** The request as the server last said it (the session reads it again as a frame), for a card drawn as sent with no connection. */
    readonly request?: SigninFrame;
  };
}

const isKeptSigninReplies = (value: unknown): value is KeptSigninReplies =>
  isObject(value) &&
  Object.values(value).every((one) => {
    const reply = one as { kind?: unknown; how?: unknown; wire?: unknown; at?: unknown; request?: unknown; kept?: unknown };
    return (
      isObject(one) &&
      (reply.request === undefined || isObject(reply.request)) &&
      (reply.kept === undefined || isObject(reply.kept)) &&
      (reply.kind === "answer" || reply.kind === "decline") &&
      (reply.how === undefined || reply.how === "saved" || reply.how === "seed" || reply.how === "typed") &&
      typeof reply.wire === "string" &&
      typeof reply.at === "number"
    );
  });

type KeptReply = {
  kind: "answer" | "decline";
  how?: "saved" | "seed" | "typed";
  wire: string;
  kept?: { readonly item?: string; readonly exp: number; readonly checked: number; readonly byItself?: true };
  request?: SigninFrame;
};

/** Whether a kept reply can still go: a decline always, an answer with a choice behind it (sealed again when it must be), one without only while its seal is good. */
function canBeSent(one: { kind: "answer" | "decline"; kept?: unknown; at: number }, now: number): boolean {
  return one.kind !== "answer" || one.kept !== undefined || now - one.at <= SEAL_LIFE_MS;
}

/** The replies a cache holds that are still good at `now`, as the session takes them back; each one's time is put in `stamps`. */
function freshSigninReplies(held: KeptSigninReplies | undefined, stamps: Map<string, number>, now: number): Record<string, KeptReply> {
  const fresh: Record<string, KeptReply> = {};
  for (const [requestId, one] of Object.entries(held ?? {})) {
    if (now - one.at <= SIGNIN_REPLIES_KEPT_MS && one.at <= now && canBeSent(one, now)) {
      stamps.set(requestId, one.at);
      // the request is drawn only while it still has time: a lapsed one is the server's to say, and the word alone goes on as before
      const drawn = one.request !== undefined && one.request.expires > now ? { request: one.request } : {};
      fresh[requestId] = {
        kind: one.kind,
        ...(one.how === undefined ? {} : { how: one.how }),
        wire: one.wire,
        ...(one.kept === undefined ? {} : { kept: one.kept }),
        ...drawn,
      };
    }
  }
  return fresh;
}

/** What the slot should hold for the replies the session holds: those still within their time, each with its own start (a new one starts now). */
function keptSigninReplies(replies: SigninReplies, stamps: Map<string, number>, now: number): Record<string, KeptReply & { at: number }> {
  const kept: Record<string, KeptReply & { at: number }> = {};
  for (const [requestId, reply] of Object.entries(replies)) {
    const at = stamps.get(requestId) ?? now;
    // a word past its time is no longer kept on disk, whatever the session still holds
    if (now - at <= SIGNIN_REPLIES_KEPT_MS) {
      stamps.set(requestId, at);
      kept[requestId] = {
        kind: reply.kind,
        ...(reply.how === undefined ? {} : { how: reply.how }),
        wire: reply.wire,
        ...(reply.kept === undefined ? {} : { kept: reply.kept }),
        ...(reply.request === undefined ? {} : { request: reply.request }),
        at,
      };
    }
  }
  return kept;
}

/**
 * Keeps the person's answers and "Not now"s to sign-in requests (client protocol, rule 594) across a restart of the app: one your Sylo has not
 * settled is still the person's word, and is sent after the next launch's sync while that same request shows open. What is kept is the wire
 * as it would go to your Sylo: a bare decline, or the person's login (or typed words) encrypted to the task box's fill key for this one request,
 * page and ten minutes, which this device cannot open and which is no use once the box drops that key. It is kept with how the answer was given
 * (saved, seed or typed), the id of the login or seed chosen and when the seal runs out (so the device can seal it again for the same request after a
 * long time away), and never a plain password or username. Taken back once the cache opens, and given to the session at once if the first
 * sync has passed (the session settles it as a sync does); each change is written, one past a day is dropped from the slot when the cache
 * opens and when its time is up, and the slot goes with the cache on sign-out.
 */
export function keepSigninReplies(store: ChatStore, now: () => number = Date.now): () => void {
  const stamps = new Map<string, number>();
  let restored = false;
  let latest: SigninReplies = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = (replies: SigninReplies) => {
    latest = replies;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!isCacheOpen() || !restored) {
      return;
    }
    const kept = keptSigninReplies(replies, stamps, now());
    const oldest = Math.min(...Object.values(kept).map((one) => one.at));
    if (Object.keys(kept).length === 0) {
      dropCached(SIGNIN_REPLIES_SLOT);
    } else {
      writeCached(SIGNIN_REPLIES_SLOT, kept);
      // the app may not be opened again: the slot is cleared when the last word's time is up
      timer = setTimeout(() => write(latest), Math.max(0, oldest + SIGNIN_REPLIES_KEPT_MS - now()) + 1);
    }
  };
  const stopWatching = store.watchSigninReplies(write);
  const stopOpen = onCacheOpen(() => {
    dropCached(OLD_DECISIONS_SLOT);
    const fresh = freshSigninReplies(readCached(SIGNIN_REPLIES_SLOT, isKeptSigninReplies), stamps, now());
    // any cache that opens is cleared of what is past its time: the store tells the words it holds after taking these back, and that write
    // is of those alone, so one past its time is gone from the slot even when nothing at all is restored
    restored = true;
    store.restoreSigninReplies(fresh);
  });
  return () => {
    stopWatching();
    stopOpen();
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  };
}

/** The chat as the screen shows it, re-rendered whenever it changes. */
export function useChatSnapshot(store: ChatStore): ChatSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

const NO_STORE = (): (() => void) => () => undefined;

/** Your Sylo's name and character as it last said them: re-rendered only when they change, not on every frame of the chat. */
export function syloProfile(h: Hooks, store: ChatStore | undefined): SyloProfileFrame | undefined {
  const profile = () => store?.getSnapshot().profile;
  return h.external(store?.subscribe ?? NO_STORE, profile);
}

export const useSyloProfile = (...rest: Rest<typeof syloProfile>): ReturnType<typeof syloProfile> => syloProfile(reactHooks, ...rest);

/**
 * The person's apps, saved skills and soul in use as this device shows them (client protocol, rules 837 and 838): your Sylo's last word with this device's own
 * change over it until it shows it back, and undefined before any device sets a record. Re-rendered only when the record changes.
 */
export function useAppsView(store: ChatStore | undefined): AppsRecord | undefined {
  const view = () => store?.getSnapshot().appsRecord;
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, view, view);
}

/** Whether this connection is a browser's companion, which turns on no app of its own (client protocol, rules 253 and 836). */
export function useIsCompanion(store: ChatStore | undefined): boolean {
  const is = () => store?.getSnapshot().isCompanion === true;
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, is, is);
}

/** How each Hub tool app of the person's record stands on their Sylo (client protocol, rule 837): re-rendered only when a standing moves. */
export function useHubStatus(store: ChatStore | undefined): HubStatus | undefined {
  const status = () => store?.getSnapshot().hubStatus;
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, status, status);
}

/**
 * The person's display preferences as this device shows them (client protocol, rule 1000) and as your Sylo last said them: re-rendered only when either
 * changes. Both are undefined before any device sets one.
 */
export function usePrefsView(store: ChatStore | undefined): { readonly shown: PrefsChange | undefined; readonly held: PrefsChange | undefined } {
  const shown = useSyncExternalStore(
    store?.subscribe ?? NO_STORE,
    () => store?.getSnapshot().prefsView,
    () => store?.getSnapshot().prefsView,
  );
  const held = useSyncExternalStore(
    store?.subscribe ?? NO_STORE,
    () => store?.getSnapshot().prefsHeld,
    () => store?.getSnapshot().prefsHeld,
  );
  return { shown, held };
}

const NO_HOSTS: readonly ListedHost[] = [];

/** The account's linked hosts as your Sylo last listed them, and none while nobody is signed in: re-rendered only when the list changes. */
export function useLinkedHosts(store: ChatStore | undefined): readonly ListedHost[] {
  const hosts = () => store?.getSnapshot().hosts ?? NO_HOSTS;
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, hosts, hosts);
}
