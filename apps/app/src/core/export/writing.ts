// The export's words: the README, each conversation file, the notes as Mepedia's own export writes them, and the Unlock Log as a list.
// Plain functions, so every file can be read and checked without a device. Days and times are this device's calendar's, as the app shows
// them; the JSON lines give each moment exactly, in UTC.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { formatDate } from "@sylo/mepedia/infobox";
import { uiMessagePlainText } from "@sylo/protocol/client/ui";
import type { ExportNote, ExportPage, NoteBy } from "./payloads.ts";

const two = (n: number): string => String(n).padStart(2, "0");

/** "Sep 12, 2026", by this device's calendar: the one way Mepedia writes a day (`formatDate`). */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return formatDate({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
}

/** A day in the language the person reads the file in ("Sep 12, 2026", "2026년 9월 12일"), by this device's calendar. The notes keep `dayOf`: their format is read back by English words. */
function dayShown(ms: number): string {
  return i18n.date(ms, { year: "numeric", month: "short", day: "numeric" });
}

/** "Sep 12, 2026, 09:14", by this device's calendar, the day in the person's language and the time on a 24-hour clock. */
export function momentOf(ms: number): string {
  const d = new Date(ms);
  return `${dayShown(ms)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "2026-09-12", by this device's calendar: the file's name sorts by it. */
export function stampOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** What the archive is called: the day it was made, so two exports don't share a name. */
export function archiveName(now: number): string {
  return `Sylo export ${stampOf(now)}.zip`;
}

/** A moment as the JSON lines give it. */
export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/** A title as part of a file's name: letters, digits, spaces and dashes, at most 40 characters; empty when nothing of it is left. */
export function slugOf(title: string): string {
  return title
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

/** The conversation file of a thread: `main.md`, or the side chat's title (or "Side chat") and its id, so two never share a name. */
export function conversationFile(thread: string | undefined, title: string | undefined, earlier: number): string {
  const folder = earlier === 0 ? "conversation/" : `conversation/earlier-${earlier}/`;
  if (thread === undefined) {
    return `${folder}main.md`;
  }
  const slug = title === undefined ? "" : slugOf(title);
  return `${folder}${slug === "" ? "Side chat" : slug} (${thread}).md`;
}

/** The head of a conversation file. */
export function conversationHead(input: {
  readonly thread: string | undefined;
  readonly title: string | undefined;
  readonly name: string;
  readonly earlier: number;
}): string {
  const { name } = input;
  const title = input.title ?? t`untitled`;
  const what = input.thread === undefined ? t`Your conversation with ${name}` : t`Side chat: ${title}`;
  const when = input.earlier === 0 ? "" : `\n\n${t`From an earlier start of ${name}: what it kept before its storage started over.`}`;
  return `# ${what}${when}\n\n`;
}

/**
 * One message as the file reads it: who, when, then its words; then the reactions on it, where this device knows them. A block your Sylo
 * laid out (`sylo-ui`) is written as its plain text (client protocol, rule 274), so the file reads as the chat showed it.
 */
export function messageBlock(input: {
  readonly from: "person" | "sylo";
  readonly at: number;
  readonly text: string;
  readonly name: string;
  readonly reaction?: string | undefined;
  readonly syloReaction?: string | undefined;
}): string {
  const { name } = input;
  const who = input.from === "person" ? t`You` : name;
  const reactions = [
    ...(input.reaction === undefined ? [] : [t`You reacted ${input.reaction}`]),
    ...(input.syloReaction === undefined ? [] : [t`${name} reacted ${input.syloReaction}`]),
  ];
  const tail = reactions.length === 0 ? "" : `\n\n_${reactions.join(" · ")}_`;
  const words = input.from === "sylo" ? uiMessagePlainText(input.text) : input.text;
  return `**${who}** · ${momentOf(input.at)}\n\n${words}${tail}\n\n`;
}

// --- The notes, as Mepedia's own export writes its Markdown (features/mepedia/noted/export.ts): a test holds the two to the same text.

// The file format keeps its old word: Mepedia reads exported files back by it.
function countWords(n: number): string {
  return n === 1 ? "1 note" : `${n} notes`;
}

function whoWords(by: NoteBy, from: string | undefined): string {
  if (by === "you") {
    return "You wrote this";
  }
  if (by === "import") {
    return from === undefined ? "Brought in" : `Brought in from ${from}`;
  }
  return "Noted by your Sylo";
}

/** Each kind's word as Mepedia's export says it in brackets (features/mepedia/words.ts KIND_WORD, lower case); a kind it doesn't know, as kept. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  person: "person",
  pet: "pet",
  org: "organization",
  project: "project",
  place: "place",
  event: "event",
  decision: "decision",
  concept: "idea",
  work: "work",
  interest: "interest",
};

/** Who or what a note is about, as Mepedia's export says it under the note: "_About Ana (person) · Lisbon (place)_", or nothing for none. */
function aboutLine(note: ExportNote): string | undefined {
  if (note.about === undefined || note.about.length === 0) {
    return undefined;
  }
  return `_About ${note.about.map((subject) => `${subject.name} (${KIND_WORDS[subject.kind] ?? subject.kind})`).join(" · ")}_`;
}

function itemOf(note: ExportNote): string {
  const [first = "", ...rest] = note.text.split(/\r\n|\r|\n/);
  const changed = note.changed === undefined ? "" : `, changed ${dayOf(note.changed)}`;
  const about = aboutLine(note);
  return [
    `- ${first}`,
    ...rest.map((each) => `  ${each}`),
    ...(about === undefined ? [] : [`  ${about}`]),
    `  _${whoWords(note.by, note.from)}, ${dayOf(note.at)}${changed}_`,
  ].join("\n");
}

/** Newest first, as Mepedia lists them. */
export function notesInOrder(notes: readonly ExportNote[]): ExportNote[] {
  return [...notes].sort((a, b) => b.at - a.at || b.id - a.id);
}

/** The notes as Markdown: a title, how many and when, then each topic's notes (the ones with no topic first), in the order given. */
export function notesMarkdown(notes: readonly ExportNote[], now: number): string {
  const head = `# Mepedia notes\n\n${countWords(notes.length)}, exported ${dayOf(now)}.`;
  const untitled = notes.filter((note) => note.topic === undefined);
  const topics = [...new Set(notes.flatMap((note) => (note.topic === undefined ? [] : [note.topic])))].sort((a, b) => a.localeCompare(b));
  const parts = [head];
  if (untitled.length > 0) {
    parts.push(untitled.map(itemOf).join("\n"));
  }
  for (const topic of topics) {
    parts.push(
      `## ${topic}\n\n${notes
        .filter((note) => note.topic === topic)
        .map(itemOf)
        .join("\n")}`,
    );
  }
  return `${parts.join("\n\n")}\n`;
}

/** A page as its own Markdown file: its title, then its article as written, which is Markdown already. */
export function pageMarkdown(page: ExportPage): string {
  return `# ${page.title}\n\n${page.article}${page.article.endsWith("\n") || page.article === "" ? "" : "\n"}`;
}

/** One Unlock Log entry as the list says it. */
export interface LogLine {
  readonly seq: number;
  readonly at: number;
  readonly what: string;
  readonly who: string;
  readonly detail?: string;
  readonly suspect: readonly string[];
}

/** The Unlock Log as a list, newest first, or why it isn't one. */
export function unlockLogMarkdown(lines: readonly LogLine[] | string, now: number): string {
  const day = dayShown(now);
  const head = `# ${t`Your Unlock Log`}\n\n${t`Every time your data was opened, as this device checked it on ${day}.`}`;
  if (typeof lines === "string") {
    return `${head}\n\n${lines}\n`;
  }
  if (lines.length === 0) {
    return `${head}\n\n${t`Nothing is logged yet.`}\n`;
  }
  const items = lines.map((line) => {
    const detail = line.detail === undefined ? "" : `\n  ${line.detail}`;
    const suspect = line.suspect.length === 0 ? "" : `\n  **${t`Suspect:`}** ${line.suspect.join(" ")}`;
    return `- ${momentOf(line.at)}: ${line.what}\n  ${line.who}${detail}${suspect}`;
  });
  return `${head}\n\n${items.join("\n")}\n`;
}

/** A sticker as the README lists it: its name, its pack's (none for one this app doesn't know), and when it was earned. */
export interface ReadmeSticker {
  readonly name: string;
  readonly pack?: string;
  readonly at: number;
}

/** The README's list of stickers: one line each, in the order earned; nothing when none was earned. */
function stickersSection(stickers: readonly ReadmeSticker[], sylo: string): string {
  if (stickers.length === 0) {
    return "";
  }
  const items = stickers.map(({ name, pack, at }) => `- ${name}${pack === undefined ? "" : ` (${pack})`}, ${dayShown(at)}`);
  return `\n## ${t`Stickers`}\n\n${t`What you and ${sylo} have done together, in the order you earned them.`}\n\n${items.join("\n")}\n`;
}

/** What the README says each part of the archive is, and the stickers earned. */
export function readme(input: { readonly now: number; readonly device: string; readonly name: string; readonly stickers?: readonly ReadmeSticker[] }): string {
  const { name, device } = input;
  const made = momentOf(input.now);
  const fileLines = [
    t`- \`conversation/main.md\`: your conversation with ${name}, in the order it was written.`,
    t`- \`conversation/<title> (<id>).md\`: each side chat, the same way. A side chat you erased isn't here, and nor is any message an erasure took.`,
    t`- \`conversation/earlier-1/\` and on: what ${name} kept before its storage started over, if it ever did.`,
    t`- \`notes.md\`: the notes ${name} keeps about you, as Mepedia's own export writes them.`,
    t`- \`pages/<kind>/<name>.md\`: each page of Mepedia, its article as it was last written, with the facts it cites by number.`,
    t`- \`imports/<day>-<where from>-<id>.txt\`: the words you pasted for ${name} to read, as you pasted them, one file for each paste that still stands. A paste you deleted isn't here.`,
    t`- \`documents/<title>-<id>.md\`: each document ${name} wrote for you, as Markdown, as it was last written.`,
    t`- \`pictures/<page>.jpg\`: each picture you gave a page, as ${name} keeps it; \`you\` is your own page's and \`sylo\` is ${name}'s, any other is a page's id.`,
    t`- \`pictures/<id>.webp\`: each picture ${name} made for you, as it was made; \`data/documents.jsonl\` has its prompt and size.`,
    t`- \`unlock-log.md\`: every time your data was opened, as this device checked your Unlock Log.`,
    t`- \`data/*.jsonl\`: the same and more for a program, one record per line, each moment in UTC:`,
    t`  - \`messages.jsonl\`: every message in the conversation files, in the order our servers list them;`,
    t`  - \`notes.jsonl\`: every fact, of every start, with who or what it is about where it says;`,
    t`  - \`pages.jsonl\`: every page of Mepedia, of every start;`,
    t`  - \`sources.jsonl\`: where the facts were learned, one line for each message, conversation, paste or note of yours they rest on, with the file of the paste where there is one;`,
    t`  - \`profile.jsonl\`: ${name}'s name and look, what it calls you, your custom words and your Personal Info;`,
    t`  - \`keeping.jsonl\`: your setting for what ${name} keeps;`,
    t`  - \`brief.jsonl\`: your brief, the lines ${name} is given in every turn, and when a line was removed (its words aren't kept);`,
    t`  - \`autonomy.jsonl\`: the autonomy level you chose for ${name};`,
    t`  - \`stickers.jsonl\`: every sticker you earned, and when;`,
    t`  - \`journal.jsonl\`: ${name}'s journal, what it did and when, and its summary of each day;`,
    t`  - \`todos.jsonl\`: your to-dos, the ones ${name} wrote for you and your own, with when each was added and ticked;`,
    t`  - \`connections.jsonl\`: your connected accounts, as labels only;`,
    t`  - \`documents.jsonl\`: each document's title, state, size and times, and the file its words are in;`,
    t`  - \`pictures.jsonl\`: each picture of a page, its size and the file it is in;`,
    t`  - \`routines.jsonl\` and \`runs.jsonl\`: your routines (the Morning plan's with the place it looks the weather up for) and what ${name} worked on, as it last showed this device;`,
    t`  - \`devices.jsonl\`: the devices on your account;`,
    t`  - \`unlock-log.jsonl\`: the Unlock Log's entries.`,
    t`- \`internal/record-map.json\`: every kind of record ${name} keeps, and whether this file holds it.`,
    t`- \`manifest.json\`: what this file is, when and where it was made, and how many of each it holds.`,
  ];
  return `${[
    `# ${t`Your Sylo data`}`,
    t`Made on ${made}, on ${device}. Everything here was read from our servers sealed, and opened on that device with its own keys: our servers never saw any of it in the clear. This file isn't encrypted, so keep it somewhere safe.`,
    `## ${t`What each file is`}`,
    fileLines.join("\n"),
    `## ${t`What is never in it`}`,
    t`Your keys, your recovery words or their wrap, what your routines run on, the permissions your devices signed, and the tokens your connected accounts use. Some of what ${name} keeps never leaves its own storage (side chats' pins, approvals, a run's inner working): what it shows this device is here, and \`internal/record-map.json\` says which.`,
    t`Also left out: anything this device couldn't open with its keys (\`manifest.json\` counts them), what is left of a fact or a page you removed, and the reactions on all but the conversation's newest messages, which ${name} keeps in its own storage alone. Side chats' titles, your routines, what ${name} works on, its documents and your pages' pictures come from what it showed this device, so a file made while it wasn't connected has none of them.`,
  ].join("\n\n")}\n${stickersSection(input.stickers ?? [], input.name)}`;
}
