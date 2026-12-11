/**
 * The file "Export notes" hands over, made on this device from the lines listed: nothing is asked of your Sylo for it, and nothing but
 * the lines given goes in. Plain functions, so the file can be read here and checked without a screen.
 *
 *   const file = exportFile(lines, "markdown", now);   // { name, mime, text }
 *
 * - Markdown is for reading: the lines under their topics, newest first, each with who or what it is about, who wrote it and when.
 * - JSON is for a program: every line with its members as they are, its subjects among them, in a shape a later import can read back
 *   (./import-lines reads its words, and who or what each is about).
 * - Markdown says each day as this device's calendar has it, the days the list itself shows; JSON gives each moment exactly, in UTC,
 *   so it reads the same wherever it is opened.
 * - A line removed before the export was made is not among the lines given, so it is in neither file.
 */
import { i18n } from "@/i18n";

import { fullDate, KIND_WORD } from "../words";
import type { NotedFormat, NotedLine } from "./source";

export type ExportFile = { name: string; mime: string; text: string };

/** The JSON file's `format`, and the version of its shape. */
export const EXPORT_FORMAT = "sylo-notes";
export const EXPORT_VERSION = 1;

const two = (n: number): string => String(n).padStart(2, "0");

/** "Sep 12, 2026", by this device's calendar, written the way the app's language writes a day (English keeps the app's own words). */
function dayOf(ms: number): string {
  return i18n.locale === "en" ? fullDate(ms) : i18n.date(ms, { year: "numeric", month: "short", day: "numeric" });
}

/** "2026-09-12", by this device's calendar: the file's name sorts by it. */
function stampOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// The file keeps its English words (title, counts, who wrote it, kinds): ./import-lines reads an export back by them. Only the days follow the language.
function countWords(n: number): string {
  return n === 1 ? "1 note" : `${n} notes`;
}

function whoWords(line: NotedLine): string {
  if (line.by === "you") return "You wrote this";
  if (line.by === "import") return line.from ? `Brought in from ${line.from}` : "Brought in";
  return "Noted by your Sylo";
}

/** Who or what a line is about, as the Markdown says it under the line: "_About Ana (person) · Lisbon (place)_", or nothing for none. */
export function aboutLine(line: NotedLine): string | undefined {
  if (line.about === undefined || line.about.length === 0) return undefined;
  return `_About ${line.about.map((subject) => `${subject.name} (${KIND_WORD[subject.kind].toLowerCase()})`).join(" · ")}_`;
}

/** A line as a list item: its own line breaks kept, each later line set under the first so the item stays one item. */
function itemOf(line: NotedLine): string {
  const [first = "", ...rest] = line.text.split(/\r\n|\r|\n/);
  const changed = line.changed === undefined ? "" : `, changed ${dayOf(line.changed)}`;
  const about = aboutLine(line);
  return [
    `- ${first}`,
    ...rest.map((each) => `  ${each}`),
    ...(about === undefined ? [] : [`  ${about}`]),
    `  _${whoWords(line)}, ${dayOf(line.at)}${changed}_`,
  ].join("\n");
}

/** The lines as Markdown: a title, how many and when, then each topic's lines (the ones with no topic first), newest first. */
export function exportMarkdown(lines: readonly NotedLine[], now: number): string {
  const head = `# Mepedia notes\n\n${countWords(lines.length)}, exported ${dayOf(now)}.`;
  const untitled = lines.filter((line) => line.topic === undefined);
  const topics = [...new Set(lines.flatMap((line) => (line.topic === undefined ? [] : [line.topic])))].sort((a, b) => a.localeCompare(b));
  const parts = [head];
  if (untitled.length > 0) parts.push(untitled.map(itemOf).join("\n"));
  for (const topic of topics) {
    parts.push(
      `## ${topic}\n\n${lines
        .filter((line) => line.topic === topic)
        .map(itemOf)
        .join("\n")}`,
    );
  }
  // a blank line between the title, each list and each heading
  return `${parts.join("\n\n")}\n`;
}

/**
 * The lines as JSON: each with its words, who wrote it and when, and its topic, source and subjects where it has them (`about`: each a
 * name and a kind, the main one first). Ids stay out: they name nothing outside this app.
 */
export function exportJson(lines: readonly NotedLine[], now: number): string {
  const notes = lines.map((line) => ({
    text: line.text,
    by: line.by,
    at: new Date(line.at).toISOString(),
    ...(line.changed === undefined ? {} : { changed: new Date(line.changed).toISOString() }),
    ...(line.topic === undefined ? {} : { topic: line.topic }),
    ...(line.from === undefined ? {} : { from: line.from }),
    ...(line.about === undefined || line.about.length === 0 ? {} : { about: line.about.map(({ name, kind }) => ({ name, kind })) }),
  }));
  return `${JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, exported: new Date(now).toISOString(), notes }, null, 2)}\n`;
}

/** The file for `format`: its name carries the day, so two exports don't share one. */
export function exportFile(lines: readonly NotedLine[], format: NotedFormat, now: number): ExportFile {
  const stem = `Mepedia notes ${stampOf(now)}`;
  return format === "markdown"
    ? { name: `${stem}.md`, mime: "text/markdown", text: exportMarkdown(lines, now) }
    : { name: `${stem}.json`, mime: "application/json", text: exportJson(lines, now) };
}
