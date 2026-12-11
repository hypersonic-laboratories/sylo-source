// The hooks a screen that shows the Unlock Log uses: the log's core for the signed-in session, and the log itself, read while the screen is
// mounted. The core reads, checks and opens; a screen only shows what these give (features/unlock-log is the one in Settings).
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { ChatStore } from "../chat/store.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { UnlockLogCore, type UnlockLogSnapshot } from "./unlock-log-core.ts";

export interface UnlockLogInput {
  /** The chat's connection, once there is one: the receipt chain's head and the routines' titles come from it. */
  readonly chat: ChatStore | undefined;
  readonly device: ThisDevice | undefined;
  /** The session's tokens: the backend token reads the log. */
  readonly sessions: SessionTokenSource | undefined;
}

/** The log's core while the person is signed in, or undefined where it can't be read here (no backend). */
export function unlockLogCore(h: Hooks, { chat, device, sessions }: UnlockLogInput): UnlockLogCore | undefined {
  // A new core starts unread. The chat store is replaced only at a sign-in or out, a join or the phone check (going to the background and
  // reconnecting keep it), and the session's tokens with the credential, so a core is made anew only there, where its account may change.
  const core = h.memo(() => {
    const source = sessions === undefined ? undefined : device?.unlockLog(() => sessions.backendToken(), chat);
    return source === undefined ? undefined : new UnlockLogCore(source);
  }, [chat, device, sessions]);
  h.effect(() => (core === undefined ? undefined : () => core.dispose()), [core]);
  return core;
}

export const useUnlockLogCore = (...rest: Rest<typeof unlockLogCore>): ReturnType<typeof unlockLogCore> => unlockLogCore(reactHooks, ...rest);

export interface UnlockLogState extends UnlockLogSnapshot {
  /** Reads what is new now, as pulling the list down does. Settles, never rejecting, once that read is done; the snapshot says how it went. */
  refresh(): Promise<void>;
  /** Sets aside on this device the pins of the key a fork names (`checks.chain.fork.pin.key`), as the person asked, and reads again. */
  setAside(key: string): Promise<boolean>;
}

const NO_STORE = (): (() => void) => () => undefined;
const UNAVAILABLE: UnlockLogSnapshot = Object.freeze({
  status: "unavailable",
  entries: [],
  checks: { releases: { state: "unknown", restarts: [] } },
} satisfies UnlockLogSnapshot);

/** The Unlock Log, read while the calling screen is mounted and again every half minute, re-rendered when it changes. */
export function useUnlockLog(core: UnlockLogCore | undefined): UnlockLogState {
  const snapshot = () => core?.getSnapshot() ?? UNAVAILABLE;
  const state = useSyncExternalStore(core?.subscribe ?? NO_STORE, snapshot, snapshot);
  useEffect(() => core?.watch(), [core]);
  return useMemo(
    () => ({ ...state, refresh: () => core?.refresh() ?? Promise.resolve(), setAside: (key: string) => core?.setAside(key) ?? Promise.resolve(false) }),
    [state, core],
  );
}
