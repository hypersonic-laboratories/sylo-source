/**
 * A short note that belongs to the chat it was said in (a locked toggle's "Set for this chat"): it shows only while that chat is the one on screen, and
 * goes when another chat opens, so it never flashes over a chat it says nothing about.
 *
 *   const [note, say] = useNoteInChat(thread);   // say(line) in this chat; say(null) when the note is done
 */
import { useCallback, useEffect, useState } from "react";

/** A note and the chat it was said in (null: the main chat). */
export type SaidNote = { readonly thread: string | null; readonly line: string };

/** The note to show in `thread`: only one said there. */
export function noteIn(said: SaidNote | null, thread: string | null): string | null {
  return said !== null && said.thread === thread ? said.line : null;
}

/** What is kept once `thread` is the chat on screen: a note said in another chat is dropped, so going back to it doesn't bring it back. */
export function keptIn(said: SaidNote | null, thread: string | null): SaidNote | null {
  return said !== null && said.thread !== thread ? null : said;
}

export function useNoteInChat(thread: string | null): readonly [string | null, (line: string | null) => void] {
  const [said, setSaid] = useState<SaidNote | null>(null);
  // the shown note is read against the chat in this same render (noteIn), so a switch hides it at once; this only lets go of it
  useEffect(() => setSaid((was) => keptIn(was, thread)), [thread]);
  const say = useCallback((line: string | null) => setSaid(line === null ? null : { thread, line }), [thread]);
  return [noteIn(said, thread), say];
}
