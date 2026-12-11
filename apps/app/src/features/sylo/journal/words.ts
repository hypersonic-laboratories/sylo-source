/**
 * The journal's words: every title and line is written here from the kind and its params, in the first person (your Sylo speaking, "I
 * recalled", "I asked before"), so the model writes no row. A title stays under about 48 characters: a long param is cut in the title, never
 * the verb, and what it was about continues in full in the line.
 */

import { plural, t } from "@lingui/core/macro";
import { waitsOnPerson } from "../../../core/browser/tasks";
import { washedTitle } from "../../../fx/plain-title";
import { isGenericTitle } from "../../things/run-title";
import type { JournalEntry, JournalKind } from "./types";

export const TITLE_MAX = 48;

/**
 * `lead` + `param` + `tail` within `max`: the param gives way (cut after a whole word, then an ellipsis), the words around it stay.
 * A single long word (a domain) is cut where it stands.
 */
export function fit(lead: string, param: string, tail = "", max = TITLE_MAX): string {
  const room = max - lead.length - tail.length;
  if (param.length <= room) return `${lead}${param}${tail}`;
  const cut = param.slice(0, Math.max(1, room - 1));
  let head = cut;
  const space = cut.lastIndexOf(" ");
  if (space >= room / 2 && param[cut.length] !== " ") {
    head = cut.slice(0, space);
    // never stop on a word that needs the next one ("deleting the…", "sending your…")
    for (let again = head.lastIndexOf(" "); again >= room / 3 && DANGLING.has(head.slice(again + 1).toLowerCase()); again = head.lastIndexOf(" ")) {
      head = head.slice(0, again);
    }
  }
  return `${lead}${head.trimEnd()}…${tail}`;
}

const DANGLING = new Set([
  "a",
  "an",
  "the",
  "your",
  "my",
  "our",
  "his",
  "her",
  "their",
  "its",
  "this",
  "that",
  "to",
  "of",
  "for",
  "with",
  "and",
  "or",
  "in",
  "on",
  "at",
  "from",
  "by",
]);

const join = (...parts: (string | undefined)[]) => parts.filter((p) => p).join(" · ") || undefined;

export type EntryWords = { title: string; line?: string };

/** The first letter up: some of the words your Sylo writes for a line are the middle of a sentence ("none of your devices was used for three days"). */
const upper = (words: string | undefined) => (words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : undefined);

/** How an approved action came out, as the journal says it ("Done", "It didn't go through", "I couldn't tell if it went through"). */
function approvalLine(outcome: string | undefined): string | undefined {
  switch (outcome) {
    case undefined:
      return undefined;
    case "done":
      return t`Done`;
    case "failed":
      return t`It didn’t go through`;
    case "interrupted":
      return t`I couldn’t tell if it went through`;
    default:
      return outcome.replaceAll("'", "’");
  }
}

/**
 * Why your Sylo took a fact out, in the words of the reason the server wrote. An entry with no reason (an older one, or a run of facts that
 * were taken out for different reasons) says none, rather than guess who asked.
 */
function forgotBecause(reason: string | undefined): string | undefined {
  switch (reason) {
    case "asked":
      return t`You asked me to forget it`;
    case "outdated":
      return t`It wasn’t true anymore`;
    case "task":
      return t`I took it out while working on a task`;
    case "import":
      return t`I took it out while reading what you brought in`;
    default:
      return undefined;
  }
}

const MARK = "\u0000";

/** `make` writes the title around the param (the param is cut to fit, the words around it stay); with no param, `none` is the title. */
function around(make: (param: string) => string, param: string | undefined, none: string): string {
  if (!param) return none;
  const [lead = "", tail = ""] = make(MARK).split(MARK);
  return fit(lead, param, tail);
}

type NoteWords = { aboutMany: (n: number, subject: string) => string; many: (n: number) => string; about: (subject: string) => string; one: string };

/** A count of facts your Sylo kept, changed or took back at once: "Kept 3 facts about Maya", "Updated 2 facts". */
function manyNotes(p: NonNullable<JournalEntry["p"]>, w: NoteWords): string {
  const n = p.n ?? 1;
  if (n > 1) return around((s) => w.aboutMany(n, s), p.subject, w.many(n));
  return around(w.about, p.subject, w.one);
}

/**
 * A task's title leads with its verb ("Comparing espresso machines"), so after "Finished" or "Stopped" it reads in the middle of a sentence:
 * "Finished comparing espresso machines". A name that merely ends in "ing" ("Beijing flights") stays as it is.
 */
export function inSentence(title: string | undefined): string | undefined {
  // a browser opened with no title of its own is "Your browser" on an older record: it reads as what it did, never by that name
  if (title !== undefined && title.trim() !== "" && isGenericTitle(title)) return t`browsing the web`;
  return title !== undefined && /^[A-Z][a-z]{3,}ing\b/.test(title) && !/^Beijing\b/.test(title) ? `${title.charAt(0).toLowerCase()}${title.slice(1)}` : title;
}

/** The one-time check of old hidden facts: a fact that came back (named by its subject), or how many more did. What it says is my judgement, not a fact. */
function unhidWords(p: NonNullable<JournalEntry["p"]>): EntryWords {
  if (p.n !== undefined) {
    return {
      title: p.n > 1 ? t`Un-hid ${{ n: p.n }} more facts` : t`Un-hid 1 more fact`,
      line: p.n > 1 ? t`I judged they weren’t sensitive` : t`I judged it wasn’t sensitive`,
    };
  }
  return {
    title: manyNotes(p, {
      aboutMany: (n, s) => t`Un-hid ${n} facts about ${s}`,
      many: (n) => t`Un-hid ${n} facts`,
      about: (s) => t`Un-hid a fact about ${s}`,
      one: t`Un-hid a fact`,
    }),
    line: t`I judged it wasn’t sensitive`,
  };
}

/** What a row says: the title, and the muted line under it when there is one, as every label is drawn (the words alone). */
export function entryWords(e: Pick<JournalEntry, "kind" | "p">): EntryWords {
  const { title, line } = writtenWords(e);
  return { title: washedTitle(title) || title, ...(line === undefined ? null : { line: washedTitle(line) || line }) };
}

function writtenWords(e: Pick<JournalEntry, "kind" | "p">): EntryWords {
  const p = e.p ?? {};
  switch (e.kind) {
    // an older Sylo wrote these; the Journal draws none of them (group.ts), so the words only keep the switch whole
    case "memory.recalled":
    case "memory.missed":
      return { title: t`Looked through my facts` };
    case "memory.added":
      return {
        title: manyNotes(p, {
          aboutMany: (n, s) => t`Kept ${n} facts about ${s}`,
          many: (n) => t`Kept ${n} facts`,
          about: (s) => t`Kept a fact about ${s}`,
          one: t`Kept a fact`,
        }),
        line: p.topic ? `In ${p.topic}` : undefined,
      };
    case "memory.edited":
      // The one-time check of old hidden facts: a row for each fact that came back (it opens the fact), and one count for any beyond those.
      if (p.reason === "unhid") return unhidWords(p);
      return {
        title: manyNotes(p, {
          aboutMany: (n, s) => t`Updated ${n} facts about ${s}`,
          many: (n) => t`Updated ${n} facts`,
          about: (s) => t`Updated a fact about ${s}`,
          one: t`Updated a fact`,
        }),
        line: p.reason === "corrected" ? t`I corrected it` : t`You asked me to change it`,
      };
    case "memory.deleted":
      return {
        title: manyNotes(p, {
          aboutMany: (n, s) => t`Forgot ${n} facts about ${s}`,
          many: (n) => t`Forgot ${n} facts`,
          about: (s) => t`Forgot a fact about ${s}`,
          one: t`Forgot a fact`,
        }),
        line: forgotBecause(p.reason),
      };
    case "task.created":
      return { title: around((x) => t`Took on ${x}`, p.title, t`Took on something new`), line: p.what };
    case "task.started":
      return { title: around((x) => t`Started on ${x}`, inSentence(p.title), t`Started on something`), line: p.what };
    case "task.finished":
      return { title: around((x) => t`Finished ${x}`, inSentence(p.title), t`Finished something`), line: p.outcome };
    case "task.failed":
      return { title: around((x) => t`Couldn’t finish ${x}`, inSentence(p.title), t`Couldn’t finish something`), line: upper(p.reason) };
    case "task.stopped":
      return { title: around((x) => t`Stopped ${x}`, inSentence(p.title), t`Stopped something`), line: t`You asked me to stop` };
    case "task.completed":
      return { title: around((x) => t`Marked ${x} complete`, p.title, t`Marked a to-do complete`), line: t`You ticked it off` };
    case "routine.fired":
      return { title: around((x) => t`Ran ${x}`, p.title, t`Ran a routine`), line: join(p.outcome, p.when) };
    case "routine.skipped":
      return { title: around((x) => t`Skipped ${x}`, p.title, t`Skipped a routine`), line: upper(p.reason) };
    case "connector.connected":
      return { title: around((x) => t`Connected to your ${x}`, p.provider, t`Connected an account`), line: upper(p.what) };
    case "connector.disconnected":
      return { title: around((x) => t`Disconnected your ${x}`, p.provider, t`Disconnected an account`) };
    case "connector.sent":
      return { title: around((x) => t`Sent your email to ${x}`, p.to, t`Sent your email`), line: p.what ?? p.subject };
    case "connector.event":
      return { title: around((x) => t`Added ${x} to your calendar`, p.what ?? p.title, t`Added an event to your calendar`), line: p.when };
    case "connector.purchase":
      return { title: around((x) => t`Paid ${x}`, p.merchant ? `${p.merchant}${p.amount ? ` ${p.amount}` : ""}` : undefined, t`Made a payment`), line: p.what };
    case "connector.deleted":
      return { title: around((x) => t`Deleted ${x}`, p.what, t`Deleted something`) };
    case "connector.shared":
      return {
        title: p.what ? around((x) => (p.who ? t`Shared ${x} with ${{ who: p.who }}` : t`Shared ${x}`), p.what, t`Shared something`) : t`Shared something`,
      };
    case "approval.given":
      return { title: around((x) => t`Asked before ${x}, and you said yes`, p.act, t`Asked before acting, and you said yes`), line: approvalLine(p.outcome) };
    case "approval.declined":
      return { title: around((x) => t`Asked before ${x}; you said no`, p.act, t`Asked before acting; you said no`), line: t`So I didn’t` };
    case "approval.expired":
      return {
        title: around((x) => t`Asked before ${x}; no answer came`, p.act, t`Asked before acting; no answer came`),
        line: t`So I didn’t. Ask me again if you still want it`,
      };
  }
}

/**
 * What a task that is going says of itself, as the live row at the top of Today reads it: its own title (it leads with a verb already,
 * "Researching carry-on suitcases", so it is present tense as it stands) and under it what it is doing, or that it waits for you.
 */
export function liveWords(run: {
  readonly title: string;
  readonly state: "running" | "waiting";
  readonly label?: string;
  readonly question?: string;
  readonly open?: true | undefined;
  readonly control?: unknown;
}): EntryWords {
  return { title: fit("", run.title), line: washedTitle(waitsOnPerson(run) ? (run.question ?? t`Waiting for you`) : (run.label ?? t`Working on it`)) };
}

/** Everything but the searches: what the summary reads and what "14 things" counts. */
export function isNotable(kind: JournalKind): boolean {
  return kind !== "memory.recalled" && kind !== "memory.missed";
}

/** "14 things", "1 thing". */
export function thingsLine(n: number): string {
  return plural(n, { one: "# thing", other: "# things" });
}
