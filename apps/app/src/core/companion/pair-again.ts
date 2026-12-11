// When a browser's companion can no longer reach a Sylo on the person's computer and only a new login mends it (client protocol, rules 946,
// 967 and 968; crypto objects rule 285): the browser holds no key and reads where the Sylo lives from the head its transfer pinned, so when
// that pin can't be kept, nothing on this browser can find the way again. The chat says so in one line, with the way back in under it.
//
//   pairsAgain({ isCompanion: true, problem: { kind: "home_only" } })   // true: pinned to a computer, and a Sylo answered in the clear
//
// Those are: a login whose transfer carried no pin, meeting a relay (`not_pinned`); a pin naming a computer, meeting a Sylo in the cloud
// that couldn't show newer heads (`home_only`); a chain the server gave that doesn't keep the pin (`chain`); and a grant the computer
// refused, as one cancelled from another device (`refused`). A full device mends each of these from its own chain and is never told this.
import { t } from "@lingui/core/macro";
import type { HomeProblem } from "../home/transport.ts";

/** The line, and the way back in under it: the start, where this browser shows a new code for a phone or the desktop app to approve. */
export const PAIR_AGAIN = {
  get line() {
    return t`This browser can't reach your Sylo now.`;
  },
  get action() {
    return t`Sign in again`;
  },
};

const MENDED_BY_A_NEW_LOGIN: ReadonlySet<HomeProblem["kind"]> = new Set(["not_pinned", "home_only", "chain", "refused"]);

/** Whether this chat is a companion's that only a new login can bring back to its Sylo. */
export function pairsAgain(input: { readonly isCompanion: boolean; readonly problem: HomeProblem | undefined }): boolean {
  return input.isCompanion && input.problem !== undefined && MENDED_BY_A_NEW_LOGIN.has(input.problem.kind);
}
