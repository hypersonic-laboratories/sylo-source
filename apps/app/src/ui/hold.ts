/**
 * The hold's rules, apart from its drawing (./HoldToForget draws them): what a press, a let-go, a full fill or a screen reader's activate
 * does in each phase, and the numbers the fill runs on. Plain functions, tested without a screen (./hold.test.ts).
 *
 *   rest ──press──▶ holding ──filled──▶ done            the fill runs HOLD_FORGET_MS; full is the act
 *     ▲               │
 *     └────release────┘ (a soft rewind)
 *   rest ──activate──▶ asking ──confirm──▶ done          a screen reader's path: the same act, asked first
 *                        └────keep────▶ rest
 *   done ──ignored──▶ rest                               the act counted for nothing (the list moved under it): hold it again
 */

/** How long the hold takes to say yes. */
export const HOLD_FORGET_MS = 1200;

/** Light ticks while holding: one at each quarter (25, 50 and 75%); the act itself has its own, heavier one. */
export const HOLD_TICKS = 4;

export type HoldPhase = "rest" | "holding" | "asking" | "done";
export type HoldEvent = "press" | "release" | "filled" | "activate" | "confirm" | "keep" | "ignored";
/** What the control does on the way into the new phase. */
export type HoldEffect = "fill" | "rewind" | "commit" | "ask" | "none";

export function holdNext(phase: HoldPhase, event: HoldEvent, disabled = false): { phase: HoldPhase; effect: HoldEffect } {
  const stay = { phase, effect: "none" as const };
  switch (phase) {
    case "rest":
      if (disabled) return stay;
      if (event === "press") return { phase: "holding", effect: "fill" };
      if (event === "activate") return { phase: "asking", effect: "ask" };
      return stay;
    case "holding":
      if (event === "release") return { phase: "rest", effect: "rewind" };
      if (event === "filled") return { phase: "done", effect: "commit" };
      // a press that went unavailable under the finger lets go of it
      if (disabled) return { phase: "rest", effect: "rewind" };
      return stay;
    case "asking":
      if (event === "confirm" && !disabled) return { phase: "done", effect: "commit" };
      if (event === "keep" || event === "confirm") return { phase: "rest", effect: "none" };
      return stay;
    case "done":
      if (event === "ignored") return { phase: "rest", effect: "rewind" };
      return stay;
  }
}

/** The rest of the fill from where a quick re-press caught it (linear: it's a clock). */
export function fillLeftMs(progress: number, total = HOLD_FORGET_MS): number {
  return Math.round(total * (1 - clamp01(progress)));
}

/** A press let go before the first quarter's tick (HOLD_TICKS) was a tap, made as a button's would be: the hold says to keep holding. */
export function isTap(progress: number, ticks = HOLD_TICKS): boolean {
  return clamp01(progress) < 1 / ticks;
}

/** Let go early: the fill drains back, quicker the less there is of it, never a snap. */
export function rewindMs(progress: number): number {
  return Math.round(160 + 340 * clamp01(progress));
}

/** How many of `ticks` (HOLD_TICKS) the fill passed going from `from` to `to` (none on the way back). A worklet: no default reaches it. */
export function ticksPassed(from: number, to: number, ticks: number): number {
  "worklet";
  if (to <= from) return 0;
  // which quarter each side is in (self-contained: a worklet's nested helpers don't reach the UI thread)
  const a = Math.min(ticks - 1, Math.floor(Math.max(0, from) * ticks + 1e-9));
  const b = Math.min(ticks - 1, Math.floor(Math.min(1, to) * ticks + 1e-9));
  return Math.max(0, b - a);
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}
