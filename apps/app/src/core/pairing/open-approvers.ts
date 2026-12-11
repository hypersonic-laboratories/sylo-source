// The approving screens that are open right now, so a code the Sylo extension handed to this app by itself never opens a second sheet over
// one that is up (core/desktop/join-poll.ts asks before it takes a code). Memory only: each approving hook (use-pairing.ts) lists itself while
// it is mounted and takes itself off when it goes.
import type { ApproveStep } from "./approver.ts";

export interface OpenApprover {
  /** Where this screen's pairing stands now. */
  step(): ApproveStep;
  /** The person has typed part of a code here: the screen is theirs until they finish or leave. */
  isTyping?(): boolean;
  /** Goes on with the code handed over (handoff.ts), as the side that types it. */
  takeHanded(): void;
}

/** A pairing is under way, or a sheet is up for the person to decide: a new code waits until it is over. */
const UNDER_WAY: ReadonlySet<ApproveStep> = new Set(["starting", "showing", "finding", "waiting", "asking", "approving", "adding"]);

const open = new Set<OpenApprover>();

/** Lists `screen` while it is open; the returned function takes it off. */
export function trackApprover(screen: OpenApprover): () => void {
  open.add(screen);
  return () => void open.delete(screen);
}

/**
 * Where a code that just came is to go: `busy` when some screen has a pairing under way (it waits, and no second sheet opens), `screen` with
 * the approving screen already open and idle, or `none` when no approving screen is open and the app opens one.
 */
export function placeForCode(): { readonly place: "busy" | "none" } | { readonly place: "screen"; readonly screen: OpenApprover } {
  const screens = [...open];
  if (screens.some((screen) => UNDER_WAY.has(screen.step()) || screen.isTyping?.() === true)) {
    return { place: "busy" };
  }
  const last = screens.at(-1);
  return last === undefined ? { place: "none" } : { place: "screen", screen: last };
}
