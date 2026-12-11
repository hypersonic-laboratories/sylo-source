// Which of their coding sessions a text names: the one matcher, used by `sylo remote` for a `--session` that is a name and by the edge's `remoteSessions` for the person's own
// messages (the commands spec, rule 175). It reads words only: a session is named by what the person calls it, never by what a page or a transcript says. Pure, with no
// state, so the command and the edge cannot come to different answers for the same words.
//
// A session is named by a text when, NFKC and without case, with `-`, `_` and `/` read as spaces (every mark that is no letter or digit is), the text holds as whole words
// - the title the list shows (the name they gave it in Remote where they gave one), or
// - a word of three letters or more of its title or its folder's last segment, outside the generic words, that no other listed session of theirs has.
// Only the sessions they started themselves are read: a run your Sylo started is titled by the words it was given (the person's, or the model's), which is no name.

/** One session as `sylo remote list` shows it; the matcher reads nothing else of it. */
export interface Nameable {
  readonly id: string;
  readonly whose: "run" | "theirs";
  /** The title the list shows: the name the person gave the session in Remote, else the first line of its prompt. */
  readonly title: string;
  readonly folder: string;
}

/** What a text names: nothing, one session, or several (the person has to say which). */
export type Reading =
  | { readonly kind: "none" }
  | { readonly kind: "one"; readonly session: Nameable }
  | { readonly kind: "several"; readonly sessions: readonly Nameable[] };

/**
 * Words that name no session: they are in every title and every message. The short list the spec gives, and the plain words of a request ("ask it to run the tests") that a
 * title holds as often as a message does; leaving a word out only makes fewer sessions named, never more.
 */
const GENERIC: ReadonlySet<string> = new Set([
  "session",
  "sessions",
  "claude",
  "code",
  "the",
  "a",
  "my",
  "app",
  "project",
  "folder",
  "repo",
  "workspace",
  "developer",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "then",
  "what",
  "why",
  "how",
  "can",
  "you",
  "your",
  "our",
  "ask",
  "tell",
  "say",
  "send",
  "get",
  "give",
  "make",
  "run",
  "new",
  "old",
  "all",
  "one",
  "now",
  "not",
  "are",
  "was",
  "its",
  "has",
  "have",
  "please",
  "also",
  "too",
]);

/** The words of a text in the form two texts are compared in: NFKC, then without case, then NFKC again; every mark that is no letter or digit (`-`, `_`, `/`, `.`) parts words. */
export function wordsIn(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .normalize("NFKC")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Whether a word can name a session by itself: three letters or more, and not generic. */
function names(word: string): boolean {
  let letters = 0;
  for (const each of word) {
    if (/\p{L}/u.test(each)) {
      letters += 1;
    }
  }
  return letters >= 3 && !GENERIC.has(word);
}

interface Known {
  readonly session: Nameable;
  /** The title as words, joined by one space. */
  readonly phrase: string;
  /** The words that can name it: of its title and of its folder's last segment. */
  readonly words: ReadonlySet<string>;
}

function known(session: Nameable): Known {
  const title = wordsIn(session.title);
  const last = session.folder.split("/").findLast((part) => part !== "") ?? "";
  const words = new Set([...title, ...wordsIn(last)].filter(names));
  return { session, phrase: title.some(names) ? title.join(" ") : "", words };
}

/**
 * What the texts name among `sessions`: a session is named by a text that holds its title, or a word only it has (see the top of the file); one or several (two named, or no
 * one named and two touched by a word they share) are a `several` that the person has to settle, and a text that touches none is `none`. `said` are the person's messages, or
 * the model's `--session`: each is read alone, so a title never spans two messages.
 */
export function readNames(said: readonly string[], sessions: readonly Nameable[]): Reading {
  const list = [...new Map(sessions.filter((each) => each.whose === "theirs").map((each) => [each.id, known(each)] as const)).values()];
  const holders = new Map<string, number>();
  for (const each of list) {
    for (const word of each.words) {
      holders.set(word, (holders.get(word) ?? 0) + 1);
    }
  }
  const messages = said.map((text) => wordsIn(text));
  const spoken = new Set(messages.flat());
  const padded = messages.map((words) => ` ${words.join(" ")} `);
  const named: Nameable[] = [];
  const touched: Nameable[] = [];
  for (const each of list) {
    const titled = each.phrase !== "" && padded.some((text) => text.includes(` ${each.phrase} `));
    const hit = [...each.words].filter((word) => spoken.has(word));
    if (titled || hit.some((word) => holders.get(word) === 1)) {
      named.push(each.session);
    } else if (hit.length > 0) {
      touched.push(each.session);
    }
  }
  if (named.length === 1) {
    return { kind: "one", session: named[0] as Nameable };
  }
  if (named.length > 1) {
    return { kind: "several", sessions: named };
  }
  return touched.length > 1 ? { kind: "several", sessions: touched } : { kind: "none" };
}

/** How a session is called to the person in a question: its title on one line, cut, else its folder's last segment. */
export function calledBy(session: Nameable): string {
  const line = session.title.replace(/\s+/gu, " ").trim();
  const text = line === "" ? (session.folder.split("/").findLast((part) => part !== "") ?? "") : line;
  const points = Array.from(text);
  return points.length > 50 ? `${points.slice(0, 49).join("")}…` : text;
}
