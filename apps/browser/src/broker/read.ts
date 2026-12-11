// A read's result (the browser-box spec, rule 66): the page's title, its address and its rendered text, every word the site wrote masked and
// written as rule 35 writes a name, as many whole lines as fit in one result, then as much of the next as fits. `innerText` puts a tab
// between a table's cells, which rule 35 would remove: cells are written apart and joined by ` | `, as the plain fetch's reading joins them.
import { MAX_RESULT_TEXT } from "@sylo/protocol/box/ops";
import { writtenAddress, writtenName } from "./observation.ts";

/** What a read found: the page's title and address as Chrome has them, and its text as `innerText` gives it. */
export interface ReadPage {
  readonly title: string;
  readonly url: string;
  readonly text: string;
  /** The page shows a password field, or is another company's sign-in page: it is masked the wide way. A page whose fields the box couldn't read is such a page. */
  readonly signIn?: boolean;
}

const LINE_BREAK = /\r\n|[\n\r]/;
const CUT = "…";

const codePoints = (text: string): number => {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
};

// What a text costs inside the result's JSON: a quote or a backslash is written as two code points.
const escaped = (text: string): number => codePoints(JSON.stringify(text)) - 2;

/** `read`'s result (rule 66): one JSON object of the title, the address, the lines that fit and how many lines weren't written whole. */
export function writeRead(page: ReadPage): string {
  const options = { signIn: page.signIn ?? true };
  const lines = page.text
    .split(LINE_BREAK)
    .map((line) =>
      line
        .split("\t")
        .map((cell) => writtenName(cell, Number.POSITIVE_INFINITY, options))
        .filter((cell) => cell !== "")
        .join(" | "),
    )
    .filter((line) => line !== "");
  const title = writtenName(page.title, undefined, options);
  const url = writtenAddress(page.url, options);
  // Room is counted with `more` at its largest, so the count written in the end never makes the result longer than counted.
  let room = MAX_RESULT_TEXT - codePoints(JSON.stringify({ title, url, text: "", more: lines.length }));
  const written: string[] = [];
  let whole = 0;
  for (const line of lines) {
    const separator = written.length === 0 ? 0 : 2;
    const cost = separator + escaped(line);
    if (cost > room) {
      const start = startThatFits(line, room - separator - 1);
      if (start !== "") {
        written.push(`${start}${CUT}`);
      }
      break;
    }
    written.push(line);
    whole += 1;
    room -= cost;
  }
  return JSON.stringify({ title, url, text: written.join("\n"), more: lines.length - whole });
}

// The longest start of `line` whose escaped length is at most `room`.
function startThatFits(line: string, room: number): string {
  let used = 0;
  let end = 0;
  for (const point of line) {
    const cost = escaped(point);
    if (used + cost > room) {
      break;
    }
    used += cost;
    end += point.length;
  }
  return line.slice(0, end);
}
