// Whether a transcript line's words are words someone sent a Remote session (rule 844). The person's app and the edge match by this one function: the app to settle
// the words it showed at once against the line the host writes (`you said: <words>`), the edge to find the line that is the words your Sylo gave a session.
//
// The host writes a turn's words as one line: whitespace and U+2028 become one space, and a long turn is cut at a word with `…`. Matched by text for that reason.
//
// Words that went with pictures or files carry the host's note after them (`withoutNote`): the host adds it to the text it hands the session
// (host-core/src/code/attach.rs `words`), and the session writes the whole turn back. This file is the one place that knows its shape.

const flat = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * The first words of the host's note about the files a message carried (attach.rs `words`: after the person's words, a blank line, this, then one
 * `- <path> (picture|PDF|file)` line for each). `remote-said.guard.test.ts` reads the host's source and fails if the two drift apart.
 */
export const NOTE_HEAD = "The person attached these in Sylo. They are saved on this computer, so read them if they help:";

/**
 * What the edge gives a computer as the words of a send the person made with pictures or files and no words (capability `remote_attach_alone`): the computer refuses
 * an empty turn and the released ones stay as they are, so the edge supplies this one line. It is no one's words: `withoutNote` takes it off with the note.
 */
export const ATTACHED_ALONE = "See what I attached.";

/** The least of the head that a cut turn must still show before its tail counts as the note: the words a person could not write by chance. */
const CUT_HEAD = "The person attached";

const HEAD = NOTE_HEAD.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const LISTED = String.raw`\n- [^\n]+ \((?:picture|PDF|file)\)`;
const WHOLE = new RegExp(`^${HEAD}(?:${LISTED})+$`, "u");
// A turn the host cut ends in `…` and loses the word the cut fell inside: the tail may stop in the head, after any listed file, or part way through the next one.
const CUT = new RegExp(`^${HEAD}(?:${LISTED})*(?:\\n-(?: [^\\n]*)?)?$`, "u");
const LIST_LINE = /\n-/gu;

/** Whether `tail` is a front of the note's head that a cut left: whole words of it, and at least `CUT_HEAD`. */
function cutInHead(tail: string): boolean {
  if (tail.length < CUT_HEAD.length || tail.length >= NOTE_HEAD.length || !NOTE_HEAD.startsWith(tail)) {
    return false;
  }
  return NOTE_HEAD[tail.length] === " ";
}

// What `strip` found: the words the line holds, how many files its note named, and whether the words were only the lead the edge gives to a send with no words.
interface Stripped {
  readonly words: string;
  readonly files: number;
  readonly alone: boolean;
}

function strip(text: string): Stripped {
  // the edge reads the host's lines as written (U+2028 for a break) and the app reads them after they are turned back
  const line = text.replaceAll("\u2028", "\n");
  const whole: Stripped = { words: text, files: 0, alone: false };
  const at = line.lastIndexOf(`\n\n${CUT_HEAD}`);
  const words = line.slice(0, Math.max(at, 0));
  if (at < 0 || words.trim() === "") {
    return whole;
  }
  // only the lead exactly, then the exact note: the lead with other words around it, or with no note, is the person's own words
  const alone = words === ATTACHED_ALONE;
  const tail = line.slice(at + 2);
  if (WHOLE.test(tail)) {
    return { words, files: (tail.match(LIST_LINE) ?? []).length, alone };
  }
  if (tail.endsWith("…")) {
    const cut = tail.slice(0, -1);
    if (cutInHead(cut)) {
      return { words, files: 0, alone };
    }
    if (CUT.test(cut)) {
      return { words, files: (cut.match(LIST_LINE) ?? []).length, alone };
    }
  }
  return whole;
}

/**
 * A line's words without the host's note about the files they carried, and how many files it named. Only the exact shape is taken off: after a blank line, the
 * head, then the file lines (a line the host cut short may end part way through the head or the list). Anything else, such as the head in the middle of the words
 * or with no blank line before it, is the person's own words and comes back whole. A line that is exactly the lead the edge gives a send with no words (`ATTACHED_ALONE`),
 * then the note, has no words: `words` is `""`.
 */
export function withoutNote(text: string): { words: string; files: number } {
  const found = strip(text);
  return { words: found.alone ? "" : found.words, files: found.files };
}

/**
 * Whether a transcript line's words are these sent words: the same, or the front of them when the host cut a long turn short. The host's note about files is not words.
 * Sent words that are empty (a send of pictures alone) are the line of the lead and the note, and no other.
 */
export function sameWords(sent: string, line: string): boolean {
  const found = strip(line);
  const mine = flat(sent);
  if (mine === "") {
    return found.alone;
  }
  const theirs = flat(found.alone ? ATTACHED_ALONE : found.words);
  if (theirs === "") {
    return false;
  }
  if (mine === theirs) {
    return true;
  }
  return theirs.endsWith("…") && mine.startsWith(theirs.slice(0, -1).trimEnd());
}

/**
 * The tag a lab Sylo puts before words it gives a session, so the session's model reads who sent them (`[From Maxi] run the tests`). The line the host writes back
 * holds it, so `sameWords` matches the tagged words, and a device takes it off the lines the edge marks as your Sylo's (`withoutSenderTag`), where the bubble says it.
 */
export function senderTag(name: string): string {
  const who = flat(name.replace(/[[\]]/gu, "")).slice(0, 60);
  return `[From ${who === "" ? "your Sylo" : who}] `;
}

/** The words of a line your Sylo sent, without its leading `senderTag`: the same words when it has none. */
export function withoutSenderTag(text: string): string {
  return text.replace(/^\[From [^\]\n]{1,60}\] /u, "");
}
