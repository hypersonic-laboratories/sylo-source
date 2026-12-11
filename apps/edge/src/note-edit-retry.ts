// One edit of the note a correction settles, tried again once when only its version moved. A write that lands between the read and the edit (upkeep filing the same note)
// changes the version and not the words: the edit is read again and tried once more. When the words moved, or the second try loses too, nothing was changed (`conflict`),
// and the caller never reports the change as made.
import type { Note, NoteEdit } from "@sylo/loop/store";

/** What an edit with a retry came to. `reason` is a fixed code for the content-free log. */
export type RetriedEdit =
  | { readonly outcome: "edited"; readonly retried: boolean }
  | { readonly outcome: "gone" }
  | { readonly outcome: "conflict"; readonly reason: "changed" | "retry" };

export async function editWithRetry(
  read: () => Promise<Note | undefined>,
  edit: (note: Note) => Promise<NoteEdit | "refused">,
): Promise<RetriedEdit | "refused"> {
  for (let tries = 0; tries < 2; tries += 1) {
    const note = await read();
    if (note === undefined) {
      return { outcome: "gone" };
    }
    const done = await edit(note);
    if (done === "refused") {
      return "refused";
    }
    if (done.outcome === "gone") {
      return { outcome: "gone" };
    }
    if (done.outcome === "done") {
      return { outcome: "edited", retried: tries > 0 };
    }
    // Only the version moved: read it again once. The words moved: the change was made against a note that is not this one now.
    if (done.note.text !== note.text) {
      return { outcome: "conflict", reason: "changed" };
    }
  }
  return { outcome: "conflict", reason: "retry" };
}
