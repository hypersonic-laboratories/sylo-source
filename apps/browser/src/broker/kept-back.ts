// A whole file written over one that was read with a key hidden in it (the browser-box spec, rule 164): the text that comes holds the mark where the key
// was, and the box, which alone has the file's bytes, puts each key back where its mark stands as it stood. It only ever goes back into the file it is in,
// on a line that names it as before, and never to more places than it had there. A token or a header's value that the command hides in what it shows of the
// file (`secretParts`) is such a key too: the box finds them by the same rules in the text it gave, so the marks it looks for are the ones that were shown.
import { isUtf8 } from "node:buffer";
import { HIDDEN_MARKS, HIDDEN_SECRET, secretParts } from "@sylo/protocol/box/secret-parts";
import { HIDDEN_KEY, type KeptPlace } from "./kept.ts";

type MarkText = (typeof HIDDEN_MARKS)[number];
/** Each mark's bytes, which are ASCII: as many as it has characters. */
const MARK_BYTES = HIDDEN_MARKS.map((mark) => ({ mark, bytes: Buffer.from(mark, "utf8") }));
const LINE_FEED = 0x0a;
/** The most of a line that is looked at on each side of a mark, and how many lines around it tell two places apart that stand alike on their lines. */
const LINE_SIDE = 200;
const LINES_AROUND = 40;
/** The most comparisons one file is worked through for, so one of nothing but marks cannot hold the box: the marks left then stay text. */
const MAX_COMPARED = 1 << 24;
/** The largest file your Sylo's command shows, which so hides nothing in a larger one: the one it refuses to read. */
const MAX_READ_BYTES = 1 << 20;
/** A letter or a digit: what stands before a mark on its line names it when it has one. */
const NAMES = /[\p{L}\p{N}]/u;

/** Where a mark stands in a text as it is read: what is on its line before it and after it, and which line that is. */
interface Stand {
  readonly before: string;
  readonly after: string;
  readonly line: number;
}

interface Mark extends Stand {
  readonly mark: MarkText;
  readonly at: number;
}

/** A place of the file that is replaced: the bytes hidden there, none where a mark is only text or the line goes on with something else. */
interface Held extends Stand {
  readonly key: Key | undefined;
}

/**
 * What is hidden at a place, one object for all places of one kept key. A secret of the command's is one of its own at each place: no read tells whether two
 * of them are the same, so what goes back must not either.
 */
interface Key {
  readonly bytes: Buffer;
  /** What follows a header's value on its line, whose end is where that has the value end: with another there, how much of it is hidden is up to the value. */
  readonly closedBy?: string;
}

/** A place of a file that a read of it hides, and the mark shown for it. */
export interface HiddenPlace {
  readonly start: number;
  readonly end: number;
  readonly mark: MarkText;
}

/** A key that goes back: where its mark is in the new text and how long that is, and the file's own bytes for it. */
export interface PutBack {
  readonly at: number;
  readonly length: number;
  readonly bytes: Buffer;
}

/** Whether `text` holds a mark at all: without one there is nothing to put back, and the file it replaces need not be read. */
export function holdsMark(text: Buffer): boolean {
  return MARK_BYTES.some(({ bytes }) => text.includes(bytes));
}

/** The places of `file` that a read of it hides, in order: those of kept keys (`kept`), and in what the box shows of it with those hidden, the command's. */
export function hiddenPlaces(file: Buffer, kept: readonly KeptPlace[]): readonly HiddenPlace[] {
  // A key written as UTF-16 is a file's own way of writing: what comes is UTF-8, and those bytes have no place in it.
  const keys = kept.filter(({ charset }) => charset === "utf8").map(({ start, end }): HiddenPlace => ({ start, end, mark: HIDDEN_KEY }));
  const shown = withMarks(file, keys);
  // The command reads neither of these, so it hid nothing there.
  if (shown.length > MAX_READ_BYTES || !isUtf8(shown)) {
    return keys;
  }
  const text = shown.toString("utf8");
  const places: HiddenPlace[] = [];
  let next = 0;
  /** How much further on a byte of `file` is than it is in `shown`, past the keys before `next`. */
  let ahead = 0;
  let read = 0;
  let at = 0;
  for (const { start, end, mark } of secretParts(text)) {
    const from = at + Buffer.byteLength(text.slice(read, start));
    const to = from + Buffer.byteLength(text.slice(start, end));
    let [first, last] = [from + ahead, to + ahead];
    // The keys up to its end: one before it is a place of its own, and one in it goes with it. None is across an end of it: a header's value and a token
    // begin and end at nothing the mark of a key has in it.
    for (let key = keys[next]; key !== undefined && key.start < last; key = keys[++next]) {
      const longer = key.end - key.start - HIDDEN_KEY.length;
      ahead += longer;
      last += longer;
      if (key.start < first) {
        places.push(key);
        first += longer;
      }
    }
    // The mark itself, where the file holds it as text, hides nothing.
    if (text.slice(start, end) !== mark) {
      places.push({ start: first, end: last, mark });
    }
    [read, at] = [end, to];
  }
  return [...places, ...keys.slice(next)];
}

/** How alike a mark and a place of the file stand: the lines above that are the same, and what follows on the line with the lines below. */
interface Likeness {
  readonly above: number;
  readonly below: number;
}

/** Whether one stands at least as alike above and below as the other, and more so in one of them: anything less could be either. */
const isCloser = (one: Likeness, other: Likeness): boolean =>
  one.above >= other.above && one.below >= other.below && one.above + one.below > other.above + other.below;

const alikeInAll = ({ above, below }: Likeness): number => above + below;

/**
 * Which of the marks in `text` are keys of the `file` it replaces, whose places of `kept` keys are given: a mark whose line reads the same before it, and after it
 * too where nothing before it names it. Lines of the file that begin alike, with a key or with anything else, are told apart by the lines around them, above
 * and below. A mark that could be either of two different ones, or is one more than the file has places for, is no key's: a guess could put one service's
 * key in another's place, or a server's key in what is public.
 */
export function keysBack(file: Buffer, kept: readonly KeptPlace[], text: Buffer): readonly PutBack[] {
  const held = heldIn(file, hiddenPlaces(file, kept));
  const lines = trimmedLines(held.shown);
  const newLines = trimmedLines(text);
  const work = new Work();
  const back = [...grouped(standsIn(text))].flatMap(([line, marks]) => {
    const alike = held.stands.get(line) ?? [];
    const before = alike[0]?.before;
    const others = before === undefined ? undefined : othersBeginning(before, alike, lines, work);
    return before === undefined || others === undefined ? [] : keysAlike(marks, [...alike, ...others], comparing(newLines, lines, NAMES.test(before), work));
  });
  return back.sort((one, other) => one.at - other.at);
}

/** The keys that go back among `marks` and the `places` of the file that read the same before them on their lines. */
function keysAlike(marks: readonly Mark[], places: readonly Held[], { compare, isNamed }: Comparing): PutBack[] {
  const back = ({ at, mark }: Mark, { bytes }: Key): PutBack => ({ at, length: mark.length, bytes });
  // One key in every such place, and a place for every mark: there is nothing to tell apart.
  const only = places[0]?.key;
  if (only !== undefined && isNamed && marks.length <= places.length && places.every((place) => place.key === only)) {
    return marks.filter((mark) => endsAs(mark, only)).map((mark) => back(mark, only));
  }
  const claims = new Map<Key, (Likeness & { readonly mark: Mark })[]>();
  for (const mark of marks) {
    const found = closest(compare(mark, places));
    if (found?.key !== undefined && endsAs(mark, found.key)) {
      const claimed = claims.get(found.key) ?? [];
      claimed.push({ mark, above: found.above, below: found.below });
      claims.set(found.key, claimed);
    }
  }
  return [...claims].flatMap(([key, claimed]) => {
    claimed.sort((one, other) => alikeInAll(other) - alikeInAll(one));
    const room = places.filter((place) => place.key === key).length;
    const kept = claimed.slice(0, room);
    return isEachCloser(kept, claimed.slice(room)) ? kept.map(({ mark }) => back(mark, key)) : [];
  });
}

/** Whether what follows `mark` on its line ends `key` where it ended in the file. */
const endsAs = (mark: Mark, key: Key): boolean => key.closedBy === undefined || key.closedBy === mark.after.slice(0, 1);

/** Whether every one of `kept` is closer than every one of `over`: than the most alike above and the most alike below of them, so each is looked at once. */
function isEachCloser(kept: readonly Likeness[], over: readonly Likeness[]): boolean {
  if (over.length === 0) {
    return true;
  }
  const most = over.reduce((one, other) => ({ above: Math.max(one.above, other.above), below: Math.max(one.below, other.below) }));
  return kept.every((one) => isCloser(one, most));
}

type Compared = Likeness & { readonly key: Key | undefined };

/** The place of `all` that is closer than every place of another key; none where there is no such one, or its mark is only text. */
function closest(all: readonly Compared[]): Compared | undefined {
  let best: Compared | undefined;
  for (const each of all) {
    if (best === undefined || alikeInAll(each) > alikeInAll(best)) {
      best = each;
    }
  }
  const found = best;
  return found !== undefined && all.every((each) => each.key === found.key || isCloser(found, each)) ? found : undefined;
}

/** What one file is worked through for, as `MAX_COMPARED` bounds it. */
class Work {
  #left = MAX_COMPARED;

  /** One comparison more; false once there is none left. */
  spend(): boolean {
    this.#left -= 1;
    return this.#left > 0;
  }
}

/**
 * The lines of the file, but for empty ones, that begin with `before` and hold no mark there: places a mark may have been meant for, and none of them has a key.
 * Undefined once the work is spent: with lines not looked at, a mark meant for one of them could be taken for a key's.
 */
function othersBeginning(before: string, marked: readonly Held[], lines: readonly string[], work: Work): Held[] | undefined {
  const taken = new Set(marked.map((place) => place.line));
  const others: Held[] = [];
  for (const [line, text] of lines.entries()) {
    if (!work.spend()) {
      return undefined;
    }
    if (text !== "" && text.startsWith(before) && !taken.has(line)) {
      others.push({ before, after: text.slice(before.length), line, key: undefined });
    }
  }
  return others;
}

interface Comparing {
  readonly compare: (mark: Stand, places: readonly Held[]) => Compared[];
  readonly isNamed: boolean;
}

/** Sets a mark of the new text against places of the file that read the same before it; nothing once the work is spent. */
function comparing(lines: readonly string[], fileLines: readonly string[], isNamed: boolean, work: Work): Comparing {
  /** How many lines from the two are the same, one after another: an empty one says nothing, and neither does an end of both. */
  const same = (mark: Stand, place: Stand, step: 1 | -1): number => {
    let count = 0;
    for (let away = 1; away <= LINES_AROUND && work.spend(); away++) {
      const line = lines[mark.line + step * away];
      if (line === undefined || line !== fileLines[place.line + step * away]) {
        break;
      }
      count += line === "" ? 0 : 1;
    }
    return count;
  };
  const compare = (mark: Stand, places: readonly Held[]): Compared[] => {
    const compared: Compared[] = [];
    for (const place of places) {
      if (!work.spend()) {
        return [];
      }
      const isSameAfter = mark.after === place.after;
      if (isNamed || isSameAfter) {
        compared.push({ key: place.key, above: same(mark, place, -1), below: isSameAfter ? 1 + same(mark, place, 1) : 0 });
      }
    }
    return compared;
  };
  return { compare, isNamed };
}

/** `text` with the marks of `back` replaced by their keys, and where each key is in it. */
export function withKeys(text: Buffer, back: readonly PutBack[]): { readonly bytes: Buffer; readonly spans: readonly { start: number; end: number }[] } {
  const parts: Buffer[] = [];
  const spans: { start: number; end: number }[] = [];
  let done = 0;
  let length = 0;
  for (const { at, length: marked, bytes } of back) {
    parts.push(text.subarray(done, at), bytes);
    length += at - done + bytes.length;
    spans.push({ start: length - bytes.length, end: length });
    done = at + marked;
  }
  parts.push(text.subarray(done));
  return { bytes: Buffer.concat(parts), spans };
}

/** `file` with each of `places` shown as its mark. */
function withMarks(file: Buffer, places: readonly HiddenPlace[]): Buffer {
  const parts: Buffer[] = [];
  let done = 0;
  for (const { start, end, mark } of places) {
    parts.push(file.subarray(done, start), Buffer.from(mark, "utf8"));
    done = end;
  }
  parts.push(file.subarray(done));
  return Buffer.concat(parts);
}

/** The file as a read of it shows it, and its marks by what is before them on their lines, each with what it hides. */
function heldIn(file: Buffer, places: readonly HiddenPlace[]): { readonly shown: Buffer; readonly stands: ReadonlyMap<string, readonly Held[]> } {
  const shown = withMarks(file, places);
  const placeAt = new Map<number, HiddenPlace>();
  let ahead = 0;
  for (const place of places) {
    placeAt.set(place.start - ahead, place);
    ahead += place.end - place.start - place.mark.length;
  }
  const kept = new Map<string, Key>();
  const keyAt = ({ at, mark, after }: Mark): Key | undefined => {
    const place = placeAt.get(at);
    if (place === undefined) {
      return undefined;
    }
    const bytes = file.subarray(place.start, place.end);
    if (mark !== HIDDEN_KEY) {
      return mark === HIDDEN_SECRET ? { bytes, closedBy: after.slice(0, 1) } : { bytes };
    }
    const value = bytes.toString("latin1");
    const key = kept.get(value) ?? { bytes };
    kept.set(value, key);
    return key;
  };
  const stands = [...grouped(standsIn(shown))].map(([line, marks]) => [line, marks.map((mark): Held => ({ ...mark, key: keyAt(mark) }))] as const);
  return { shown, stands: new Map(stands) };
}

/** `marks` by which mark each is and what is before it on its line. */
function grouped(marks: readonly Mark[]): Map<string, Mark[]> {
  const groups = new Map<string, Mark[]>();
  for (const mark of marks) {
    const line = `${mark.mark}\n${mark.before}`;
    const group = groups.get(line);
    if (group === undefined) {
      groups.set(line, [mark]);
    } else {
      group.push(mark);
    }
  }
  return groups;
}

function standsIn(text: Buffer): Mark[] {
  const found: { readonly at: number; readonly mark: MarkText }[] = [];
  for (const { mark, bytes } of MARK_BYTES) {
    for (let at = text.indexOf(bytes); at !== -1; at = text.indexOf(bytes, at + bytes.length)) {
      found.push({ at, mark });
    }
  }
  found.sort((one, other) => one.at - other.at);
  let line = 0;
  let lineStart = 0;
  let lineEnd = text.indexOf(LINE_FEED);
  return found.map(({ at, mark }) => {
    while (lineEnd !== -1 && lineEnd < at) {
      line += 1;
      lineStart = lineEnd + 1;
      lineEnd = text.indexOf(LINE_FEED, lineStart);
    }
    const end = at + mark.length;
    const before = text.subarray(Math.max(lineStart, at - LINE_SIDE), at).toString("utf8");
    const after = text.subarray(end, Math.min(end + LINE_SIDE, lineEnd === -1 ? text.length : lineEnd)).toString("utf8");
    return { at, mark, before: before.trimStart(), after: after.trimEnd(), line };
  });
}

const trimmedLines = (text: Buffer): string[] =>
  text
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim());
