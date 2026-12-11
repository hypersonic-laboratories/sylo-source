// A note one chat or task sent another (lab's `sylo chat send`), as the receiving chat shows it: a message of your Sylo's whose id starts `note-` and whose
// first line is who it came from. The id is the whole mark, so a client that knows nothing of it draws the two lines as any message and nothing else about the
// frame changes. Never the person's own words: the note is your Sylo's, whoever sent it.

/** The id prefix of a note from another chat or task. */
export const CROSS_NOTE_ID_PREFIX = "note-";
/** The most characters of a note's words. */
export const CROSS_NOTE_MAX = 600;

/** The message id for the note `uuid`. */
export function crossNoteId(uuid: string): string {
  return `${CROSS_NOTE_ID_PREFIX}${uuid}`;
}

/** The text of a note: its sender's line, a blank-free break, then the words. */
export function crossNoteText(from: string, words: string): string {
  return `${from}\n${words}`;
}

/** What a message shows when it is a note from another chat or task: who it is from (`from main`, `from task "Lisbon flights"`) and the words; undefined for any other message. */
export function crossNoteOf(messageId: string, text: string): { readonly from: string; readonly words: string } | undefined {
  if (!messageId.startsWith(CROSS_NOTE_ID_PREFIX)) {
    return undefined;
  }
  const at = text.indexOf("\n");
  if (at <= 0) {
    return undefined;
  }
  return { from: text.slice(0, at), words: text.slice(at + 1) };
}
