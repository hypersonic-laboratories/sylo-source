/**
 * Where "Rebuild Mepedia" gets what it shows: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: the ask goes to the person's Sylo over the chat's connection (./live), which writes the pages again
 *   sample   the sample-data build: a pretend answer after a moment (./sample)
 *
 * The row reads a `RebuildState` and calls `start`; it never asks which one it was handed. Nothing answers at once: pressing shows
 * `asking`, and then the state says what became of it.
 */

/** The reasons your Sylo gives for not starting (client protocol, rule 970). */
export type RebuildWhy = "running" | "recent" | "nothing" | "spent" | "off" | "unavailable" | "idle";

/**
 * Where the last ask stands. `idle`: none since the page was opened. `asking`: it is on its way. `started` and `running`: pages are
 * being written. `recent`, `nothing`, `spent`, `off`, `unavailable`: your Sylo did not start, for that reason. `offline`: this device
 * isn't connected, and nothing was sent. `older`: the Sylo reached doesn't take it. `silent`: it was sent and has not been answered yet. `done`: the last
 * rebuild wrote every page it elected (told by a Sylo that reports progress).
 */
export type RebuildStatus = "idle" | "asking" | "started" | Exclude<RebuildWhy, "idle"> | "done" | "offline" | "older" | "silent";

export type RebuildState = {
  readonly status: RebuildStatus;
  /** With `started`: how many pages are to be written. A count, never a name. */
  readonly pages?: number;
  /** With `started`, `running` and `done`, when your Sylo says: the pages written of those elected, and the pages elected. Counts, never names. */
  readonly done?: number;
  readonly total?: number;
};

export interface RebuildSource {
  subscribe(listener: () => void): () => void;
  getState(): RebuildState;
  /**
   * Whether the row is worth showing: false while the connection is open and the Sylo on it does not take the ask (its minor is below the one that
   * brought it), where a tap could only end in a message nobody can act on. Not connected is still available: the row says so when it is asked.
   */
  available(): boolean;
  /** Asks for the pages to be written again. Does nothing while an ask is on its way. */
  start(): void;
  /** Asks how a rebuild stands, starting nothing: on opening the page and while one goes on. Does nothing where the Sylo does not say. */
  refresh(): void;
  /** Lets go of what became of the last ask (the page is left). */
  settle(): void;
}
