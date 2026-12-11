/**
 * Move here on a session another program of Sylo runs (capability `remote_move`): the computer ends what runs there and restarts the session here under its own id
 * (`now`), or queues the move for when it lists idle (`when_idle`), or lets a queued one go (`cancel`). What the sheet and the thread need of it is here and not in the
 * connection's store: which sessions have a move queued, and the computer's refusal to say in the thread. The session itself is the sessions store's row, and the
 * list the computer pushes shows the move having happened.
 */
import { create } from "zustand";

import type { Session } from "../model";
import type { Outcome } from "../source";
import { useCode } from "../store";

export type MoveMode = "now" | "when_idle" | "cancel";

interface MovesState {
  /** Sessions whose move waits for the run to end (shown as "Waiting for them to finish"). */
  readonly queued: Readonly<Record<string, true>>;
  /** The computer's refusal of a move, told in the session's thread. */
  readonly problem: Readonly<Record<string, { code: string; detail?: string | undefined; continued?: undefined }>>;
}

export const useMoves = create<MovesState>(() => ({ queued: {}, problem: {} }));

/** Whether the connection can move a session here now (the capability, not a version). */
export const takesMove = (): boolean => useCode.getState().source?.takesMove?.() === true;

/** Asks the computer to move `session` here. Undefined: nothing was asked (no capability, or the session has no id yet). */
export async function moveHere(session: Pick<Session, "key" | "session" | "hostId" | "run">, mode: MoveMode): Promise<Outcome | undefined> {
  const source = useCode.getState().source;
  if (!source?.move || source.takesMove?.() !== true || session.session === undefined) return undefined;
  const outcome = await source.move(session as Session, mode);
  // a connection swapped meanwhile is not the one that was asked: its answer says nothing of the session now
  if (useCode.getState().source !== source) return outcome;
  const { key } = session;
  if (outcome.ok) {
    useMoves.setState((s) => {
      const { [key]: _queued, ...queued } = s.queued;
      const { [key]: _problem, ...problem } = s.problem;
      return { queued: mode === "when_idle" ? { ...queued, [key]: true as const } : queued, problem };
    });
  } else {
    useMoves.setState((s) => ({ problem: { ...s.problem, [key]: { code: outcome.code, detail: outcome.detail } } }));
  }
  void source.refresh();
  return outcome;
}

export function resetMoves(): void {
  useMoves.setState({ queued: {}, problem: {} });
}
