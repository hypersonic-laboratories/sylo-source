/**
 * The one Locked session of this app and the world it asks (./locked-world.ts). A screen reads it with `useLocked()`; leaving the Locked view, the app going to the
 * background and 5 idle minutes close it (./lock-session.ts). The sample-data build gets the in-memory world; a build with no device world gets none.
 */
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { MOCK } from "@/api";
import { appLog } from "@/core/diagnostics/app-log";
import { liveChat, subscribeLive } from "@/features/chat/live-chat";
import { LockSession } from "./lock-session";
import { type LockedFace, lockedFace } from "./locked-face";
import { type LockedWorld, noWorld } from "./locked-world";
import { type LockChat, type LockHost, RealLockedWorld } from "./real-world";
import { sampleWorld } from "./sample-world";

/** Dev, the sample-data build: `?lock=unset` (not set up), `web` (a browser with no check, password set), `desktop` pick the sample world's situation. */
function storedDev(): string | null {
  try {
    return window.localStorage?.getItem("sylo.lockdev") ?? null;
  } catch {
    return null;
  }
}

function sampleSituation(): LockedWorld {
  // the route redirect drops the query before this loads on the web, so a script may leave it in localStorage as well
  // a phone has a `window` and no `location`: its sample build reads neither
  const asked =
    typeof window === "undefined" || window.location === undefined ? null : (new URLSearchParams(window.location.search).get("lock") ?? storedDev());
  if (asked === "unset") return sampleWorld({ setUp: false });
  if (asked === "web") return sampleWorld({ platform: "web", check: false, password: "a thing only I would say" });
  if (asked === "webkey") return sampleWorld({ platform: "web", check: true });
  if (asked === "desktop") return sampleWorld({ platform: "desktop" });
  return sampleWorld();
}

let world: LockedWorld = MOCK ? sampleSituation() : noWorld;
let session: LockSession | undefined;
let version = 0;
const listeners = new Set<() => void>();
const renderDrops = new Set<() => void>();

const changed = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

/** The device's own world, or a test's: replaces the session too, since its custody is the world. */
export function setLockedWorld(next: LockedWorld): void {
  session?.relock();
  session = undefined;
  world = next;
  changed();
}

// What a platform's adapters bring (the core, the account, the device's custody): registered once at sign-in; until then the real build shows no Locked.
let host: LockHost | undefined;
// Whether the app has handed over a host at all since sign-in: until it has, a world of none means "not known yet", not "no Locked here" (./locked-face.ts).
let hostKnown = false;
let realFor: { chat: LockChat; host: LockHost; world: RealLockedWorld; unwatch: () => void } | undefined;

let hostRegistrations = 0;
let worldsMade = 0;

/** The device's host, or undefined when the app is letting it go (sign-out, a new session): until the next answer, custody is not known. */
export function registerLockHost(next: LockHost | undefined): void {
  host = next;
  hostKnown = next !== undefined;
  // a content-free count, so a later check can read whether the host registered
  if (next !== undefined) appLog.record("locked.world", { step: "host", count: (hostRegistrations += 1) });
  resolveWorld();
  changed();
}

/** The device answered that it has no way to guard Locked: nothing is missing, there is just no Locked here. */
export function noLockHost(): void {
  host = undefined;
  hostKnown = true;
  appLog.record("locked.world", { step: "none" });
  resolveWorld();
  changed();
}

// How many mounted views read the store: a read refused is asked again only while someone is looking (a card, the route), never on a timer with nobody there.
let watchers = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
const BACKOFF_MS = [2000, 4000, 8000] as const;
const BACKOFF_MAX_MS = 15_000;

function scheduleRetry(): void {
  if (retry !== undefined || realFor === undefined || watchers === 0) return;
  const current = realFor.world;
  const delay = BACKOFF_MS[current.failedReads() - 1] ?? BACKOFF_MAX_MS;
  retry = setTimeout(() => {
    retry = undefined;
    if (realFor?.world !== current || current.loaded()) return;
    current.ensureRead();
  }, delay);
}

function stopRetry(): void {
  if (retry !== undefined) clearTimeout(retry);
  retry = undefined;
}

// With no host there is no world to hear the connection, yet the face turns from "waiting" to "checking" when it opens: one subscription to the live chat says so.
let bare: { chat: LockChat; off: () => void } | undefined;
function watchBare(chat: LockChat | undefined): void {
  if (bare?.chat === chat) return;
  bare?.off();
  bare = undefined;
  if (chat === undefined) return;
  let took = chat.takesLocked;
  bare = {
    chat,
    off: chat.subscribe(() => {
      if (chat.takesLocked === took) return;
      took = chat.takesLocked;
      changed();
    }),
  };
}

const connectionTakes = (): boolean => liveChat()?.chat.takesLocked === true;

/** The real world follows the live connection: a new chat or host makes a new world (and drops the old one's secret); one that speaks no `drive_locked` has none. */
function resolveWorld(): void {
  if (MOCK) return;
  const chat = liveChat()?.chat;
  watchBare(host === undefined ? chat : undefined);
  if (chat === undefined || host === undefined) {
    if (realFor !== undefined) {
      realFor.unwatch();
      realFor.world.dispose();
      realFor = undefined;
      stopRetry();
      session?.relock();
      session = undefined;
      world = noWorld;
      queueMicrotask(changed);
    }
    return;
  }
  if (realFor?.chat === chat && realFor.host === host) {
    realFor.world.ensureRead();
    return;
  }
  realFor?.unwatch();
  realFor?.world.dispose();
  stopRetry();
  const next = new RealLockedWorld(chat, host);
  // the connection starting to take Locked (it opens after the world was made) is what the world waits for: nothing else tells the store, and no screen polls
  let took = chat.takesLocked;
  const unwatchChat = chat.subscribe(() => {
    if (chat.takesLocked === took) return;
    took = chat.takesLocked;
    if (took) next.ensureRead();
    changed();
  });
  const unwatchRefused = next.onRefused(scheduleRetry);
  realFor = {
    chat,
    host,
    world: next,
    unwatch: () => {
      unwatchChat();
      unwatchRefused();
    },
  };
  appLog.record("locked.world", { step: "made", count: (worldsMade += 1), takes: took });
  session?.relock();
  session = undefined;
  world = next;
  next.onChange(changed);
  // the key page locking closes Locked on screen too: the session drops what it rendered
  next.onClosed(() => session?.relock());
  next.ensureRead();
  queueMicrotask(changed);
}

if (!MOCK) subscribeLive(resolveWorld);

/** What Locked is right now, for the card, the Add menu, the set-up sheet and the route alike (./locked-face.ts). */
export const currentLockedFace = (): LockedFace => lockedFace(world, hostKnown, connectionTakes());

export const lockedWorld = (): LockedWorld => {
  resolveWorld();
  return world;
};

/** A screen that renders a locked item registers how it drops what it rendered; every relock calls it. */
export function onLockDrop(drop: () => void): () => void {
  renderDrops.add(drop);
  return () => renderDrops.delete(drop);
}

export function lockSession(): LockSession {
  resolveWorld();
  session ??= new LockSession(world, {
    now: Date.now,
    later: (run, ms) => {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
    changed,
    dropRenders: () => {
      for (const drop of [...renderDrops]) drop();
    },
  });
  return session;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * A view that is a new object whenever the store changes. The React Compiler keys a component's work on the identity of what it reads, and a world or session
 * that is one object for the life of the process (its answers move inside it) would leave every derived value of a mounted screen as it was at its first draw.
 */
function viewOf<T extends object>(target: T): T {
  return new Proxy(target, {
    get: (of, key) => {
      const member = Reflect.get(of, key, of);
      return typeof member === "function" ? member.bind(of) : member;
    },
  });
}

type LockedSnapshot = { version: number; source: LockedWorld; held: LockSession; face: LockedFace; world: LockedWorld; session: LockSession };
let snapshot: LockedSnapshot | undefined;

/** The same object until the store changes, as `useSyncExternalStore` needs. */
function lockedSnapshot(): LockedSnapshot {
  resolveWorld();
  const held = lockSession();
  const face = lockedFace(world, hostKnown, connectionTakes());
  if (snapshot?.version === version && snapshot.source === world && snapshot.held === held && snapshot.face === face) return snapshot;
  snapshot = { version, source: world, held, face, world: viewOf(world), session: viewOf(held) };
  return snapshot;
}

/**
 * The world and session, redrawn on every change. `view` is true while the Locked view is the one in front: leaving it closes Locked.
 * `base` is the same pair as objects that stay the same until the world or session is replaced: an effect or a timer that must not start over on a store change
 * (a read, a retry, an update) keys on `base`, never on `world` or `session`, which are new views each time.
 */
export function useLocked(view = false) {
  const { world: current, session: held, face, source, held: heldBase } = useSyncExternalStore(subscribe, lockedSnapshot, lockedSnapshot);
  useEffect(() => {
    watchers += 1;
    if (realFor?.world.failedReads()) scheduleRetry();
    return () => {
      watchers -= 1;
      if (watchers === 0) stopRetry();
    };
  }, []);
  useEffect(() => {
    if (!view) return;
    const sub = AppState.addEventListener("change", (state) => lockSession().appState(state));
    // the web has no `background`: a hidden page is the same thing (the tab, or the screen locking)
    const hidden = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") lockSession().appState("background");
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", hidden);
    return () => {
      sub.remove();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", hidden);
      lockSession().leave();
    };
  }, [view]);
  return { world: current, session: held, face, base: { world: source, session: heldBase } };
}

// The set-up sheet is asked for from the Add menu (anywhere in Drive) and from the card, and shown by one host.
let setupOpen = false;
export const askLockedSetup = (): void => {
  setupOpen = true;
  changed();
};
export const closeLockedSetup = (): void => {
  setupOpen = false;
  changed();
};
export const lockedSetupOpen = (): boolean => setupOpen;
