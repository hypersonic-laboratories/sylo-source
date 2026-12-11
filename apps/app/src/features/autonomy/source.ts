/**
 * Where the autonomy control gets what it shows: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: the person's one level, as their Sylo keeps it, read and changed over the chat's connection
 *            (./live). It is the same on every device, and it is what their Sylo is held to wherever a command is checked
 *            (client protocol, rules 222 to 233).
 *   sample   the sample-data build: the level the sample chat follows, kept on the device (./sample)
 *
 * The screens (onboarding's Autonomy step, Settings → Autonomy, the dial above Approvals) read an `AutonomyState` and call an
 * `AutonomyDoes`; they never ask which one they were handed (./use-autonomy picks).
 *
 * What is drawn is `shown`: the level, as an object the source made. A change is asked for with the `shown` the control was drawn
 * from, never a level read afresh as the person presses, so a source can tell a press made on a level that has moved on since from
 * one made on the level it holds. Nothing answers at once: a change shows as on its way (`doing`), then the level reads as your
 * Sylo answered it, or `failed` says why not.
 */
import type { Autonomy } from "@/state/onboarding";

/**
 * How the read of the level stands.
 *
 * - `loading`: no level has been read yet, and one is on its way
 * - `ready`: the level is as your Sylo keeps it now
 * - `offline`: this device isn't connected
 * - `locked`: your Sylo is sealed and holds no keys, so it has sent no level
 * - `older`: the Sylo reached is from before the level: there is none there to set
 * - `silent`: connected, and the level never came
 * - `unavailable`: your Sylo can't read the level it keeps, and asks first, as at Conservative, until a device sets it again
 * - `browser`: this is a browser logged in through a phone, which reads the level and never sets it (client protocol, rule 253)
 */
export type AutonomyStatus = "loading" | "ready" | "offline" | "locked" | "older" | "silent" | "unavailable" | "browser";

/** The level as drawn. The object is the source's: it is handed back with each change, and names the level that change was made from. */
export type AutonomyShown = {
  /** The level chosen. Absent with `unavailable`: there is none your Sylo can read. */
  readonly level?: Autonomy;
  /** Chosen by someone, on some device, ever: absent for a level never set (your Sylo acts as under Proactive then). */
  readonly at?: number;
  /** With Transcendence, from a Sylo that tells it: `false` when it was chosen under the older wording and your Sylo still asks first until it is chosen again. */
  readonly actsFirst?: boolean;
};

/**
 * Why a change wasn't made.
 *
 * - `offline`: nothing was sent, and nothing changed
 * - `busy`: your Sylo turned it down for now, and nothing changed
 * - `changed`: another device changed the level first. Nothing was done, and the level shows as it is
 * - `reread`: your Sylo read its level again from where it keeps it apart: nothing was done, and the level shows as it is
 * - `unknown`: it was sent and never answered
 * - `device`: the level is set on a phone, and this browser isn't one
 * - `refused`: your Sylo turned it down and gave no reason this app knows
 */
export type AutonomyWhy = "offline" | "busy" | "changed" | "reread" | "unknown" | "device" | "refused";

/** Why a change on its way hasn't landed yet: it is still kept, and still goes. */
export type AutonomyHeld = "offline" | "locked" | "slow";

/** A change from here landed (`done`), or the level reads otherwise than this device was showing it (`moved`): said once, `seq` going up. */
export type AutonomySaid = { readonly seq: number } & ({ readonly kind: "done"; readonly level: Autonomy } | { readonly kind: "moved" });

export type AutonomyState = {
  readonly status: AutonomyStatus;
  readonly shown?: AutonomyShown;
  /** The one change on its way: nothing else is taken until it is answered. */
  readonly doing?: { readonly level: Autonomy; readonly held?: AutonomyHeld };
  /** What became of the last change that wasn't made. */
  readonly failed?: { readonly level: Autonomy; readonly why: AutonomyWhy };
  readonly said?: AutonomySaid;
};

export interface AutonomyDoes {
  /** Asks for `level`, from the level `shown` as the control was drawn from it. Nothing while another is on its way, or where the status takes none. */
  choose(shown: AutonomyShown, level: Autonomy): void;
  /** Lets go of what became of the last change. */
  settle(): void;
}

export interface AutonomySource {
  subscribe(listener: () => void): () => void;
  getState(): AutonomyState;
  readonly does: AutonomyDoes;
}
