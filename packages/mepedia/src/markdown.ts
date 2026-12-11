// The little block structure an article needs to know about, so that what a reader sees as code is never read as a row or a heading.
// Internal: not one of the package's exports.
//
// A fenced code block opens with three or more backticks or tildes (indented at most three spaces; a backtick fence's info string holds no
// backtick) and closes with a line of the same character, at least as long, and nothing else; one never closed runs to the end of the text,
// as CommonMark has it. Inside, a `[fact ` line is code, not a row, and `## ` is code, not a section.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const SECTION_HEADING = /^##\s+\S/;

interface Fence {
  readonly char: string;
  readonly length: number;
}

function opening(line: string): Fence | undefined {
  const match = line.match(FENCE_OPEN);
  if (match === null) {
    return undefined;
  }
  const [, marker = "", info = ""] = match;
  return marker.startsWith("`") && info.includes("`") ? undefined : { char: marker.charAt(0), length: marker.length };
}

function closes(line: string, open: Fence): boolean {
  const match = line.match(FENCE_CLOSE);
  if (match === null) {
    return false;
  }
  const [, marker = ""] = match;
  return marker.charAt(0) === open.char && marker.length >= open.length;
}

/** For each line, the fenced block it belongs to (its fences included), counting from 1; 0 outside every fence. */
export function fenceIds(lines: readonly string[]): number[] {
  const ids: number[] = [];
  let open: Fence | undefined;
  let count = 0;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (open !== undefined) {
      ids.push(count);
      open = closes(line, open) ? undefined : open;
      continue;
    }
    open = opening(line);
    count += open === undefined ? 0 : 1;
    ids.push(open === undefined ? 0 : count);
  }
  return ids;
}

/** The line that closes the fence left open at the end of the lines (its own character, as long), or undefined when none is. */
export function unclosedFence(lines: readonly string[]): string | undefined {
  let open: Fence | undefined;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (open === undefined) {
      open = opening(line);
    } else if (closes(line, open)) {
      open = undefined;
    }
  }
  return open === undefined ? undefined : open.char.repeat(open.length);
}

/** For each line, whether it is code in a fenced block. */
export function fencedLines(lines: readonly string[]): boolean[] {
  return fenceIds(lines).map((id) => id > 0);
}

/** The indexes of the `##` section headings among the lines, leaving out any inside a fenced block. */
export function sectionHeadingIndexes(lines: readonly string[]): number[] {
  const fenced = fencedLines(lines);
  return lines.flatMap((line, index) => (!fenced[index] && SECTION_HEADING.test(line) ? [index] : []));
}
