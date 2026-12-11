// This device's key custody as the app last saw it, for a developer screen to read without a debugger: where its keys are, what an approval
// asks for, and how the last try at moving a phone's old software keys into its secure hardware went this launch. Content-free throughout.
import { appLog } from "../diagnostics/app-log.ts";
import type { Custody } from "./app-device.ts";

/** The last try at moving this phone's keys this launch: when, the tries so far, and whether it moved or the failure's content-free code. */
export type LastMove = { readonly at: number; readonly tries: number } & ({ readonly ok: true } | { readonly ok: false; readonly failure: string });

export interface CustodyState {
  readonly custody: Custody;
  /** Absent until the app tries a move: on a device that never had to move, or before the backend was reached. */
  readonly lastMove?: LastMove;
}

let seen: CustodyState | undefined;

/** This device's custody and last move as the app last saw them; undefined before it opened the device, or where the core can't run. */
export function deviceCustodyState(): CustodyState | undefined {
  return seen;
}

/** The key a presence signature asks with first now, for the app's log of signatures: the custody's `approvals`. */
export function presenceRole(): Custody["approvals"] | undefined {
  return seen?.custody.approvals;
}

/** What the app's current device says now (current-device.ts). The app's own log keeps each change of custody, and each try at a move. */
export function seeCustody(state: CustodyState): void {
  const before = seen;
  seen = state;
  const { custody, lastMove } = state;
  if (before === undefined || custodyKey(before.custody) !== custodyKey(custody)) {
    const level = custody.keys.kind === "platform" ? (custody.keys.level ?? "unknown") : "dev";
    appLog.record("keys.custody", { keys: custody.keys.kind, level, approvals: custody.approvals, movable: custody.movable });
  }
  if (lastMove !== undefined && (before?.lastMove?.at !== lastMove.at || before.lastMove.tries !== lastMove.tries)) {
    appLog.record("keys.move", { tries: lastMove.tries, outcome: lastMove.ok ? "moved" : lastMove.failure });
  }
}

function custodyKey(custody: Custody): string {
  const level = custody.keys.kind === "platform" ? (custody.keys.level ?? "unknown") : "dev";
  return [custody.keys.kind, level, custody.approvals, custody.movable].join(" ");
}
