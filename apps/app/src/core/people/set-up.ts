// Finishing the account's set-up for People when the person asks for something that needs it. The account's first line statement and card
// are published by a look that runs as the chat connects (core/device/current-device.ts) and waits minutes, or a day after a dismissed
// check, before the next. A person who taps Invite or Join is not kept waiting for it: the look runs then, and what still stops it is
// said as what they can do about it.
import { appLog } from "../diagnostics/app-log.ts";
import type { LinksContext } from "./link-context.ts";
import type { Published } from "./own-line.ts";

/**
 * Why the set-up couldn't finish: `old_devices`, another full device of the account runs a Sylo that doesn't know People yet; `old_app`,
 * this one does; `other_phone`, the account trusts a key another of its devices holds to sign for it; `not_confirmed`, the check it needs was
 * dismissed or failed; `set_up_broken`, the account's record doesn't pass and trying again changes nothing; `offline`; `line_required`,
 * anything that may pass by itself.
 */
export type SetUpProblem = "old_devices" | "old_app" | "other_phone" | "not_confirmed" | "set_up_broken" | "offline" | "line_required";

const PROBLEMS: Readonly<Record<string, SetUpProblem>> = {
  cores: "old_devices",
  unavailable_here: "old_app",
  no_signer: "other_phone",
  cancelled: "not_confirmed",
  failed: "not_confirmed",
  // the key stopped opening, as after a new face or fingerprint: no check will bring it back
  invalidated: "set_up_broken",
  network: "offline",
};

export function setUpProblem(looked: Published | undefined): SetUpProblem {
  if (looked?.state === "broken") {
    return "set_up_broken";
  }
  return looked?.state === "waiting" ? (PROBLEMS[looked.why] ?? "line_required") : "line_required";
}

/** Runs the set-up and gives why it isn't finished, noted in this device's own log by its code; undefined once it is. */
export async function finishSetUp(ctx: LinksContext): Promise<SetUpProblem | undefined> {
  const looked = await ctx.setUp?.().catch(() => undefined);
  if (looked?.state === "published") {
    return undefined;
  }
  appLog.record("people.links", { outcome: "refused", step: "set_up", code: looked?.why ?? "none" });
  return setUpProblem(looked);
}

/**
 * This account's first id, with the set-up run first where there is none yet, and what that run left undone; or why there is still none.
 * `ran` says the set-up ran, so a caller that finds the card missing doesn't run it a second time.
 */
export async function firstIdOrSetUp(
  ctx: LinksContext,
  account: Uint8Array,
): Promise<{ readonly first: Uint8Array; readonly ran: boolean; readonly left?: SetUpProblem } | { readonly problem: SetUpProblem }> {
  const read = () => ctx.firstId(account).catch(() => undefined);
  const held = await read();
  if (held !== undefined) {
    return { first: held, ran: false };
  }
  const left = await finishSetUp(ctx);
  const made = await read();
  if (made === undefined) {
    return { problem: left ?? "line_required" };
  }
  return { first: made, ran: true, ...(left === undefined ? {} : { left }) };
}
