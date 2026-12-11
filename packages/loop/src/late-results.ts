// What a command came to after the turn that ran it went on without it (the commands spec, rule 31): the conversation is told as an
// outcome, the way an approval card's is, so the model hears it and can tell the person. Kept in memory only: a result holds what the Mac found, and
// nothing of the person's reaches storage as plaintext. A restart forgets what was not yet told, as it forgets the command's own wait.
import { forComputer } from "@sylo/protocol/client/frames";
import type { LateCommand } from "./sylo-tool.ts";
import type { TurnOutcome } from "./turns.ts";

/** Told ids start here, above any id an approval card's inbox hands out, so a turn names both in one list of seqs. */
export const LATE_BASE = 2 ** 32;
/** The most results kept untold: the newest. */
const MOST_KEPT = 16;
/** The most of a result the conversation is told, in characters; a command's own limit is lower. */
const MOST_CHARS = 12_000;
/** The most of the command line quoted back. */
const MOST_COMMAND_CHARS = 300;
/** How long a quiet result (a read that ended after its turn had answered) waits for the next turn of its chat before it is let go. */
export const QUIET_LATE_MS = 10 * 60_000;

/** How a command that ended after the turn went on without it is told, in our words, to the model. */
export function lateText(late: LateCommand): string {
  return lateLines(late, "chat");
}

/**
 * How a read that ended after the turn that let it go had answered is told to the chat's next turn: as context, with nothing owed. The person has the answer;
 * the result is for what they ask now, and for correcting that answer in a line when it shows the answer was wrong.
 */
export function lateTextQuiet(late: LateCommand): string {
  return lateLines(late, "quiet");
}

function lateLines(late: LateCommand, to: "chat" | "quiet"): string {
  const seconds = Math.max(1, Math.round(late.ranMs / 1000));
  const command = Array.from(late.command).slice(0, MOST_COMMAND_CHARS).join("");
  const text = Array.from(late.text).slice(0, MOST_CHARS).join("");
  const where = forComputer(WHERE[late.on ?? "mac"], late.computer ?? "Mac");
  const ended = `It has ended${late.ok ? "" : " with an error"}, after ${seconds} seconds.`;
  if (to === "quiet") {
    return [
      `The command ${command} was still running${where} when you answered without it. ${ended}`,
      "You have answered already: do not tell them it came in, and do not say again what you said. Use it only for what they ask now; if it shows something you told them was wrong, say so in one line.",
      "This is what it came to:",
      text,
    ].join("\n");
  }
  return [
    `The command ${command} was still running${where} when you last answered. ${ended}`,
    ...(late.on === "background" || late.on === "computer"
      ? ["This is the end of work already done: tell the person what it came to, and do not run it again."]
      : []),
    "This is what it came to:",
    text,
  ].join("\n");
}

/** Where a command was running, as the model reads it: the Mac when no place is named, nothing for the background. */
const WHERE = { mac: " on their Mac", device: " on their device", computer: " on your computer", background: "" } as const;

/** Where a command was running and why its end was not seen, as the model reads them. */
function lostAbout(action: string): { readonly where: string; readonly why: string } {
  if (/^sylo mac\b/u.test(action)) {
    return { where: " on their Mac", why: "Sylo restarted since" };
  }
  if (/^sylo computer\b/u.test(action)) {
    return { where: " on your computer", why: "its end was not seen (the computer stopped or started again, or the job is no longer on its list)" };
  }
  return { where: "", why: "Sylo restarted since" };
}

/** How a command whose end was not seen is told (a restart cut it off, or the computer it ran on went): its result is gone, and whether it happened is not known. */
export function lostText(action: string): string {
  const { where, why } = lostAbout(action);
  return [
    `The command ${Array.from(action).slice(0, MOST_COMMAND_CHARS).join("")} was still running${where} when you last answered, and ${why}.`,
    "Its result was lost, and it may or may not have happened.",
    "Do not run it again to find out: look first (read what it would have changed), and ask the person if you cannot tell.",
  ].join("\n");
}

export class LateResults {
  readonly #kept: TurnOutcome[] = [];
  readonly #read = new Map<number, () => void>();
  /** The result of each as the command gave it and the turn that released it, for a turn that moves to a task to hand on (`ofTurn`). */
  readonly #source = new Map<number, { readonly late: LateCommand; readonly turn: string }>();
  #next = 0;

  /**
   * `read` is called once the result has been taken by a turn, or dropped unread. A `quiet` result (a read that ended after its turn had answered) owes the
   * person nothing: its note and its hold are let go at once, so a restart has nothing to tell as lost, and it waits for the chat's next turn as context.
   */
  add(late: LateCommand, at: number, thread: string | undefined, read?: () => void, turn?: string, quiet?: true): void {
    const id = this.#push(
      {
        text: quiet === true ? lateTextQuiet(late) : lateText(late),
        at,
        ...(thread === undefined ? {} : { thread }),
        ...(late.acted === undefined ? {} : { action: late.acted }),
        ...(turn === undefined ? {} : { releasedBy: turn }),
        ...(quiet === true ? { quiet: true as const } : {}),
      },
      quiet === true ? undefined : read,
    );
    if (turn !== undefined) {
      this.#source.set(id, { late, turn });
    }
    if (quiet === true) {
      read?.();
    }
  }

  /**
   * The turn `turn` has answered: each result it released that was a read let go of in the background and has not been told becomes quiet in place, and its
   * `read` is called (nothing is owed any more). Acts, failed commands and anything on a Mac, device or computer stay as they were.
   */
  quiet(turn: string): void {
    for (let at = 0; at < this.#kept.length; at += 1) {
      const kept = this.#kept[at];
      const source = kept === undefined ? undefined : this.#source.get(kept.id);
      if (
        kept === undefined ||
        source === undefined ||
        source.turn !== turn ||
        source.late.reads !== true ||
        source.late.on !== "background" ||
        kept.quiet === true
      ) {
        continue;
      }
      this.#kept[at] = { ...kept, text: lateTextQuiet(source.late), quiet: true };
      const read = this.#read.get(kept.id);
      this.#read.delete(kept.id);
      read?.();
    }
  }

  /** The results of commands turn `turn` released that no turn has told yet, oldest first, to hand on when that turn moves to a task. */
  ofTurn(turn: string): { readonly id: number; readonly late: LateCommand; readonly thread: string | undefined }[] {
    return this.#kept.flatMap((each) => {
      const source = this.#source.get(each.id);
      return source?.turn === turn ? [{ id: each.id, late: source.late, thread: each.thread }] : [];
    });
  }

  /** A command whose end was not seen, told as lost, in the chat it was started in when that is known. */
  lost(action: string, at: number, read: () => void, thread?: string): void {
    this.#push({ text: lostText(action), at, ...(thread === undefined ? {} : { thread }) }, read);
  }

  #push(outcome: Omit<TurnOutcome, "id">, read: (() => void) | undefined): number {
    this.#next += 1;
    const id = LATE_BASE + this.#next;
    this.#kept.push({ id, ...outcome });
    if (read !== undefined) {
      this.#read.set(id, read);
    }
    while (this.#kept.length > MOST_KEPT) {
      const dropped = this.#kept.shift();
      if (dropped !== undefined) {
        this.#let(dropped.id);
      }
    }
    return id;
  }

  #let(id: number): void {
    const read = this.#read.get(id);
    this.#read.delete(id);
    this.#source.delete(id);
    read?.();
  }

  /** The results no turn has taken, oldest first. With `now`, a quiet one nobody read within `QUIET_LATE_MS` is let go first (its `read` was called when it became quiet). */
  pending(now?: number): readonly TurnOutcome[] {
    if (now !== undefined) {
      for (let at = this.#kept.length - 1; at >= 0; at -= 1) {
        const kept = this.#kept[at];
        if (kept?.quiet === true && now - kept.at > QUIET_LATE_MS) {
          this.#kept.splice(at, 1);
          this.#source.delete(kept.id);
        }
      }
    }
    return [...this.#kept];
  }

  /**
   * Takes the result `id` out of the list a turn is told from without reading it, and gives back the `read` to call once whoever took it has it: until
   * then a restart still finds the command's note and tells the model its result was lost, rather than losing it silently.
   */
  release(id: number): () => void {
    const at = this.#kept.findIndex((each) => each.id === id);
    if (at < 0) {
      return () => undefined;
    }
    this.#kept.splice(at, 1);
    const read = this.#read.get(id);
    this.#read.delete(id);
    this.#source.delete(id);
    return read ?? (() => undefined);
  }

  consume(ids: readonly number[]): void {
    for (const id of ids) {
      const at = this.#kept.findIndex((each) => each.id === id);
      if (at >= 0) {
        this.#kept.splice(at, 1);
        this.#let(id);
      }
    }
  }
}

/** Whether an outcome id is one of a late result's. */
export function isLateId(id: number): boolean {
  return id > LATE_BASE;
}
