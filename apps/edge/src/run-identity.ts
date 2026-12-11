// Who a run is, as the one context builder asks it (`Sylo.#contextFor`): the main turn and a task each fill this in, and the builder reads nothing else about who runs,
// so a part one kind has and another lacks is a value here, never a branch there. Facts the books read (is this the person's own work) are separate from the raw
// provenance fact (`live`), which never opens a book.
import type { Chat } from "@sylo/cli/context";
import type { Said } from "@sylo/loop/renote";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { PersonBooker } from "./account-spend.ts";
import type { DoContextParts } from "./cli/context.ts";
import type { ImageDesk } from "./image-desk.ts";
import type { SpendGuard } from "./model/spend.ts";
import type { RunWork } from "./run-work.ts";

export interface RunIdentity {
  /** The key every desk already takes: `turn` for the conversation's turns, `run` for a task. */
  readonly origin: "turn" | "run";
  readonly id: string;
  /** No gates for this work (lab, and never a turn that read words from Slack). */
  free(): boolean;
  /** The books treat the work as the person's own. Opens a book; never a provenance fact. */
  owns(): boolean;
  /** The raw fact, for provenance only: the person's own live message is behind this work now. Never opens a book. */
  live(): boolean;
  /** The chat the work writes in. */
  thread(): string | undefined;
  /** The seq of the person's message the work answers now. Undefined for a run: `Runs` keys one task per ask on it. */
  answering(): number | undefined;
  /** The seq a choice card's note follows. */
  placing(): number | undefined;
  /** Where the work came from, told with every note, card and task it makes. */
  source(): WorkSource;
  /** The person's words the work answers; none where there are none. */
  said(): Promise<Said | undefined>;
  /** That follow-up of the person's own turn. */
  followsOwners(): boolean;
  /** Whether the Locked folder may be asked for on a device. */
  asksLocked(): boolean;
  readonly chat: Chat;
  /** The guard the work's own model, search and place calls are booked under. */
  readonly guard: () => SpendGuard;
  /** What every desk that keeps what the work makes asks: its key, thread, ownership, outside words and books. */
  readonly work: Omit<RunWork, "books"> & { readonly books: RunWork["books"] | PersonBooker };
}

/** The mechanics that differ by what a run is, not by what it may do: made ready by the run's adapter, placed by the builder, read by nobody in it. */
export interface RunParts {
  readonly skills: NonNullable<DoContextParts["skills"]>;
  /** The chat search's gate, which the journal is read under too. */
  readonly searching: {
    readonly id: string;
    readonly turn: boolean;
    readonly readsSensitive: () => boolean;
    readonly sawSensitive: () => void;
    readonly chats: (query: string) => boolean | Promise<boolean>;
  };
  /** The run's own spend meter, when it keeps one; a turn's pictures and clips are not on it. */
  readonly meter?: Parameters<ImageDesk["picturesFor"]>[1];
  readonly store: DoContextParts["store"];
  /** The desks built differently by the run's kind: store, search, runs, hands, remote, browser, vault, outbound, computer, connectors, details, to-dos, reminders and the rest. */
  readonly desks: Partial<DoContextParts>;
}
