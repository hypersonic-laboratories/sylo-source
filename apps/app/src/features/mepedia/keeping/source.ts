/**
 * Where "What Sylo keeps" gets what it shows: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: the person's one setting, as their Sylo keeps it, read and changed over the chat's connection
 *            (./live). It is the same on every device, and it is what their Sylo is held to when it writes a note.
 *   sample   the sample-data build: the choices the sample chat follows, kept on the device (./sample)
 *
 * The screen reads a `KeepingState` and calls a `KeepingDoes`; it never asks which one it was handed (../noted/use-noted picks).
 *
 * What is drawn is `shown`: the setting, as an object the source made. Every change is asked for with the `shown` the control was
 * drawn from, never a setting read afresh as the person presses, so a source can tell a press made on a setting that has moved on
 * since from one made on the setting it holds. Nothing here answers at once: a change shows as on its way (`doing`), then the
 * setting reads as the source's keeper answered it, or `failed` says why not.
 */
import type { KeepingProblem, KeepingSetting } from "@sylo/protocol/client/keeping";

/**
 * How the read of the setting stands. `shown` is the keeper's own only with `ready`; with any other status it is what was last read,
 * or (`unavailable`) what setting it again would write, and nothing can be changed but that.
 *
 * - `loading`: no setting has been read yet, and one is on its way
 * - `ready`: the setting is as your Sylo keeps it now
 * - `checking`: a connection is coming back, or its setting hasn't come yet: what was last read shows meanwhile
 * - `offline`: this device isn't connected
 * - `locked`: your Sylo is sealed and holds no keys, so it has sent no setting
 * - `older`: the Sylo reached speaks a version from before the setting: there is none there, and nothing here is in force
 * - `silent`: connected, and the setting never came
 * - `unavailable`: your Sylo can't read the setting it keeps. It adds no notes until a device sets it again
 */
export type KeepingStatus = "loading" | "ready" | "checking" | "offline" | "locked" | "older" | "silent" | "unavailable";

/** The setting as drawn. The object is the source's: it is handed back with each change, and names the setting that change was made from. */
export type KeepingShown = {
  readonly setting: KeepingSetting;
  /** When it was last set, where the keeper says; absent for one never set. */
  readonly at?: number;
  /**
   * With `unavailable`: what `setting` is, which is what setting it again writes. `last`: the setting this device last read, exactly:
   * the record broke at the very version it read, so nothing happened in between that this device didn't see. `older`: the record
   * that broke is of another version than the one read here, so the setting may have been changed since: the topics and `say` as
   * last read, with `remember` off. `fresh`: none was read here, so it is the one setting it again starts over with.
   */
  readonly anew?: "last" | "older" | "fresh";
};

/** One thing the person asks: a switch, a topic to leave out (as typed), one to leave out no longer (as kept), or the setting written anew. */
export type KeepingChange =
  | { readonly kind: "remember"; readonly on: boolean }
  | { readonly kind: "say"; readonly on: boolean }
  | { readonly kind: "leave"; readonly topic: string }
  | { readonly kind: "allow"; readonly topic: string }
  | { readonly kind: "again" };

/**
 * Why a change wasn't made.
 *
 * - a `KeepingProblem`: the topic can't be kept as written, or the list has no room for it. Nothing was sent
 * - `offline`: nothing was sent, and nothing changed
 * - `busy`: your Sylo turned it down for now, and nothing changed
 * - `changed`: the setting isn't the one the change was made from: another device changed it first. Nothing was done, and the
 *   setting shows as it is
 * - `unknown`: it was sent and never answered: the setting says what became of it, once it is read again
 * - `refused`: your Sylo turned it down and gave no reason this app knows
 */
export type KeepingWhy = KeepingProblem | "offline" | "busy" | "changed" | "reread" | "unknown" | "refused";

/** Why a change on its way hasn't landed yet: it is still kept, and still goes. */
export type KeepingHeld = "offline" | "locked" | "slow";

/**
 * The last thing that happened, to say once (a screen reader, a toast): `seq` goes up with each. `done`: a change from here was made.
 * `moved`: the setting reads otherwise than this device was showing it: changed somewhere else or, with `reread`, read again by your
 * Sylo from where it keeps it apart, which no device did.
 */
export type KeepingSaid = { readonly seq: number } & (
  | { readonly kind: "done"; readonly change: KeepingChange }
  | { readonly kind: "moved"; readonly reread?: true }
);

export type KeepingState = {
  readonly status: KeepingStatus;
  readonly shown?: KeepingShown;
  /** The one change on its way: nothing else is taken until it is answered. */
  readonly doing?: { readonly change: KeepingChange; readonly held?: KeepingHeld };
  /** What became of the last change that wasn't made. */
  readonly failed?: { readonly change: KeepingChange; readonly why: KeepingWhy };
  readonly said?: KeepingSaid;
};

export interface KeepingDoes {
  /**
   * Asks for `change`, made from the setting `shown` as the control that was pressed was drawn from it. Nothing to do while another
   * change is on its way, or where the status takes no change.
   */
  change(shown: KeepingShown, change: KeepingChange): void;
  /** Lets go of what became of the last change. */
  settle(): void;
}

export interface KeepingSource {
  subscribe(listener: () => void): () => void;
  getState(): KeepingState;
  readonly does: KeepingDoes;
}
