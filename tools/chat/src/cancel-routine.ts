// `--cancel-routine`: the routines a run's approver signed are cancelled when the run ends, whatever way it ends, so a bench run on a dev
// backend leaves none running. Only the ids this run signed are named; nothing else of the person's is touched.
import type { Approver } from "./approver.ts";

/** What a cancel run needs: the approver that signed, where the edge's cancel route is, and where to say how it went. */
export interface CancelRun {
  readonly approver: Approver | undefined;
  /** The edge's http or https origin, where its cancel route takes the statement. */
  readonly edge: string;
  readonly say: (lines: readonly string[]) => void;
}

/** Cancels each routine the approver signed and says how each went: whether every one was recorded. */
export async function cancelSigned(run: CancelRun): Promise<boolean> {
  if (run.approver === undefined) {
    return true;
  }
  const cancelled = await run.approver.cancelSigned(run.edge);
  run.say(
    cancelled.map((one) => (one.recorded ? `· cancelled routine ${one.routine}` : `! routine ${one.routine} was not cancelled (${one.detail ?? "no answer"})`)),
  );
  return cancelled.every((one) => one.recorded);
}

/** Runs `work`, then cancels what it signed: after a normal end and after a throw alike. The work's own result stands unless a cancel was not recorded. */
export async function thenCancel(run: CancelRun, work: () => Promise<number>, failed: number): Promise<number> {
  let code: number;
  try {
    code = await work();
  } catch (error) {
    await cancelSigned(run);
    throw error;
  }
  return (await cancelSigned(run)) ? code : failed;
}

/** What delivers a signal: the process, or a stand-in in a test. */
export interface Signals {
  once(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  off(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

/** Has `stop` called on the first Ctrl-C or SIGTERM, so the run ends by its own exit path and the cancel runs. Returns what takes the listeners off. */
export function stopOnSignal(stop: () => void, signals: Signals = process): () => void {
  const names = ["SIGINT", "SIGTERM"] as const;
  for (const name of names) {
    signals.once(name, stop);
  }
  return () => {
    for (const name of names) {
      signals.off(name, stop);
    }
  };
}
