/**
 * What Remote's own search looks through, as plain functions over plain data (tested without a screen): the sessions the sidebar lists, found by the
 * name the person gave one or the computer's title, its folder and its computer; and the messages of the sessions this device keeps (data/cache.ts, each
 * session's newest rows), found by their words. The computer's own search of every transcript (device-host `code_search`) has no frame to the app yet,
 * so a message older than what is kept here is not found.
 *
 *   sessionsMatching("queue", sessions, hosts, marks)   // sessions whose name, folder or computer hold every word
 *   messagesMatching("queue", sessions, rowsOf)         // rows of their kept threads that do, newest session first
 */
import { fold } from "@/features/search/fold";
import { wordsOf } from "@/features/search/model";
import type { Row } from "./data/rows";
import type { Mark } from "./marks";
import { nameOf } from "./marks";
import { folderName, type Host, type Session } from "./model";

export type SessionHit = { readonly kind: "session"; readonly key: string; readonly session: Session; readonly name: string; readonly computer: string };
export type MessageHit = {
  readonly kind: "message";
  readonly key: string;
  readonly session: Session;
  readonly name: string;
  readonly computer: string;
  readonly from: "you" | "program" | "peer";
  readonly text: string;
  /** When it was said (ms), else the session's last. */
  readonly at: number;
};
export type RemoteResult = SessionHit | MessageHit;

/** Messages shown from one session, and in all: a long thread with one word in it must not fill the list. */
export const PER_SESSION = 3;
export const MESSAGES_MAX = 60;
/** How many code points of a message a hit keeps, from a little before the first word found. */
const EXCERPT = 240;
/** Sessions whose kept thread one query reads, newest first: each read parses a sealed thread, so a long list is not read to its end. */
export const SESSIONS_SCANNED = 40;
const LEAD = 40;

const holds = (text: string, words: readonly string[]): boolean => {
  const flat = fold(text);
  return words.length > 0 && words.every((word) => flat.includes(word));
};

const computerOf = (session: Session, hosts: readonly Host[]): string => hosts.find((h) => h.id === session.hostId)?.label ?? "";

/** How well a name fits the words: 3 is its own words, 2 starts with them, 1 holds them. Rank only. */
function fit(name: string, query: string): number {
  const flat = fold(name).replace(/\s+/g, " ").trim();
  const phrase = wordsOf(query).join(" ");
  return flat === phrase ? 3 : flat.startsWith(phrase) ? 2 : 1;
}

/** Sessions whose name (the person's, else the computer's title), folder or computer hold every word; a name that fits closest first, then the newest. */
export function sessionsMatching(query: string, sessions: readonly Session[], hosts: readonly Host[], marks: Readonly<Record<string, Mark>>): SessionHit[] {
  const words = wordsOf(query);
  return sessions
    .map((session) => ({ session, name: nameOf(session, marks), computer: computerOf(session, hosts) }))
    .filter(({ session, name, computer }) => holds(`${name}\n${session.title}\n${session.folder}\n${folderName(session.folder)}\n${computer}`, words))
    .sort((a, b) => fit(b.name, query) - fit(a.name, query) || b.session.at - a.session.at)
    .map(({ session, name, computer }) => ({ kind: "session", key: `s:${session.key}`, session, name, computer }));
}

/** The sessions to offer before anything is typed: the newest, those put away left out. */
export function recentSessions(listed: readonly Session[], hosts: readonly Host[], marks: Readonly<Record<string, Mark>>, count = 6): SessionHit[] {
  return [...listed]
    .sort((a, b) => b.at - a.at)
    .slice(0, count)
    .map((session) => ({ kind: "session", key: `s:${session.key}`, session, name: nameOf(session, marks), computer: computerOf(session, hosts) }));
}

/** The text of a row that says words, or none (a tool call, a notice). */
function wordsOfRow(row: Row): { from: MessageHit["from"]; text: string } | undefined {
  if (row.kind === "user") return { from: row.bySylo ? "program" : "you", text: row.text };
  if (row.kind === "assistant") return { from: "program", text: row.text };
  if (row.kind === "peer") return { from: "peer", text: row.text };
  return undefined;
}

/** A message cut to a few lines of words around the first one found, white space folded to single spaces. */
export function excerptOf(text: string, words: readonly string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= EXCERPT) return flat;
  const folded = fold(flat);
  // where folding changes the length (some scripts) the excerpt starts at the front rather than at the wrong place
  const found = folded.length === flat.length ? words.map((w) => folded.indexOf(w)).filter((i) => i >= 0) : [];
  const at = found.length === 0 ? 0 : Math.min(...found);
  const start = Math.max(0, Array.from(flat.slice(0, at)).length - LEAD);
  return `${start > 0 ? "…" : ""}${chars.slice(start, start + EXCERPT).join("")}${start + EXCERPT < chars.length ? "…" : ""}`;
}

/**
 * Messages of the sessions' kept threads that hold every word, the newest session first and, in one session, the newest message first, at most PER_SESSION
 * of a session and MESSAGES_MAX in all, from the newest SESSIONS_SCANNED readable sessions. `rowsOf` is a session's kept rows (none for one not kept, or one the computer does not read).
 */
export function messagesMatching(
  query: string,
  sessions: readonly Session[],
  hosts: readonly Host[],
  marks: Readonly<Record<string, Mark>>,
  rowsOf: (session: Session) => readonly Row[],
): MessageHit[] {
  const words = wordsOf(query);
  const out: MessageHit[] = [];
  let scanned = 0;
  for (const session of [...sessions].sort((a, b) => b.at - a.at)) {
    if (session.readable === false) continue;
    if (scanned++ >= SESSIONS_SCANNED) break;
    const rows = rowsOf(session);
    let taken = 0;
    for (let i = rows.length - 1; i >= 0 && taken < PER_SESSION; i--) {
      const row = rows[i];
      const said = row ? wordsOfRow(row) : undefined;
      if (!row || !said || !holds(said.text, words)) continue;
      const stamp = "ts" in row && row.ts ? Date.parse(row.ts) : Number.NaN;
      out.push({
        kind: "message",
        key: `m:${session.key}:${row.id}`,
        session,
        name: nameOf(session, marks),
        computer: computerOf(session, hosts),
        from: said.from,
        text: excerptOf(said.text, words),
        at: Number.isNaN(stamp) ? session.at : stamp,
      });
      taken++;
      if (out.length >= MESSAGES_MAX) return out;
    }
  }
  return out;
}
