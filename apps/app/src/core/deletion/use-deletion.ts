// The hooks deleting the account goes through: its core for the signed-in session, which reads the deletion now and again while the app runs
// (so every device of the account shows a waiting one), and the deletion itself for a screen. The core signs, checks and erases; a screen only
// shows what these give, in `words.ts`'s words.
import { useMemo, useSyncExternalStore } from "react";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionRefusals } from "../auth/refusals.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { DeletionCore, type DeletionOutcome, type DeletionSnapshot } from "./deletion-core.ts";

export interface DeletionInput {
  readonly device: ThisDevice | undefined;
  /** The session's tokens, while the person is signed in and this device is on the account. */
  readonly sessions: SessionTokenSource | undefined;
  /** Signs the person out once the purge is done and this account's keys are erased here. */
  readonly onDeleted: () => void;
  /** The backend's refusals of the session's tokens, each of which reads the deletion at once. */
  readonly refusals?: SessionRefusals;
}

/** The deletion's core while the person is signed in, reading from the start; undefined where there is no backend. */
export function deletionCore(h: Hooks, { device, sessions, onDeleted, refusals }: DeletionInput): DeletionCore | undefined {
  const core = h.memo(() => {
    const source = sessions === undefined ? undefined : device?.deletion(() => sessions.backendToken(), onDeleted);
    return source === undefined ? undefined : new DeletionCore(refusals === undefined ? source : { ...source, refusals });
  }, [device, sessions, onDeleted, refusals]);
  h.effect(() => {
    core?.start();
    return () => core?.dispose();
  }, [core]);
  return core;
}

export const useDeletionCore = (...rest: Rest<typeof deletionCore>): ReturnType<typeof deletionCore> => deletionCore(reactHooks, ...rest);

export interface DeletionState {
  readonly snapshot: DeletionSnapshot;
  /** `first` runs once the person's check passed and before the request goes (./deletion-core.ts). */
  ask(first?: () => Promise<boolean>): Promise<DeletionOutcome>;
  cancel(): Promise<DeletionOutcome>;
  refresh(): Promise<void>;
}

const NO_STORE = (): (() => void) => () => undefined;
const UNKNOWN: DeletionSnapshot = Object.freeze({ status: "unknown" });
const UNAVAILABLE: DeletionOutcome = Object.freeze({ ok: false, problem: "unavailable_here" });

/** The account's deletion, re-rendered when it changes, with what a screen can do about it. */
export function useDeletion(core: DeletionCore | undefined): DeletionState {
  const snapshot = useSyncExternalStore(core?.subscribe ?? NO_STORE, core?.getSnapshot ?? (() => UNKNOWN), core?.getSnapshot ?? (() => UNKNOWN));
  return useMemo(
    () => ({
      snapshot,
      ask: (first) => core?.ask(first) ?? Promise.resolve(UNAVAILABLE),
      cancel: () => core?.cancel() ?? Promise.resolve(UNAVAILABLE),
      refresh: () => core?.refresh() ?? Promise.resolve(),
    }),
    [snapshot, core],
  );
}
