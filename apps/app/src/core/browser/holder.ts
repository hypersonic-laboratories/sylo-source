/**
 * Whose hold a held browser task is, from this screen's side: the one place the app decides it. The run names the screen that holds it (`heldBy`, capability `screen_holds`),
 * so the answer is the same after a reload and once the holding view has ended, and no screen says "You have control" of a task another screen holds.
 */
import { t } from "@lingui/core/macro";
import { thisScreen } from "./screen.ts";

/**
 * `none`: the run is not held. `mine` / `other`: it is held by this screen / by another. `unknown`: it is held and does not say by whom (a hold made before the run named its
 * holder, or an edge that does not speak `screen_holds`).
 */
export type Holder = "none" | "mine" | "other" | "unknown";

/** What a list or a tile says of a task the person holds from another screen (where it says "You have control" for one this screen holds): Take control moves the hold here. */
export function heldElsewhereWord(): string {
  return t`Held on another screen`;
}

/** The takeover's line as the person reads it. */
export function heldElsewhereText(): string {
  return t`Held on another screen.`;
}

export function holderOf(
  run: { readonly control?: "person" | undefined; readonly heldBy?: string | undefined } | undefined,
  screen: string = thisScreen(),
): Holder {
  if (run?.control !== "person") {
    return "none";
  }
  if (run.heldBy === undefined) {
    return "unknown";
  }
  return run.heldBy === screen ? "mine" : "other";
}

/** `holderOf` for a task as this device keeps it (`BrowserTask.control`, which carries the holder's screen as `by`). */
export function holderOfHold(control: { readonly by?: string | undefined } | null | undefined, screen: string = thisScreen()): Holder {
  return control === undefined || control === null ? "none" : holderOf({ control: "person", heldBy: control.by }, screen);
}
