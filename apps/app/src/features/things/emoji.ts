/**
 * The emoji at the head of every task's row. A to-do has the one its starter came with; a run has the one Sylo picked when it started it, and
 * until it has one (an older Sylo, an import) its kind's own mark. Whatever the task, a row has one, so every title starts at the same place.
 */
import type { Thing } from "./types";

/** The mark of a task that has no emoji of its own, by what kind of work it is. */
export const KIND_EMOJI = { task: "🗂️", browser: "🌐", import: "🧠", routine: "🔁", coding: "💻" } as const;
/** A to-do the person wrote has no emoji from a starter. */
export const TODO_EMOJI = "📝";

/** A run's kind (client protocol, rule 279; absent is a task) as the mark it falls back to. */
export function kindEmoji(kind: "task" | "import" | "browser" | "coding" | undefined): string {
  return KIND_EMOJI[kind ?? "task"];
}

/** The emoji a row shows for a task. */
export function emojiOf(thing: Pick<Thing, "emoji" | "todo">): string {
  return thing.emoji ?? thing.todo?.emoji ?? (thing.todo ? TODO_EMOJI : KIND_EMOJI.task);
}
