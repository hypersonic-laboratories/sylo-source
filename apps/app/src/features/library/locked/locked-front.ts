/**
 * What the Locked view does the moment it comes to the front: a tap on the Locked card is the person asking to open it, so the device's check (or, where the device has
 * none, the password) is asked at once and nothing is drawn between. A touch still opens nothing by itself: only a passed check or the right password does (spec 2.3.3).
 */
import type { LockPhase, LockWhy } from "./lock-session";
import type { LockedFace } from "./locked-face";

export type FrontMove =
  /** The record or the connection is not here yet: draw nothing, ask when it is. */
  | "wait"
  /** Ask the device's own check now. */
  | "check"
  /** This device has no check: ask for the password now. */
  | "password"
  /** Nothing to ask (open already, set-up, a reason to say): the view draws as it is. */
  | "stay";

export function frontMove(input: { face: LockedFace; phase: LockPhase; hasCheck: boolean; hasPassword: boolean; asked: boolean }): FrontMove {
  if (input.asked || input.phase !== "closed") return "stay";
  if (input.face === "starting" || input.face === "checking" || input.face === "waiting") return "wait";
  if (input.face !== "closed") return "stay";
  if (input.hasCheck) return "check";
  return input.hasPassword ? "password" : "stay";
}

/** The person closed the check without choosing anything: they go back to where they were, not to a screen about it. */
export const leavesAfter = (why: LockWhy | null): boolean => why === "cancelled";
