// The hooks the device list goes through (backend API spec, rules 138 to 140; client protocol, rules 256 to 258): its core for the
// signed-in session, which reads the list as the app starts and each time it comes back to the foreground, and the list itself for a screen.
// The core signs, checks and sends; a screen shows what these give and calls what they offer, in words.ts's words, and decides nothing.
//
//   const devices = useDevices(useSession((s) => s.devices));
//
// What it gives:
// - `state`: `loading`, `ready`, `unavailable` (this device isn't on the signed-in account, or there is no backend) or `removed` (another
//   of the person's devices removed this one: `removed.at`, and `removed.isErased` once its keys are gone).
// - `devices`: every full device on the account, this one first (`isThis`), then the most recently used. Each has `id`, `name` (its
//   record's label, which is the device's own word for itself, or what it runs on), `label`, `platform`, `lastUse`, `place` (`country`,
//   `region`, `city`: where our servers saw it join; `placeWords(place)` says it), `added` and `addedBy` for one that joined by a
//   pairing, `isDev`, `canRemove` and `isRemoving`.
// - `logins`: every web login of the last 30 days, the ones still on first. Each has `grant`, `name`, `label`, `place`, `by` (the device
//   that approved it), `at`, `exp`, `lastUse`, `isOpen` (only while your Sylo lists them live), `ended` (`at` and `how`: `cancelled`,
//   `removed`, `expired` or `signed-out`), `canEnd` and `isEnding`.
// - `notices`: each device added and each browser logged in since this device last showed the list (rule 139), with `kind`, `id`,
//   `name`, `place`, `at`, and `canEnd` for a login. The device list marks each one "New" on its own row; `seen(id)` once the person saw it.
// - `problem`: `{ code, line }`, why the last read, removal or ending didn't go (or that a removal is still being confirmed, `pending`, or
//   couldn't finish, `unfinished`), until the next.
// - `refresh()`; `rename({ kind, id }, text)` (every entry's `canRename`: its sealed record's label is written again; a grant is never touched); `remove(id)`, after which the phone asks for Face ID, a fingerprint or the passcode with `REMOVAL_PROMPT`'s words;
//   `end(grant)`, through the web companion's core where this build has it (`canEnd` says); `eraseRemoved()`, on a removed device only,
//   once the person says so (`REMOVED_WORDS`).

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionRefusals } from "../auth/refusals.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { Endpoints } from "../config/endpoints.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { deviceLabel } from "../pairing/label.ts";
import type { LockedOut, LockOutChoice } from "../rotation/lock-out.ts";
import type { LockOutStanding } from "../rotation/standing.ts";
import { DevicesCore, type DevicesSnapshot, type DevicesSource, type RenameResult, type RenameTarget } from "./devices-core.ts";
import { renameLine } from "./words.ts";

export interface DevicesInput {
  readonly device: ThisDevice | undefined;
  readonly endpoints: Endpoints | undefined;
  /** The session's tokens, while the person is signed in. */
  readonly sessions: SessionTokenSource | undefined;
  /** The backend's refusals of the session's tokens, each a cue to look for this device's removal. */
  readonly refusals?: SessionRefusals;
  /** "End it" for a web login, from the web companion's core, where this build has it. */
  readonly endLogin?: DevicesSource["endLogin"];
  /** Told of every login that ended: the sealed views stop offering a computer whose grant did. */
  readonly onLoginEnded?: DevicesSource["onLoginEnded"];
  /** Told once a removed device's keys are erased: the person is signed out. */
  readonly onErased?: () => void;
  /** Told once when this device is known to be removed: what the cache kept of the account is wiped. */
  readonly onRemoved?: () => void;
  /** Told when a rotation signed this device out and its keys are about to go: the desktop app lets its host's link go. */
  readonly onLockedOut?: () => void | Promise<void>;
  /** On a desktop, the app's own native code that signs the head bringing the Sylo back without its computer (devices-core.ts). */
  readonly nativeDrop?: DevicesSource["nativeDrop"];
  /** On a desktop, whether the agent running there says its keeper follows a rotation made on this computer (devices-core.ts). */
  readonly homeFollows?: DevicesSource["homeFollows"];
  /** Told once this device's own "Remove and lock out" is stored: the chat signs its next session at once, naming the new head. */
  readonly onRotated?: () => void;
}

/** How long after a read the app's return to the foreground reads again. */
const AGAIN_MS = 30_000;

/** `values` without the ones that are undefined: a source leaves a seam out rather than hold it undefined. */
function present<T extends Record<string, unknown>>(values: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  // the filter is what makes the cast true: no key is left holding undefined
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** The device list's core while the person is signed in, reading from the start; undefined where there is no backend. */
export function devicesCore(
  h: Hooks,
  { device, endpoints, sessions, refusals, endLogin, onLoginEnded, onErased, onRemoved, onLockedOut, nativeDrop, homeFollows, onRotated }: DevicesInput,
): DevicesCore | undefined {
  const core = h.memo(() => {
    const source = sessions === undefined || endpoints === undefined ? undefined : device?.devices(() => sessions.backendToken(), endpoints.edgeOrigin);
    return source === undefined
      ? undefined
      : new DevicesCore({
          ...source,
          label: deviceLabel,
          ...present({ refusals, endLogin, onLoginEnded, onErased, onRemoved, onLockedOut, nativeDrop, homeFollows, onRotated }),
        });
  }, [device, endpoints, sessions, refusals, endLogin, onLoginEnded, onErased, onRemoved, onLockedOut, nativeDrop, homeFollows, onRotated]);
  h.effect(() => {
    if (core === undefined) {
      return;
    }
    void core.start();
    const watch = AppState.addEventListener("change", (state) => {
      const readAt = core.getSnapshot().readAt ?? 0;
      if (state === "active" && Date.now() - readAt >= AGAIN_MS) {
        void core.refresh();
      }
    });
    return () => {
      watch.remove();
      core.dispose();
    };
  }, [core]);
  return core;
}

export const useDevicesCore = (...rest: Rest<typeof devicesCore>): ReturnType<typeof devicesCore> => devicesCore(reactHooks, ...rest);

/** How often a page of the device list reads it again while it is open: a removal or an ending on another device shows within this. */
const OPEN_READ_MS = 8000;

/**
 * Keeps the list fresh while a page of it is open: read as the page opens, every few seconds while the app is in front, and as it comes back to
 * the front. Your Sylo's live list and its removal frames (client protocol, rules 256 and 258) are quicker; this is for when none came.
 */
export function useFreshDevices(core: DevicesCore | undefined): void {
  useEffect(() => {
    if (core === undefined) {
      return;
    }
    const read = (): void => {
      if (AppState.currentState === "active") {
        void core.refresh();
      }
    };
    read();
    const timer = setInterval(read, OPEN_READ_MS);
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        read();
      }
    });
    return () => {
      clearInterval(timer);
      watch.remove();
    };
  }, [core]);
}

export interface DevicesState extends DevicesSnapshot {
  refresh(): void;
  /** True when the device is removed (or its removal is kept to be sent); false when nothing was. */
  remove(id: string): Promise<boolean>;
  end(grant: string): void;
  /** Ends each login, one after the other: the first that fails is said as the list's problem, and none that ended is undone. */
  endAll(grants: readonly string[]): void;
  seen(id: string): void;
  eraseRemoved(): void;
  /** Whether "Remove and lock out" can be done from this device, and who confirms it (core/rotation/standing.ts). */
  lockOutStanding(): Promise<LockOutStanding>;
  /** "Remove and lock out": a new root key for the account, this device kept, every other device and browser removed (core/rotation/lock-out.ts). */
  lockOut(choice: LockOutChoice): Promise<LockedOut>;
  /** Puts away what the list says after this device's rotation. */
  dismissRotated(): void;
  /** The person has the new recovery words a rotation made: they leave memory. */
  seenWords(): void;
  /** Gives a device or a login a new name: its sealed record again, nothing signed (devices-core.ts `rename`). */
  rename(target: RenameTarget, text: string): Promise<RenameResult>;
  /** Takes a browser's chats back, the browser kept on the account (devices-core.ts `takeChatsBack`): true once done. */
  takeChatsBack?(id: string): Promise<boolean>;
}

const NO_STORE = (): (() => void) => () => undefined;
const UNAVAILABLE: DevicesSnapshot = Object.freeze({ state: "unavailable", devices: [], logins: [], notices: [] });

/** The device list, re-rendered when it changes, with what a screen can do about it. */
export function useDevices(core: DevicesCore | undefined): DevicesState {
  const read = core?.getSnapshot ?? (() => UNAVAILABLE);
  const snapshot = useSyncExternalStore(core?.subscribe ?? NO_STORE, read, read);
  return useMemo(
    () => ({
      ...snapshot,
      refresh: () => void core?.refresh(),
      remove: (id) => core?.remove(id) ?? Promise.resolve(false),
      end: (grant) => void core?.end(grant),
      endAll: (grants) => void core?.endAll(grants),
      seen: (id) => core?.seen(id),
      eraseRemoved: () => void core?.eraseRemoved(),
      lockOutStanding: () => core?.lockOutStanding() ?? Promise.resolve({ can: false, why: "unavailable" }),
      lockOut: (choice) => core?.lockOut(choice) ?? Promise.resolve({ ok: false, code: "unavailable_here" }),
      dismissRotated: () => void core?.dismissRotated(),
      seenWords: () => void core?.seenWords(),
      rename: (target, text) => core?.rename(target, text) ?? Promise.resolve({ ok: false, code: "unavailable_here", line: renameLine("unavailable_here") }),
      takeChatsBack: (id) => core?.takeChatsBack(id) ?? Promise.resolve(false),
    }),
    [snapshot, core],
  );
}
