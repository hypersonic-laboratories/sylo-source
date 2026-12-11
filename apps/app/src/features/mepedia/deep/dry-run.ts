/**
 * The dry run of a bundle: what would come over, what is found but not moved, and what was left out, in counts and fixed words, before anything is
 * sent or spent. Never a word the person wrote: a name in a file is a label, and none is shown here.
 *
 *   const run = dryRun(bundle, history);   // { comes: [{ kind: "memory", title, line }], later, notes, canBring, reading }
 *
 * What is carried and what is only counted is the two lists below: a kind moves from `LATER` to a row of its own when a later step carries it,
 * so the screen never promises more than the build does.
 */
import { plural, t } from "@lingui/core/macro";

import { count as number } from "@/i18n/format";

import { type Absent, type Bundle, contentLines, type Part } from "./bundle";
import type { History } from "./history";
import { type Cover, estimateWords, monthOf } from "./words";

export type Row = { readonly kind: string; readonly title: string; readonly line: string };

export type DryRun = {
  /** What goes to your Sylo to read now. */
  readonly comes: readonly Row[];
  /** What the pack holds that this version does not carry yet. */
  readonly later: readonly Row[];
  /** Plain lines under the lists: what the pack could not get and what was left out. */
  readonly notes: readonly string[];
  /** How it is read, in a line (`readingLines` adds how long it takes and what the plan makes of it). */
  readonly reading: readonly string[];
  /** The messages that would be read: what the time and the plan's cover are worked out from (0 where there is nothing to bring). */
  readonly messages: number;
  /** Whether there is anything to send. */
  readonly canBring: boolean;
};

/** What the pack could not get, in the words a sentence takes ("memory", "daily notes"): a function, so the words follow the language. */
function absentWord(each: Absent): string {
  switch (each) {
    case "memory":
      return t`memory`;
    case "journal":
      return t`daily notes`;
    case "people":
      return t`people pages`;
    case "schedules":
      return t`scheduled tasks`;
    case "hooks":
      return t`event triggers`;
    case "feed":
      return t`feed instructions`;
    case "connectors":
      return t`connected apps`;
    case "logins":
      return t`saved logins`;
    case "goals":
      return t`goals`;
    case "skills":
      return t`skills`;
    case "files":
      return t`files`;
    case "other":
      return t`something else`;
  }
}

const MEMORY_TOPICS = new Set(["memory", "about_you", "goal", "shopping", "notes"]);

/** "a", "a and b", "a, b and c": the last two joined by the language's own word. */
function joinWords(words: readonly string[]): string {
  const last = words[words.length - 1] ?? "";
  if (words.length <= 1) return last;
  const rest = words.slice(0, -1).join(", ");
  return t`${rest} and ${last}`;
}

function megabytes(bytes: number): string {
  if (bytes < 1024 * 1024) return t`under 1 MB`;
  const mb = number(Math.round(bytes / (1024 * 1024)));
  return t`${mb} MB`;
}

function count<T extends Part["kind"]>(parts: readonly Part[], kind: T): Extract<Part, { kind: T }>[] {
  return parts.filter((part): part is Extract<Part, { kind: T }> => part.kind === kind);
}

function memoryLine(lines: number, files: number): string {
  const l = plural(lines, { one: "# line", other: "# lines" });
  const f = plural(files, { one: "# file", other: "# files" });
  return t`${l} about you, from ${f}`;
}

function peopleLine(pages: number): string {
  return plural(pages, { one: "# page about the people and groups in your life", other: "# pages about the people and groups in your life" });
}

function journalLine(dayCount: number, first: string | undefined, last: string | undefined, lineCount: number): string {
  const d = plural(dayCount, { one: "# day", other: "# days" });
  const l = plural(lineCount, { one: "# line", other: "# lines" });
  if (first === undefined || last === undefined) return t`${d}, ${l}`;
  if (first.slice(0, 7) === last.slice(0, 7)) {
    const month = monthOf(last);
    return t`${d}, ${month}, ${l}`;
  }
  const from = monthOf(first);
  const to = monthOf(last);
  return t`${d}, ${from} to ${to}, ${l}`;
}

function chatsLine(messages: number, talks: number): string {
  const m = plural(messages, { one: "# message", other: "# messages" });
  const c = plural(talks, { one: "# chat", other: "# chats" });
  return t`${m} from you in ${c}`;
}

function foundLine(n: number): string {
  const found = number(n);
  return t`${found} found`;
}

function filesLine(files: number, size: string): string {
  const f = plural(files, { one: "# file", other: "# files" });
  return t`${f}, ${size}`;
}

export function dryRun(bundle: Bundle, history: History): DryRun {
  const comes: Row[] = [];
  const later: Row[] = [];
  const notes: string[] = [];
  const texts = count(bundle.parts, "memory_text");

  const memory = texts.filter((part) => MEMORY_TOPICS.has(part.topic));
  const lines = memory.reduce((n, part) => n + contentLines(part.text), 0);
  if (lines > 0) comes.push({ kind: "memory", title: t`Memory`, line: memoryLine(lines, memory.length) });

  const people = texts.filter((part) => part.topic === "person" || part.topic === "group");
  if (people.length > 0) comes.push({ kind: "people", title: t`People`, line: peopleLine(people.length) });

  const notesOfDays = count(bundle.parts, "dated_text");
  if (notesOfDays.length > 0) {
    const days = [...new Set(notesOfDays.map((part) => part.day))].sort();
    const first = days[0];
    const last = days[days.length - 1];
    const total = notesOfDays.reduce((n, part) => n + part.lines.length, 0);
    comes.push({ kind: "journal", title: t`Daily notes`, line: journalLine(days.length, first, last, total) });
  }

  const chats = count(bundle.parts, "chat");
  if (chats.length > 0) {
    // what is sent, not what the export held: a message that was only a secret-looking line is not counted
    const messages = chats.reduce((n, part) => n + part.taken.talks.reduce((m, talk) => m + talk.said.length, 0), 0);
    const talks = chats.reduce((n, part) => n + part.taken.talks.filter((talk) => talk.said.length > 0).length, 0);
    if (messages > 0) comes.push({ kind: "chats", title: t`Chats`, line: chatsLine(messages, talks) });
  }

  const schedules = count(bundle.parts, "schedule");
  if (schedules.length > 0) later.push({ kind: "schedules", title: t`Scheduled tasks and reminders`, line: foundLine(schedules.length) });
  const settings = count(bundle.parts, "instructions");
  if (settings.length > 0) later.push({ kind: "settings", title: t`Muse’s personality, name and morning wishes`, line: t`Found` });
  const files = count(bundle.parts, "file");
  if (files.length > 0) later.push({ kind: "files", title: t`Files`, line: filesLine(files.length, megabytes(files.reduce((n, part) => n + part.bytes, 0))) });
  const skills = count(bundle.parts, "skill");
  if (skills.length > 0) later.push({ kind: "skills", title: t`Skills`, line: plural(skills.length, { one: "# skill found", other: "# skills found" }) });
  const hooks = count(bundle.parts, "hook");
  if (hooks.length > 0)
    later.push({
      kind: "hooks",
      title: t`Event triggers`,
      line: plural(hooks.length, { one: "# trigger found. Sylo has no event triggers", other: "# triggers found. Sylo has no event triggers" }),
    });
  const connectors = count(bundle.parts, "connector");
  if (connectors.length > 0)
    later.push({
      kind: "connectors",
      title: t`Connected apps`,
      line: plural(connectors.length, { one: "# app. You connect them again in Sylo", other: "# apps. You connect them again in Sylo" }),
    });
  const sites = count(bundle.parts, "login_site");
  if (sites.length > 0)
    later.push({
      kind: "logins",
      title: t`Saved logins`,
      line: plural(sites.length, {
        one: "# site. Passwords never leave Muse: add them in Vault on your phone",
        other: "# sites. Passwords never leave Muse: add them in Vault on your phone",
      }),
    });

  if (bundle.absent.length > 0) {
    const missing = joinWords(bundle.absent.map(absentWord));
    notes.push(t`Muse couldn’t pack your ${missing}.`);
  }
  if (bundle.packed.too_big > 0) {
    notes.push(plural(bundle.packed.too_big, { one: "Muse left behind # file over 10 MB.", other: "Muse left behind # files over 10 MB." }));
  }
  if (bundle.packed.secret > 0) {
    notes.push(
      plural(bundle.packed.secret, { one: "Muse left behind # file that looked like secrets.", other: "Muse left behind # files that looked like secrets." }),
    );
  }
  const unsafe = bundle.left.files.secret + bundle.left.files.unsafe + bundle.left.files.link + bundle.left.files.zip_bomb;
  if (unsafe > 0) {
    notes.push(
      plural(unsafe, {
        one: "# file was left out because it looked like secrets or wasn’t safe to open.",
        other: "# files were left out because they looked like secrets or weren’t safe to open.",
      }),
    );
  }
  const unreadable = bundle.left.files.too_big + bundle.left.files.damaged;
  if (unreadable > 0)
    notes.push(plural(unreadable, { one: "# file couldn’t be opened: too big or damaged.", other: "# files couldn’t be opened: too big or damaged." }));
  if (bundle.left.lines > 0) {
    notes.push(
      plural(bundle.left.lines, {
        one: "# line left out because it looked like a password, key or card number.",
        other: "# lines left out because they looked like passwords, keys or card numbers.",
      }),
    );
  }

  const canBring = history.messages > 0;
  const reading: string[] = [];
  if (canBring) {
    reading.push(t`Sylo reads all of it, oldest first, and dates every fact by the day it was said.`);
  } else reading.push(t`There is nothing here that can come over yet.`);
  return { comes, later, notes, reading, messages: canBring ? history.messages : 0, canBring };
}

/** The lines about how it is read: how, then how long it takes and whether the plan covers it (`cover`: the plan's, where the app knows it). */
export function readingLines(run: Pick<DryRun, "reading" | "messages" | "canBring">, cover?: Cover): string[] {
  return run.canBring ? [...run.reading, estimateWords(run.messages, cover)] : [...run.reading];
}
