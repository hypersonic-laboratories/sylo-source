/**
 * What the sources screens say, worked out from a source's state: every word, the rows grouped by when they were made, and a source's own
 * lines (where an import came from, how far reading it got, what was deleted). Plain functions, so every state and sentence is read and
 * checked here without a screen.
 *
 * A source's `kind` is an open token (client protocol, rule 359): it is looked up in a Map, never as a member of an object, so an unknown
 * or hostile one reads as "Source" with a generic mark.
 */

import { plural, t } from "@lingui/core/macro";
import { SEED_SOURCE } from "@sylo/mepedia/seed";
import type { Extraction, ListedSource } from "@sylo/protocol/client/frames";
import type { SourcesStatus } from "@sylo/protocol/client/sources";
import { type ImportWay, SEND_MAX_CHUNKS, wayOf } from "../../chat/paste/import-words";
import { DAY, dayWords, monthLabel, stamp, startOfDay } from "../../things/time";
import { holdFacts, holdLabel, holdStays, isEmptyRepeat, isNotAboutYou, neutralTitle, statusView } from "../imports/status-view";
import type { NotedLine, NotedSourceRef, NotedWhy } from "../noted/source";
import { atStart } from "../noted/view";
import { factWords } from "../words";
import type { PartRead } from "./source";

/**
 * The emoji of a kind of source, the same wherever a source is drawn (the Tasks tab's way of marking a thing): a speech bubble for anything said
 * in a chat, a page for an article that comes with Sylo. Any other kind reads with a paperclip.
 */
const EMOJI = new Map<string, string>([
  ["message", "💬"],
  ["conversation", "💬"],
  ["entry", "💬"],
  ["document", "📄"],
  ["import", "📥"],
  ["file", "📎"],
  ["attachment", "📎"],
  ["email", "✉️"],
]);
const GENERIC_EMOJI = "📎";

/** The emoji of a kind of source. */
export function sourceEmoji(kind: string): string {
  return EMOJI.get(kind) ?? GENERIC_EMOJI;
}

/** Whether a source is the one every Mepedia starts with for the facts of setting up (the person's and their Sylo's), not an article of the guide. */
export function isSetupSource(source: Pick<ListedSource, "kind" | "title">): boolean {
  return source.kind === "document" && source.title === SEED_SOURCE.title;
}

const SETUP_EMOJI = "🌱";

/** The emoji of one source: its kind's, whether it is kept or deleted (the row says it was deleted). */
export function sourceEmojiOf(source: ListedSource): string {
  return isSetupSource(source) ? SETUP_EMOJI : sourceEmoji(source.kind);
}

const weekdays = () => [t`Sun`, t`Mon`, t`Tue`, t`Wed`, t`Thu`, t`Fri`, t`Sat`];

/** A day as a source's line says it: "Today", "Yesterday", a weekday within the week, else month first ("Oct 2", and "Oct 2, 2025" when the year isn't this one). */
export function whenWords(ms: number, now: number): string {
  const diff = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (diff === 0) return t`Today`;
  if (diff === 1) return t`Yesterday`;
  if (diff > 1 && diff < 7) return weekdays()[new Date(ms).getDay()];
  return dayWords(ms, now);
}

/** "1 fact", "3 facts"; "No facts" for none. */
export function factsWords(count: number): string {
  return count === 0 ? t`No facts` : plural(count, { one: `1 fact`, other: `# facts` });
}

/**
 * The one conversation source every fact of a thread shared before occasions had their own (client protocol, rule 788): no anchor, no title, and
 * several facts, kept on different days. Its own day is the day of the first of them, so it is given none; each fact shows its own.
 */
function lumped(source: ListedSource): boolean {
  return source.kind === "conversation" && source.state !== "deleted" && source.anchor === undefined && source.title === undefined && source.facts > 1;
}

/**
 * Whether a source's own words (a fact's quote on it) can be the person's: a message's, an import's, a stretch of a conversation (anchored `from`
 * and `to`, which holds theirs throughout). A conversation made for an occasion (rule 787: a run's, a turn's, an approved action's) has none: a
 * quote on its citation is your Sylo's own words about what it did, never to be shown as the person's.
 */
export function holdsTheirWords(source: ListedSource): boolean {
  return source.kind !== "conversation" || (source.anchor !== undefined && "from" in source.anchor);
}

/** A task's conversation (rule 787) that the message which started it can be read for: anchored to that one message and called by the task. */
export function ofTask(source: ListedSource): boolean {
  return source.kind === "conversation" && source.title !== undefined && source.anchor !== undefined && "seq" in source.anchor;
}

function inSide(source: ListedSource): boolean {
  return source.anchor !== undefined && "thread" in source.anchor && source.anchor.thread !== undefined;
}

/** The title of a side chat by its thread id, where this device holds it: "Lisbon trip". */
export type ThreadTitle = (thread: string) => string | undefined;

/**
 * What a source is called, in a few plain words, and no more specific than it is: "Main chat", "Side chat · Lisbon trip", "Sylo guide", "Imported
 * from ChatGPT", "Deleted message". A chat is the main chat unless it is a side chat, which is named; an article of the guide is the Sylo guide, whatever
 * title it was stored under, and the facts of setting up are "Getting started"; and a fact the person wrote (an entry) rests on what they said in the main chat, so "added in Mepedia" is no source.
 */
export function sourceLabel(source: ListedSource, threadTitle?: ThreadTitle): string {
  const thread = source.anchor !== undefined && "thread" in source.anchor ? source.anchor.thread : undefined;
  const title = thread === undefined ? undefined : threadTitle?.(thread);
  if (source.state === "deleted") {
    switch (source.kind) {
      case "message":
        return t`Deleted message`;
      case "conversation":
        return inSide(source) ? t`Deleted side chat` : t`Deleted chat`;
      case "import":
        return t`Deleted import`;
      case "file":
        return t`Deleted file`;
      default:
        return t`Deleted source`;
    }
  }
  switch (source.kind) {
    case "import":
      // what an import is called is the server's to say (its status), here as on every screen; before it has, the source's kind
      return statusView(source.status).title ?? neutralTitle();
    case "message":
      return chatLabel(source, title);
    case "conversation":
      // a task's (or an approved action's) own conversation is called by what it was
      if (source.title !== undefined) return t`Task · ${{ title: source.title }}`;
      return chatLabel(source, title);
    case "entry":
      return t`Main chat`;
    case "document":
      return isSetupSource(source) ? t`Getting started` : t`Sylo guide`;
    case "file":
      return source.mime === "application/pdf" && source.title !== undefined ? t`PDF · ${{ title: source.title }}` : (source.title ?? t`A file`);
    case "email":
      return source.title ?? t`An email`;
    case "attachment":
      return source.title ?? t`An attachment`;
    default:
      return source.title ?? t`Source`;
  }
}

/** What the built-in documents are called: the articles that come with Sylo. */
/** What the facts of setting up are called: not the guide, which is an article about Sylo. */

function chatLabel(source: ListedSource, title: string | undefined): string {
  if (!inSide(source)) return t`Main chat`;
  return title === undefined ? t`Side chat` : t`Side chat · ${title}`;
}

/** What kind of thing a source is, for the second line of its row: "Message", "Chat", "Article", "Import". */
export function sourceType(source: ListedSource): string {
  switch (source.kind) {
    case "message":
      return t`Message`;
    case "conversation":
    case "entry":
      return t`Chat`;
    case "document":
      return isSetupSource(source) ? t`Setup` : t`Article`;
    case "import":
      return t`Import`;
    case "file":
      return source.mime === "application/pdf" ? t`PDF` : t`File`;
    case "email":
      return t`Email`;
    case "attachment":
      return t`Attachment`;
    default:
      return t`Source`;
  }
}

/**
 * The second line of a row: what kind of source it is, when (the time too, so two sources of a day tell apart), and how many facts rest on it
 * (`facts`: all of them unless a page counts its own, then `where` says so, or none where the count is not what the screen is about); a deleted
 * source says so with the day, and how many facts it left.
 */
export function sourceDetail(source: ListedSource, now: number, facts: number | null = source.facts, where = ""): string {
  return sourceDetailPieces(source, now, facts, where).join(SEPARATOR);
}

/** The pieces of a row's second line, most important first: what the row drops whole, from the end, when they do not all fit. */
export function sourceDetailPieces(source: ListedSource, now: number, facts: number | null = source.facts, where = ""): string[] {
  const deleted = source.state === "deleted" && source.deletedAt !== undefined;
  // an import's row says what the server says of it (its status line, "23 new facts"), the same in every variant of a row whatever count the screen holds
  // for it (a year's, a page's); with no status it says no count and no state. A row never words or counts an import its own way
  const read = source.kind === "import" && !deleted;
  const counted =
    facts === null
      ? null
      : read
        ? importRowWords(source)
        : deleted
          ? t`${{ factsWords: factsWords(facts) }} kept${where}`
          : t`${{ factsWords: factsWords(facts) }}${where}`;
  const type = sourceType(source);
  if (deleted) return [type, `Deleted ${whenWords(source.deletedAt ?? source.at, now)}`, counted].filter((each) => each !== null);
  // a source several days' facts share has no day of its own: the day it was filed says nothing about them (a built-in article has one: when it came into this Mepedia)
  if (lumped(source)) return [type, counted].filter((each) => each !== null);
  // a built-in article says the day it came into this Mepedia, not the hour
  if (source.kind === "document") return [type, whenWords(source.at, now), counted].filter((each) => each !== null);
  return [type, `${whenWords(source.at, now)}, ${stamp(source.at)}`, counted].filter((each) => each !== null);
}

/** What an import's row says of how it stands: the line of its status (./../imports/status-view); nothing before the server has said. */
function importRowWords(source: Pick<ListedSource, "status">): string | null {
  return statusView(source.status).line ?? null;
}

/** Between the pieces of a row's second line. */
export const SEPARATOR = " · ";

/** A row read aloud as one thing. */
export function sourceHeard(source: ListedSource, now: number, count?: { facts: number; where: string }, threadTitle?: ThreadTitle): string {
  return `${sourceLabel(source, threadTitle)}. ${sourceDetail(source, now, count?.facts, count?.where)}`;
}

const EXCERPT = 36;
/** A quote under a fact is at most this long (the protocol keeps 200), whole message or not. */
const QUOTE_MAX = 200;

/** The first of the person's words a source's facts rest on, as a short title: one line, cut at a word, with the ellipsis where it was cut. */
export function excerptOf(quote: string, max = EXCERPT): string {
  const text = quote.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const kept = (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "");
  // a cut right after a day leaves its year behind, and a date without its year reads as this year's: the year stays with it
  const year = /[A-Z][a-z]{2} \d{1,2}$/.test(kept) ? /^,? (\d{4})(?!\d)/.exec(text.slice(kept.length))?.[1] : undefined;
  return `${year === undefined ? kept : `${kept}, ${year}`}…`;
}

/**
 * The words each message source's facts rest on, by source: the first quote found for it, from the facts list. A sensitive fact's quote is its
 * words as the person said them, hidden until shown (rule 371), so it never titles a row.
 */
export function quotesBySource(
  lines: readonly { readonly sensitive?: boolean; readonly sources?: readonly { readonly source: string; readonly quote?: string }[] }[],
  sources: readonly ListedSource[] = [],
): ReadonlyMap<string, string> {
  // a quote on a conversation's citation is your Sylo's own words about what it did (an outcome's), never the person's: only a message has theirs
  const conversations = new Set(sources.filter((source) => !holdsTheirWords(source)).map((source) => source.source));
  const quotes = new Map<string, string>();
  for (const line of lines) {
    if (line.sensitive === true) continue;
    for (const ref of line.sources ?? []) {
      if (ref.quote !== undefined && !quotes.has(ref.source) && !conversations.has(ref.source)) quotes.set(ref.source, ref.quote);
    }
  }
  return quotes;
}

/** The most of a message a row quotes: it draws two lines of it and cuts the rest with an ellipsis, so this only bounds what is handed over. */
const ROW_QUOTE = 160;

/**
 * The words a source's row leads with: the person's message, where the source is one (a message, a task's first message, a fact they wrote) and its
 * words are known and may stand (./message-words). Any other source, and a deleted one whose words are gone, has none: its row leads with what it is called.
 */
export function rowQuote(source: ListedSource, quotes: ReadonlyMap<string, string> | undefined): string | undefined {
  if (source.state === "deleted") return undefined;
  const person = source.kind === "message" || source.kind === "entry" || (source.kind === "conversation" && source.title !== undefined);
  const words = person ? quotes?.get(source.source) : undefined;
  return words === undefined || words.trim() === "" ? undefined : excerptOf(words, ROW_QUOTE);
}

export type SourceRowView = {
  id: string;
  source: ListedSource;
  /** The source's emoji, the same wherever a source is drawn. */
  emoji: string;
  /** What the person said, where the row has their words: it leads the row, and `title` goes second. */
  quote?: string;
  /** What the source is called: "Main chat", "Side chat · Lisbon trip", "Sylo guide". */
  title: string;
  detail: string;
  /** `detail` in its pieces, the least important last: the row drops whole pieces from the end where the line is too narrow, never cutting one in the middle. */
  pieces: string[];
  label: string;
  deleted: boolean;
};

export type SourceSectionView = { key: string; title: string; rows: SourceRowView[] };

/** What a row is drawn from besides its source: how many of the facts to count and where, and the side chats' titles. */
export type RowContext = {
  count?: { facts: number; where: string } | undefined;
  threadTitle?: ThreadTitle | undefined;
  /** The person's words by source (./use-source-quotes): a message's row leads with them. */
  quotes?: ReadonlyMap<string, string> | undefined;
};

/**
 * One row, the same wherever a source is listed: a message leads with the person's own words (a line or two, cut with an ellipsis), and under them
 * what it is called ("Main chat", "Side chat · Lisbon trip") and what kind it is, when, and how many facts rest on it ("Message · Tue, 3:25 PM · 2
 * facts"). A source without words of the person's (an import, the guide, a file) leads with what it is called. A deleted source says it was deleted
 * and when, and how many facts it left.
 */
export function sourceRow(source: ListedSource, now: number, context: RowContext = {}): SourceRowView {
  const { count, threadTitle, quotes } = context;
  const pieces = sourceDetailPieces(source, now, count?.facts, count?.where);
  const quote = rowQuote(source, quotes);
  const heard = sourceHeard(source, now, count, threadTitle);
  return {
    id: source.source,
    source,
    emoji: sourceEmojiOf(source),
    ...(quote === undefined ? {} : { quote }),
    title: sourceLabel(source, threadTitle),
    detail: pieces.join(SEPARATOR),
    pieces,
    label: quote === undefined ? heard : t`${{ quote: quote.replace(/…$/, "") }}. ${heard}`,
    deleted: source.state === "deleted",
  };
}

/** The sources the list draws: a forgotten import keeps only its record (its chat card opens it) and is no row of the Sources screen. */
export function listable(sources: readonly ListedSource[]): ListedSource[] {
  return sources.filter((each) => each.state !== "forgotten");
}

/** The sources newest first: the last week together, then by month. */
export function sourceSections(sources: readonly ListedSource[], now: number, context: RowContext = {}): SourceSectionView[] {
  const sections: SourceSectionView[] = [];
  for (const source of sources) {
    // the last seven calendar days, today among them: counted as days, not hours, since a day between may be 23 or 25 hours long
    const week = Math.round((startOfDay(now) - startOfDay(source.at)) / DAY) < 7;
    const key = week ? "week" : monthLabel(source.at, now);
    let section = sections.at(-1);
    if (section?.key !== key) {
      section = { key, title: week ? t`This week` : key, rows: [] };
      sections.push(section);
    }
    section.rows.push(sourceRow(source, now, context));
  }
  return sections;
}

export type SourcesNotice = { kind: "unavailable" | "offline" | "locked" | "busy" | "empty"; title: string; line: string; again?: string };

/** Why the list of sources can't be drawn yet, or that there are none; undefined while there is a list to draw (or it is on its way). */
export function sourcesNotice(status: SourcesStatus, held: number, name: string): SourcesNotice | undefined {
  const Name = atStart(name);
  switch (status) {
    case "unavailable":
      return {
        kind: "unavailable",
        title: t`Sources aren’t available yet`,
        line: t`${Name} is running a version that can’t list its sources here yet. That says nothing about whether it has any.`,
      };
    case "offline":
      return held > 0
        ? undefined
        : { kind: "offline", title: t`Not connected`, line: t`This device isn’t connected to ${name}, so its sources can’t be read right now.` };
    case "locked":
      return held > 0 ? undefined : { kind: "locked", title: t`${Name} is sealed`, line: t`${Name} is sealed, so this device can’t read your sources yet.` };
    case "busy":
      return held > 0
        ? undefined
        : { kind: "busy", title: t`${Name} is busy`, line: t`${Name} couldn’t list your sources just now. Try again in a moment.`, again: t`Try again` };
    case "ready":
      return held > 0
        ? undefined
        : { kind: "empty", title: t`No sources yet`, line: t`Where ${name} learns a fact from shows here: your chats, and what you bring in.` };
    default:
      return undefined;
  }
}

/** The line over a list drawn from sources held while the connection is not whole. */
export function sourcesBehind(status: SourcesStatus, name: string): string | undefined {
  switch (status) {
    case "offline":
      return t`Not connected. This is how ${name}’s sources stood when this device last heard from it.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed, so this device can’t read your sources just now. This is how they stood when it last could.`;
    case "busy":
      return t`${{ atStart: atStart(name) }} couldn’t list your sources just now. What’s here is what was read before.`;
    default:
      return undefined;
  }
}

/** What an import says of itself, in the words of how it came in (never "paste" for a file or a history). */
type WayWords = {
  /** The title of the import's own group. */
  readonly record: string;
  /** Its words as a thing: "The pasted words". Absent where they can't be read again. */
  readonly words?: { readonly title: string; readonly show: string; readonly hide: string };
  readonly kept: string;
  readonly deleted: string;
  readonly unkept: string;
  /** The words over the hold to delete them, what it does, and what stays. */
  readonly erase: { readonly label: string; readonly action: string; readonly hint: string; readonly stay: string };
  /** What a deleted source is called in "was deleted on Oct 12", and whether it is plural. */
  readonly noun: { readonly text: string; readonly plural: boolean };
};

const WAY_WORDS: Readonly<Record<ImportWay, WayWords>> = {
  paste: {
    record: t`The paste`,
    words: { title: t`The pasted words`, show: t`Show the pasted words`, hide: t`Hide the pasted words` },
    kept: t`The words you pasted are kept here, sealed, so you can read them again.`,
    deleted: t`The pasted words were deleted.`,
    unkept: t`The pasted text wasn’t kept.`,
    erase: {
      label: t`Hold to delete the pasted words`,
      action: t`Delete the pasted words`,
      hint: t`Press and hold to delete the words you pasted. The facts found in them stay.`,
      stay: t`The facts found in them stay.`,
    },
    noun: { text: t`The pasted words`, plural: true },
  },
  file: {
    record: t`The file`,
    words: { title: t`The file’s words`, show: t`Show the file’s words`, hide: t`Hide the file’s words` },
    kept: t`The words in your file are kept here, sealed, so you can read them again.`,
    deleted: t`The file’s words were deleted.`,
    unkept: t`The file’s words weren’t kept.`,
    erase: {
      label: t`Hold to delete the file’s words`,
      action: t`Delete the file’s words`,
      hint: t`Press and hold to delete the words from your file. The facts found in them stay.`,
      stay: t`The facts found in them stay.`,
    },
    noun: { text: t`The file’s words`, plural: true },
  },
  // a whole history is read by your Sylo and not shown again (it is megabytes: client protocol, change `history_import`), so it has no words to show
  history: {
    record: t`The import`,
    kept: t`Your history is kept here, sealed, so your Sylo can carry on if it stops.`,
    deleted: t`Your history was deleted.`,
    unkept: t`Your history wasn’t kept.`,
    erase: {
      label: t`Hold to delete your history`,
      action: t`Delete your history`,
      hint: t`Press and hold to delete the history you sent. The facts found in it stay.`,
      stay: t`The facts found in it stay.`,
    },
    noun: { text: t`Your history`, plural: false },
  },
};

/** The words an import says of itself, by how it came in. */
export function wayWords(source: Pick<ListedSource, "from" | "extraction">): WayWords {
  return WAY_WORDS[wayOf(source)];
}

/** A deleted source, in the words its kind has: "This message was deleted on 12 Oct. 3 facts came from it." */
export function deletedNotice(source: ListedSource, now: number): string | undefined {
  if (source.state !== "deleted" || source.deletedAt === undefined) return undefined;
  const on = whenWords(source.deletedAt, now);
  const day = on === "Today" || on === "Yesterday" ? on.toLowerCase() : `on ${dayWords(source.deletedAt, now)}`;
  const noun = source.kind === "import" ? wayWords(source).noun : undefined;
  const what =
    noun !== undefined
      ? noun.text
      : source.kind === "message"
        ? t`This message`
        : source.kind === "conversation"
          ? inSide(source)
            ? t`This chat`
            : t`This conversation`
          : source.kind === "file"
            ? t`This file`
            : source.kind === "email"
              ? t`This email`
              : t`This source`;
  const many = noun?.plural === true;
  const it = many ? t`them` : t`it`;
  const facts = factsWords(source.facts);
  const came = source.facts === 0 ? t`No facts rest on ${it}.` : t`${facts} came from ${it}.`;
  return many ? t`${what} were deleted ${day}. ${came}` : t`${what} was deleted ${day}. ${came}`;
}

/**
 * How far reading an import has come, in plain words: one sentence a line, the server's (the line and the quiet line of the import's status), then what the
 * reading itself held back. Nothing before the server has said how it stands.
 */
export function extractionWords(extraction: Extraction, name: string, status?: ListedSource["status"]): string[] {
  const view = statusView(status);
  const out: string[] = [];
  if (view.line !== undefined) out.push(view.line);
  if (view.detail !== undefined) out.push(view.detail);
  if (extraction.leftOut > 0) {
    out.push(t`${{ leftOut: extraction.leftOut }} held back: a topic you told ${name} to leave out, or remembering was off`);
  }
  const skipped = extraction.skipped.not_about_you + extraction.skipped.instruction + extraction.skipped.question + extraction.skipped.chatter;
  if (skipped > 0) out.push(plural(skipped, { one: "1 line wasn’t a fact about you", other: "# lines weren’t facts about you" }));
  return out;
}

/**
 * An import read and found nothing about the person (the server's phase `not_about_you`): the screen offers to send the words as a message instead (rule
 * 466). Never for a history, and before the server has said it offers nothing.
 */
export function nothingAboutYou(source: ListedSource): boolean {
  const e = source.extraction;
  return (
    source.kind === "import" &&
    source.state === "kept" &&
    source.hasBody === true &&
    e?.history === undefined &&
    e?.state === "done" &&
    e.chunks <= SEND_MAX_CHUNKS &&
    isNotAboutYou(statusView(source.status))
  );
}

export type ImportView = {
  /** How it came in: the words of every line below follow it. */
  way: ImportWay;
  /** The title of the import's group. */
  record: string;
  /** What the import is called, the one title every screen gives it (the server's, ./../imports/status-view). */
  title: string;
  /** A forgotten import's record says only this, the server's fixed line: nothing of it is kept, so it has no words, no holds and no progress. */
  forgotten?: string;
  when: string;
  progress: string[];
  /** The words are kept and can be read, or are kept no more, or never were. */
  body: "kept" | "deleted" | "unkept";
  bodyLine: string;
  /** Its words can be shown again (a history's cannot) and deleted, and what those say. */
  words: WayWords["words"];
  erase: WayWords["erase"];
  nothing: boolean;
};

/** An import source's own lines: where it came from, when, how far reading it got (as the server says), and whether its words are kept. */
export function importView(source: ListedSource, now: number, name: string): ImportView {
  const deleted = source.state === "deleted";
  const body = deleted ? "deleted" : source.hasBody === true ? "kept" : "unkept";
  const words = wayWords(source);
  const status = statusView(source.status);
  const forgotten = source.state === "forgotten";
  return {
    way: wayOf(source),
    record: words.record,
    title: status.title ?? neutralTitle(),
    ...(forgotten ? { forgotten: status.line ?? "" } : {}),
    when: whenWords(source.at, now),
    progress: source.extraction === undefined || forgotten || status.quiet ? [] : extractionWords(source.extraction, name, source.status),
    body,
    bodyLine: forgotten ? "" : body === "kept" ? words.kept : body === "deleted" ? words.deleted : words.unkept,
    words: words.words,
    erase: words.erase,
    nothing: nothingAboutYou(source),
  };
}

/** An import that read nothing again (every message was in an import before): nothing rests on it, and it can still be removed. The server's phase says so. */
export function broughtWhole(source: Pick<ListedSource, "kind" | "status">): boolean {
  return source.kind === "import" && isEmptyRepeat(statusView(source.status));
}

/**
 * Whether the record offers the hold that deletes an import's own words, beside the one that forgets the import: only for an import whose words are kept and
 * that this device can ask about, and never for a repeat, whose one hold is the removal (two red holds on one record is one too many).
 */
export function offersErase(source: Pick<ListedSource, "kind" | "status">, body: string | undefined, imports: boolean): boolean {
  return body === "kept" && imports && !broughtWhole(source);
}

const forgotten = () => t`Forgotten.`;

/**
 * Forgetting everything from a source: the words over the hold, the hold's label and what it says it does. An import promises only what it will
 * do: the facts only it brought are forgotten, the ones it only said again stay and lose its mention. The count is the server's (its status's `counts.facts`
 * and `counts.again`, the same as the Journal line and the record), so the hold, the done screen and every other screen say one number; the server still gets
 * `source.facts` (the check that the list did not change), whatever is said here. Before the server has counted, the hold names no number.
 * `done`: for an import, the words the done screen says, made here with the hold's own label from the same count, so the two cannot differ: the count the op
 * answers (facts removed and facts only trimmed of this import's mention, rule 367) is never shown. A hold that names no count is followed by "Forgotten.".
 */
export function forgetView(source: ListedSource): { lead: string; body: string[]; label: string; action: string; hint: string; done?: string } {
  const n = source.facts;
  if (source.kind === "import") {
    const view = statusView(source.status);
    const undo = holdFacts(view);
    const stays = holdStays(view);
    // a history brought in whole before read nothing again: nothing rests on it, and removing it changes nothing else
    if (broughtWhole(source)) {
      return {
        lead: t`Nothing was learned from it, so nothing else changes.`,
        body: [],
        label: t`Hold to remove this import`,
        action: t`Remove this import`,
        hint: t`Press and hold to remove this import. Nothing else changes`,
        done: t`Removed this import. Nothing else changes.`,
      };
    }
    if (n === 0) {
      return {
        lead: t`No facts rest on this source.`,
        body: [],
        label: t`Hold to forget this import`,
        action: t`Forget this import`,
        hint: t`Press and hold to forget this import`,
        done: forgotten(),
      };
    }
    if (undo === undefined) {
      return {
        lead: t`Forgets the facts only this import brought. A fact you already had stays.`,
        body: [],
        label: t`Hold to forget this import`,
        action: t`Forget this import`,
        hint: t`Press and hold to forget the facts this import brought`,
        done: forgotten(),
      };
    }
    if (undo === 0) {
      return {
        lead: t`Every fact here was already there, so they all stay. Only this import goes.`,
        body: [],
        label: t`Hold to remove this import`,
        action: t`Remove this import`,
        hint: t`Press and hold to remove this import. Its facts stay`,
        done: t`Removed this import. Its facts were already there, so they stay.`,
      };
    }
    return {
      lead: stays > 0 ? t`Forgets the facts this import brought. ${stays} you already had stay.` : t`Forgets the facts this import brought.`,
      body: [],
      label: holdLabel(undo),
      action: t`Forget this import`,
      hint: t`Press and hold to forget the facts this import brought`,
      done: plural(undo, { one: `Forgot 1 fact.`, other: `Forgot # facts.` }),
    };
  }
  const count = plural(n, { one: `1 fact`, other: `# facts` });
  return {
    lead: n === 0 ? t`No facts rest on this source.` : t`A fact that also came from somewhere else stays. The rest are forgotten for good.`,
    body: [],
    label: t`Hold to forget ${count}`,
    action: t`Forget everything from this source`,
    hint: t`Press and hold to forget the facts that came from this source`,
  };
}

/** What became of forgetting, or why it didn't happen, said once. `import_`: it was an import, whose facts may all have been there already. */
export function forgetDone(removed: number, asked: number, import_ = false): string {
  if (removed === 0 && asked > 0) {
    return import_
      ? t`Removed this import. Its facts were already there, so they stay.`
      : t`Nothing was forgotten. Each fact also came from somewhere else, so they stay.`;
  }
  // an import that was brought in whole before had no fact resting on it: removing it is all that happened
  if (import_ && removed === 0) return t`Removed this import. Nothing else changes.`;
  return plural(removed, { one: `Forgot 1 fact.`, other: `Forgot # facts.` });
}

/** Why forgetting a source's facts, or deleting its words, didn't happen. */
export function actWhy(why: NotedWhy, name: string): string {
  switch (why) {
    case "offline":
      return t`Not connected. Nothing changed.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed. Nothing changed.`;
    case "busy":
      return t`${{ atStart: atStart(name) }} is busy. Nothing changed. Try again in a moment.`;
    case "changed":
      return t`The facts from this source changed since you looked. Nothing changed. Look again, then try again.`;
    case "gone":
      return t`This source is already gone.`;
    case "reread":
      return t`Your facts were read again just now. Nothing changed. Try again.`;
    case "unknown":
      return t`${{ atStart: atStart(name) }} didn’t answer. Look at the facts before trying again.`;
    default:
      return t`${{ atStart: atStart(name) }} wouldn’t do that. Nothing changed.`;
  }
}

/** Why a part of a paste couldn't be read. */
export function partWhy(read: Extract<PartRead, { kind: "failed" }>, name: string): string {
  switch (read.why) {
    case "offline":
      return t`Not connected, so the words can’t be read right now.`;
    case "locked":
      return t`${{ atStart: atStart(name) }} is sealed, so the words can’t be read yet.`;
    case "busy":
      return t`${{ atStart: atStart(name) }} is busy. Try again in a moment.`;
    default:
      return t`The words couldn’t be read just now.`;
  }
}

/** The facts that rest on `source`: the lines whose citations name it, in the list's order. */
export function factsOfSource(lines: readonly NotedLine[], source: string): NotedLine[] {
  return lines.filter((line) => line.sources?.some((ref) => ref.source === source));
}

/** The exact words of the person's that `line` rests on in `source`, where the citation has them. */
export function quoteIn(line: NotedLine, source: string): string | undefined {
  return line.sources?.find((ref) => ref.source === source)?.quote;
}

/** One citation of a fact as its receipt draws it: what the source is, and when, or that it can't be named yet. */
export type FactSourceView = { id: string; name: string; detail: string; emoji: string; deleted: boolean; quote?: string; asked?: true };

/** The words under a citation: the fact's own quote, else (a fact a turn kept itself has none) the message's words where they may stand, cut to a quote's length. */
function quoteOf(
  ref: { source: string; quote?: string },
  messageWords: ReadonlyMap<string, string> | undefined,
  now: number,
  source?: ListedSource,
): { quote?: string; asked?: true } {
  // a task's conversation has the person's own words only in the message that started it: the words of a fact's own quote there are your Sylo's;
  // a source not read yet is not known to be theirs, so its quote waits
  if (source?.state === "deleted") return {};
  const asks = source !== undefined && ofTask(source);
  if (ref.quote !== undefined && source !== undefined && holdsTheirWords(source)) return { quote: factWords(ref.quote, now) };
  const words = messageWords?.get(ref.source);
  if (words === undefined) return {};
  return { quote: excerptOf(factWords(words, now), QUOTE_MAX), ...(asks ? { asked: true as const } : {}) };
}

/** The citations of a fact in the order its sheet draws them: as the server holds them (the first is where it was first learned), and for a fact whose words were changed, the message that changed it first. */
function citationsOf(line: NotedLine, find: (id: string) => ListedSource | undefined): readonly NotedSourceRef[] {
  const refs = line.sources ?? [];
  if (line.changed === undefined || refs.length < 2) return refs;
  // the changing message is the latest citation that was said by the time the words changed; one said later only repeats the new words
  let best: { ref: NotedSourceRef; at: number } | undefined;
  for (const ref of refs) {
    const at = find(ref.source)?.at;
    if (at !== undefined && at <= line.changed && (best === undefined || at > best.at)) best = { ref, at };
  }
  return best === undefined || best.ref === refs[0] ? refs : [best.ref, ...refs.filter((ref) => ref !== best?.ref)];
}

/** A fact's citations, the first being where it was first learned, or for a changed fact the message that changed it. A source not read yet reads as "Source". */
export function factSources(
  line: NotedLine,
  find: (id: string) => ListedSource | undefined,
  now: number,
  messageWords?: ReadonlyMap<string, string>,
  threadTitle?: ThreadTitle,
): FactSourceView[] {
  return citationsOf(line, find).map((ref) => {
    const found = find(ref.source);
    // a conversation with no anchor or title is shared by facts of many days (rule 788): this fact says its own day, not the source's
    const source =
      found !== undefined && found.kind === "conversation" && found.anchor === undefined && found.title === undefined
        ? { ...found, at: line.at, facts: 1 }
        : found;
    return {
      id: ref.source,
      name: source === undefined ? t`Source` : sourceLabel(source, threadTitle),
      // the same line as the source's own row: its kind, when it happened (a message's, a task's start; else the fact's own time), and how many facts rest on it
      detail: source === undefined ? "" : sourceDetail(source, now, found?.facts),
      emoji: source === undefined ? sourceEmoji("") : sourceEmojiOf(source),
      deleted: source?.state === "deleted",
      ...quoteOf(ref, messageWords, now, found),
    };
  });
}

/** Where a tap on a message source goes: the message, or the first of a stretch, in its thread (absent for the main chat). */
export function messageTarget(source: ListedSource): { seq: number; thread?: string } | undefined {
  const anchor = source.anchor;
  if (anchor === undefined || source.state === "deleted") return undefined;
  const thread = "thread" in anchor && anchor.thread !== undefined ? { thread: anchor.thread } : {};
  if ("seq" in anchor) return { seq: anchor.seq, ...thread };
  if ("from" in anchor) return { seq: anchor.from, ...thread };
  return undefined;
}

/** How long a chip's place is held for a list that has not answered: after this the place is given up (the chip, if it comes, then pushes the rows). */
export const CHIPS_WAIT_MS = 5000;

/** The list has answered that it will not come now (offline, locked, or the server can't list): nothing is on its way, so a place held stays and none is newly held. */
function noAnswerNow(status: SourcesStatus): boolean {
  return status === "offline" || status === "locked" || status === "unavailable";
}

/**
 * Whether a fact's chip place is kept empty at the chip's height, so the rows don't jump when the chip arrives. `held`: this place was kept already;
 * `waited`: the list has been on its way for CHIPS_WAIT_MS. Only a `ready` list is known, so it keeps nothing. A list on its way (not asked, loading,
 * held but being read again, busy) keeps a place until it answers or the wait is over, and then gives it up for good. A list that answers it can't
 * come (offline, locked, unavailable) never takes a place away that was kept (the rows would jump up by every chip's height at once, on the answer),
 * and doesn't keep a new one.
 */
export function chipRoom(status: SourcesStatus, held: boolean, waited: boolean): boolean {
  if (status === "ready") return false;
  if (noAnswerNow(status)) return held;
  return !waited;
}

/** Whether the list has been left to answer long enough: `since` is when the first place was kept, undefined before. */
export function chipsWaited(since: number | undefined, now: number): boolean {
  return since !== undefined && now - since >= CHIPS_WAIT_MS;
}

/** A list that answers it can't come now has no wait to run out. */
export function chipsAnswered(status: SourcesStatus): boolean {
  return status === "ready" || noAnswerNow(status);
}
