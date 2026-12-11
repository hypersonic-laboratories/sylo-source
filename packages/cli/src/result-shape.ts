// The shape of a long structured result (docs/specs/commands/v1.md, rule 35 and the read rule beside it): a list of items or one object, as JSON, as one JSON
// value a line, or as the numbered lists the connectors write. A result kept whole (`keptOutput`) that has a shape is told to the model as a short note in
// place of its first 16,000 characters: what it is, every field of an object with what it holds, how many items a list has, the first item or two cut
// short and how to read more; and `sylo task read` picks items and fields out of the kept text with the same reading (`sliceResult`).
//
// Pure: no store, no clock. Everything here is read from the result's own text, so the note and a slice are outside content exactly where the result was:
// the command line fences the note with the result's action, and a slice is `sylo task read`'s answer, which marks its reader whatever it holds.

/** The most characters of what comes before and after the items that the note repeats (a count line, the line that says more rows follow). */
const AROUND_CHARS = 300;
/** A result's own lines before or after its items are a few short ones; with more, or longer, it is prose with a list in it, and no shape is read. */
const AROUND_LINES = 5;
const AROUND_MOST = 400;
/** The fewest items that make a list: JSON values a line, and numbered or bulleted lines. */
const FEWEST_JSON_LINES = 3;
const FEWEST_LINE_ITEMS = 5;
/** How far into a text a JSON value may start, after words of ours such as `The app answered: `. */
const JSON_STARTS_WITHIN = 400;
/** How deep in an object its lists are looked for (`data.messages`). */
const LIST_DEPTH = 3;
/** The items the field names are gathered from, the names shown, and the characters of one name. */
const NAMED_FROM = 20;
const NAMES_SHOWN = 24;
const NAME_CHARS = 40;
/** A sample item: the characters of one text value, the members of one nested list, and the characters of the whole line. */
const SAMPLE_VALUE_CHARS = 80;
const SAMPLE_MEMBERS = 3;
const SAMPLE_CHARS = 400;
/** A second sample item is shown only when the first was this short. */
const SHORT_SAMPLE = 200;
/**
 * A field of an object is shown whole when it is this short as JSON (a page token has to be usable as shown, and an error has to be seen), while the
 * values shown come to no more than `INLINE_BUDGET` together; past either, the note says what the field holds and how large it is. At most `FIELDS_SHOWN`
 * fields get a line, and the rest are counted.
 */
const INLINE_CHARS = 300;
const INLINE_BUDGET = 2400;
const FIELDS_SHOWN = 40;
/** The characters of the names of the fields that get no line. */
const REST_CHARS = 1200;
/** The other lists of an object the note names. */
const LISTS_SHOWN = 6;

type Json = null | boolean | number | string | readonly Json[] | { readonly [name: string]: Json };
type JsonObject = { readonly [name: string]: Json };

/** A list inside an object: its items, where it sits (`data.messages`), and the objects it sits in, the document first. */
export interface FoundList {
  readonly items: readonly Json[];
  readonly path: string;
  readonly within: readonly JsonObject[];
  /** The path of each of those objects, empty for the document. */
  readonly at: readonly string[];
  /** Its characters as JSON; 0 when it could not be written out. */
  readonly size: number;
}

/** What a result is, read from its text. */
export type ResultShape =
  | {
      readonly kind: "list";
      /** How the items are written: one JSON list, or one JSON value a line. */
      readonly form: "json" | "json-lines";
      readonly items: readonly Json[];
      readonly before: string;
      readonly after: string;
    }
  | { readonly kind: "lines"; readonly items: readonly string[]; readonly before: string; readonly after: string }
  | {
      /** One JSON object: every field of it is told, and the lists in it are read by item. */
      readonly kind: "object";
      readonly value: JsonObject;
      /** Its lists, the largest first. */
      readonly lists: readonly FoundList[];
      readonly before: string;
    };

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsed(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

/** `value` as JSON, or undefined when it nests deeper than the writer goes. */
function asJson(value: Json): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** The shape of `text`, or undefined for prose, a page, a transcript or anything else that is read from its start. Never throws, whatever the text. */
export function shapeOf(text: string): ResultShape | undefined {
  try {
    return jsonLinesShape(text) ?? documentShape(text) ?? lineListShape(text);
  } catch {
    return undefined;
  }
}

/** One JSON document, from the start or after a few words of ours that end in a colon or a line break. */
function documentShape(text: string): ResultShape | undefined {
  const start = jsonStart(text);
  const value = start === undefined ? undefined : parsed(text.slice(start));
  if (start === undefined || value === undefined) {
    return undefined;
  }
  const before = text.slice(0, start).trim();
  if (Array.isArray(value)) {
    return value.length === 0 ? undefined : { kind: "list", form: "json", items: value, before, after: "" };
  }
  if (!isObject(value) || Object.keys(value).length === 0) {
    return undefined;
  }
  return { kind: "object", value, lists: listsIn(value, "", { within: [], at: [] }).sort((a, b) => b.size - a.size), before };
}

/** Where a JSON document may start: the first character that is not white space, else the first bracket after `: ` or a line break within the first characters. */
function jsonStart(text: string): number | undefined {
  const first = text.search(/\S/u);
  if (first >= 0 && (text.charAt(first) === "{" || text.charAt(first) === "[")) {
    return first;
  }
  const head = text.slice(0, JSON_STARTS_WITHIN);
  const lead = head.search(/(?::[ \t]|\n)[ \t]*[[{]/u);
  return lead < 0 ? undefined : lead + head.slice(lead).search(/[[{]/u);
}

/** Every list with an item that is a value of `value` or of an object under it, down to `LIST_DEPTH` objects from the top. */
function listsIn(value: JsonObject, path: string, above: Pick<FoundList, "within" | "at">): FoundList[] {
  const within = [...above.within, value];
  const at = [...above.at, path];
  return Object.entries(value).flatMap(([name, inner]): FoundList[] => {
    // A name with a dot in it is written in quotes, so its path is never another list's: `"x.y".z` is not `x.y.z`.
    const part = /[."]/u.test(name) ? JSON.stringify(name) : name;
    const here = path === "" ? part : `${path}.${part}`;
    if (Array.isArray(inner)) {
      return inner.length === 0 ? [] : [{ items: inner, path: here, within, at, size: asJson(inner)?.length ?? 0 }];
    }
    return isObject(inner) && within.length < LIST_DEPTH ? listsIn(inner, here, { within, at }) : [];
  });
}

/** A few lines of ours, then one JSON value a line, then a few lines of ours: a page's rows as `sylo browser extract` writes them. */
function jsonLinesShape(text: string): ResultShape | undefined {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => /^\s*[[{]/u.test(line));
  if (first < 0 || !fewShortLines(lines.slice(0, first))) {
    return undefined;
  }
  const items: Json[] = [];
  let at = first;
  for (; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (line.trim() === "") {
      continue;
    }
    const value = /^\s*[[{]/u.test(line) ? parsed(line) : undefined;
    if (value === undefined) {
      break;
    }
    items.push(value);
  }
  const rest = lines.slice(at);
  if (items.length < FEWEST_JSON_LINES || !fewShortLines(rest)) {
    return undefined;
  }
  return { kind: "list", form: "json-lines", items, before: lines.slice(0, first).join("\n").trim(), after: rest.join("\n").trim() };
}

const NUMBERED = /^\d{1,5}[.)] /u;
const BULLETED = /^[-*•] /u;

/**
 * The lists the connectors write: each item opens with a number or a bullet at the start of a line, and its other lines are indented under it; a few lines of
 * ours may come first (how many matched) and last (what was left out). A line that is neither, in the middle, makes it prose.
 */
function lineListShape(text: string): ResultShape | undefined {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => NUMBERED.test(line) || BULLETED.test(line));
  if (first < 0 || !fewShortLines(lines.slice(0, first))) {
    return undefined;
  }
  const opens = NUMBERED.test(lines[first] ?? "") ? NUMBERED : BULLETED;
  const items: string[][] = [];
  let at = first;
  for (; at < lines.length; at++) {
    const line = lines[at] ?? "";
    if (opens.test(line)) {
      items.push([line]);
    } else if (line.trim() === "" || /^[ \t]/u.test(line)) {
      items.at(-1)?.push(line);
    } else {
      break;
    }
  }
  const rest = lines.slice(at);
  if (items.length < FEWEST_LINE_ITEMS || rest.some((line) => opens.test(line)) || !fewShortLines(rest)) {
    return undefined;
  }
  return {
    kind: "lines",
    items: items.map((item) => item.join("\n").trimEnd()),
    before: lines.slice(0, first).join("\n").trim(),
    after: rest.join("\n").trim(),
  };
}

function fewShortLines(lines: readonly string[]): boolean {
  const said = lines.filter((line) => line.trim() !== "");
  return said.length <= AROUND_LINES && said.join("\n").length <= AROUND_MOST;
}

function clip(text: string, max: number): string {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max).join("")}…`;
}

/**
 * What would break or reorder a line of the note: control characters (a line feed, U+0085), the line and paragraph separators, and the marks that turn the
 * direction of text. `JSON.stringify` writes most of them as they are, so a value is cleaned before it is written, as a name is.
 */
const BREAKS = /[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** A name or a text value on one line: it is the result's own, so it never opens, closes or reorders a line of the note. */
function oneLine(text: string): string {
  return text.replace(BREAKS, " ").replace(/\s+/gu, " ").trim();
}

/** Lines of the result's own (what it says before and after its items, a text item), each kept a line and cleaned as `oneLine` cleans. */
function cleanLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(BREAKS, " ").trimEnd())
    .join("\n");
}

/** How deep a value shown whole may nest: a deeper one is described, never shown as less than it is. */
const CLEAN_DEPTH = 8;

/** A value with every text and name in it on one line (`oneLine`); undefined for one that nests deeper than `CLEAN_DEPTH`. */
function clean(value: Json, depth = 0): Json | undefined {
  if (typeof value === "string") {
    return oneLine(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (depth >= CLEAN_DEPTH) {
    return undefined;
  }
  const inner = (Array.isArray(value) ? value.map((each) => ["", each] as const) : Object.entries(value)).map(
    ([name, each]) => [oneLine(name), clean(each, depth + 1)] as const,
  );
  if (inner.some(([, each]) => each === undefined)) {
    return undefined;
  }
  return Array.isArray(value) ? inner.map(([, each]) => each as Json) : Object.fromEntries(inner as (readonly [string, Json])[]);
}

/**
 * A short field's value as the note may show it, cleaned, and whether that is exactly the value (`exact`): one that cleaning changed is shown as cleaned,
 * never as the value itself. Undefined for a value too long to show.
 */
function shownShort(value: Json, json: string | undefined): { readonly text: string; readonly exact: boolean } | undefined {
  if (json === undefined || json.length > INLINE_CHARS * 2) {
    return undefined;
  }
  const cleaned = clean(value);
  const text = cleaned === undefined ? undefined : asJson(cleaned);
  return text !== undefined && text.length <= INLINE_CHARS ? { text, exact: text === json } : undefined;
}

/** A field name that can be written after `--fields` as it is. */
const PLAIN_NAME = /^[A-Za-z0-9_-]{1,40}$/u;

/** The field names of the first items, in the order first seen, each with what it holds when that is not a plain value. */
function fieldsOf(items: readonly Json[]): string[] {
  const seen = new Map<string, string>();
  for (const item of items.slice(0, NAMED_FROM)) {
    if (!isObject(item)) {
      continue;
    }
    for (const [name, inner] of Object.entries(item)) {
      if (!seen.has(name)) {
        seen.set(name, holds(inner));
      }
    }
  }
  return [...seen].map(([name, kind]) => `${clip(oneLine(name), NAME_CHARS)}${kind}`);
}

function holds(value: Json): string {
  if (Array.isArray(value)) {
    return " (list)";
  }
  return isObject(value) ? " (object)" : "";
}

function listed(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join(", ");
  return names.length > NAMES_SHOWN ? `${shown} and ${names.length - NAMES_SHOWN} more` : shown;
}

/** A value with its long texts and lists cut and its texts cleaned, for a sample: the cut is said with an ellipsis, in the text or as the list's last member. */
function cutShort(value: Json, depth = 0): Json {
  if (typeof value === "string") {
    return clip(oneLine(value), SAMPLE_VALUE_CHARS);
  }
  if (Array.isArray(value)) {
    const shown = depth >= 2 ? [] : value.slice(0, SAMPLE_MEMBERS).map((inner) => cutShort(inner, depth + 1));
    return value.length > shown.length ? [...shown, "…"] : shown;
  }
  if (isObject(value)) {
    return depth >= 2 ? {} : Object.fromEntries(Object.entries(value).map(([name, inner]) => [clip(oneLine(name), NAME_CHARS), cutShort(inner, depth + 1)]));
  }
  return value;
}

function sampleLines(items: readonly Json[]): string[] {
  const line = (at: number): string => `${at + 1}. ${clip(JSON.stringify(cutShort(items[at] ?? null)), SAMPLE_CHARS)}`;
  const first = line(0);
  return items.length > 1 && first.length <= SHORT_SAMPLE ? [first, line(1)] : [first];
}

/** The names of the first items that can follow `--fields` as they are, for the example in the read line. */
function exampleFields(items: readonly Json[]): string {
  const first = items.find(isObject);
  const names = first === undefined ? [] : Object.keys(first).filter((name) => PLAIN_NAME.test(name));
  return names.length === 0 ? "" : ` --fields ${names.slice(0, 3).join(",")}`;
}

function count(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

/** What the items of a list are, and its first item or two cut short. */
function itemsTold(items: readonly Json[]): string[] {
  const names = fieldsOf(items);
  if (names.length > 0) {
    return [...sampleLines(items), `Each has: ${listed(names)}.`];
  }
  return items.every((item) => Array.isArray(item))
    ? [...sampleLines(items), "Each is a row of values, named by position: --fields 1,3 keeps the first and the third."]
    : sampleLines(items);
}

/**
 * The note the model reads in place of a long structured result, after the header that names where it is kept: what it is, how many items, their fields, the
 * first item or two cut short, and exactly how to read what it needs. `id` is the kept file's, without `work/`. Undefined when the result cannot be told
 * (it nests deeper than can be written), and it is then shown as any long text is.
 */
export function shapeNote(shape: ResultShape, id: string): string | undefined {
  try {
    return noteOf(shape, `sylo task read --id work/${id}`);
  } catch {
    return undefined;
  }
}

function noteOf(shape: ResultShape, read: string): string {
  const before = shape.before === "" ? [] : [clip(cleanLines(shape.before), AROUND_CHARS)];
  if (shape.kind === "object") {
    return [...before, ...objectNote(shape.value, shape.lists, read)].join("\n");
  }
  const after = shape.after === "" ? [] : [clip(cleanLines(shape.after), AROUND_CHARS)];
  const most = Math.min(20, shape.items.length);
  if (shape.kind === "lines") {
    return [
      ...before,
      `Not shown here: a list of ${count(shape.items.length, "item")}, each a few lines of text, kept whole. The first:`,
      clip(cleanLines(shape.items[0] ?? ""), SAMPLE_CHARS),
      ...after,
      `[read what you need: ${read} --items 1-${most}; --items takes a range, and without it the whole text reads from --offset 0]`,
    ].join("\n");
  }
  return [
    ...before,
    `Not shown here: a list of ${count(shape.items.length, "item")}, kept whole. ${shape.items.length > 1 ? "The first of them, cut short:" : "It, cut short:"}`,
    ...itemsTold(shape.items),
    ...after,
    `[read what you need: ${read} --items 1-${most}${exampleFields(shape.items)}; --items takes a range, --fields the names to keep, and without them the whole text reads from --offset 0]`,
  ].join("\n");
}

/** One field of an object as the note tells it: its value when that is short, else what it holds and how large it is. */
interface FieldTold {
  readonly name: string;
  readonly line: string;
  /** Its value is in the line, so nothing more of it is to be read. */
  readonly whole: boolean;
  /** It is a list, which is read by its items. */
  readonly list: boolean;
}

/** What a field too long to show holds, and how large it is. */
function described(value: Json, json: string | undefined): string {
  const size = json === undefined ? "" : `, ${json.length} characters`;
  if (typeof value === "string") {
    return `text of ${Array.from(value).length} characters`;
  }
  if (Array.isArray(value)) {
    return `list of ${count(value.length, "item")}${size}`;
  }
  return isObject(value) ? `object with ${count(Object.keys(value).length, "field")}${size}` : "a value";
}

/**
 * The fields of the objects a note tells, each on a line under its name (a field of an object inside, under its path): every one of the document's own, and
 * those of the objects its main list sits in. A value is shown while it is short and the note has room, as itself only when it is exactly itself; any other
 * is described. When there are more fields than get a line, lists come first, then values that can be shown, then the rest, each in the result's order.
 */
function fieldsTold(holders: readonly JsonObject[], paths: readonly string[]): FieldTold[] {
  const fields = holders.flatMap((holder, depth) => {
    // An object the main list sits in is told by its own fields, which follow under its path.
    const prefix = (paths[depth] ?? "") === "" ? "" : `${paths[depth]}.`;
    return Object.entries(holder).flatMap(([name, value]) => {
      if (depth + 1 < holders.length && value === holders[depth + 1]) {
        return [];
      }
      const json = asJson(value);
      return [{ name: `${prefix}${name}`, value, json, short: shownShort(value, json) }];
    });
  });
  const rank = (field: (typeof fields)[number]): number => {
    if (Array.isArray(field.value)) {
      return 0;
    }
    return field.short === undefined ? 2 : 1;
  };
  const ordered =
    fields.length > FIELDS_SHOWN
      ? fields
          .map((field, at) => ({ field, at }))
          .sort((a, b) => rank(a.field) - rank(b.field) || a.at - b.at)
          .map((each) => each.field)
      : fields;
  let room = INLINE_BUDGET;
  return ordered.map(({ name, value, json, short }): FieldTold => {
    const fits = short !== undefined && short.text.length <= room;
    room -= fits ? short.text.length : 0;
    const whole = fits && short.exact;
    const cleaned = fits && !short.exact ? ` (cleaned to fit here, not exact: --fields${PLAIN_NAME.test(name) ? ` ${name}` : ""} reads it as it is)` : "";
    return {
      name,
      line: `  ${clip(oneLine(name), NAME_CHARS * 2)}: ${fits ? short.text : described(value, json)}${cleaned}`,
      whole,
      list: Array.isArray(value),
    };
  });
}

/** The fields that got no line, by name alone: cleaned, each cut, as many as fit `REST_CHARS`, then how many more and how every name is listed. */
function restNamed(rest: readonly FieldTold[]): string[] {
  if (rest.length === 0) {
    return [];
  }
  const names: string[] = [];
  let used = 0;
  for (const each of rest) {
    const name = clip(oneLine(each.name), NAME_CHARS);
    if (used + name.length + 2 > REST_CHARS) {
      break;
    }
    names.push(name);
    used += name.length + 2;
  }
  const over = rest.length - names.length;
  const tail = over === 0 ? "" : `${names.length === 0 ? "" : " and "}${over} more. A --fields name it does not have answers with every name.`;
  return [`  and ${rest.length} more fields${names.length === 0 && over > 0 ? "," : ":"} ${names.join(", ")}${tail}`];
}

/** The note of a result that is one object: every field with its value or what it holds, then its largest list by its first items, and how to read. */
function objectNote(value: JsonObject, lists: readonly FoundList[], read: string): string[] {
  // The list its items are read from is the largest that is not already shown whole among the fields.
  const main = lists.find((list) => list.size > INLINE_CHARS || list.size === 0);
  const told = fieldsTold(main === undefined ? [value] : main.within, main?.at ?? [""]);
  const shown = told.slice(0, FIELDS_SHOWN);
  const more = restNamed(told.slice(FIELDS_SHOWN));
  const head = [
    `Not shown here: one object with ${count(Object.keys(value).length, "field")}, kept whole. Its fields:`,
    ...shown.map((each) => each.line),
    ...more,
  ];
  // The example for --fields alone names what is not shown whole and is no list (a list is read by its items), else any field that is no list.
  const plain = told.filter((each) => !each.list && PLAIN_NAME.test(each.name));
  const unread = plain.filter((each) => !each.whole);
  const own = (unread.length > 0 ? unread : plain).map((each) => each.name);
  if (main === undefined) {
    const example = own.length === 0 ? "" : ` --fields ${own.slice(0, 3).join(",")}`;
    return [...head, `[read what you need: ${read}${example}; --fields keeps only the fields named, and without it the whole text reads from --offset 0]`];
  }
  const name = clip(oneLine(main.path), NAME_CHARS * 2);
  const others = lists.filter((list) => list !== main && (list.size > INLINE_CHARS || list.size === 0));
  const named = others.slice(0, LISTS_SHOWN).map((list) => `${clip(oneLine(list.path), NAME_CHARS * 2)} (${count(list.items.length, "item")})`);
  const other =
    named.length === 0
      ? []
      : [
          `Other lists: ${named.join(", ")}${others.length > named.length ? ` and ${others.length - named.length} more` : ""}. --list and its name reads one of them.`,
        ];
  const most = Math.min(20, main.items.length);
  return [
    ...head,
    `The list ${name} has ${count(main.items.length, "item")}. ${main.items.length > 1 ? "The first of them, cut short:" : "It, cut short:"}`,
    ...itemsTold(main.items),
    ...other,
    `[read what you need: ${read} --items 1-${most}${exampleFields(main.items)}; --items takes a range of the list ${name}${others.length === 0 ? "" : " (--list names another)"}, --fields the names to keep (without --items, the object's own fields${own.length === 0 ? "" : `, as --fields ${own.slice(0, 2).join(",")}`}), and without them the whole text reads from --offset 0]`,
  ];
}

/** Which items to read: from `from` to `to`, counted from 1, both included; `to` absent reads to the last. */
export interface ItemRange {
  readonly from: number;
  readonly to?: number;
}

/** `--items` as written: `7`, `1-20`, or `21-` for the rest. Undefined for anything else, and for a range that starts at 0 or ends before it starts. */
export function itemRange(written: string): ItemRange | undefined {
  const [, from, dash, to] = written.trim().match(/^(\d{1,7})(?:(-)(\d{1,7})?)?$/u) ?? [];
  if (from === undefined || Number(from) < 1) {
    return undefined;
  }
  if (dash === undefined) {
    return { from: Number(from), to: Number(from) };
  }
  if (to === undefined) {
    return { from: Number(from) };
  }
  return Number(to) < Number(from) ? undefined : { from: Number(from), to: Number(to) };
}

/** `--fields` as written: names split at commas, each trimmed, none empty, at most 24. Undefined for anything else. */
export function fieldNames(written: string): string[] | undefined {
  const names = written.split(",").map((name) => name.trim());
  return names.length > NAMES_SHOWN || names.some((name) => name === "") ? undefined : [...new Set(names)];
}

/**
 * Why nothing was picked: the text has no items (prose, a page, a task's work), its items are lines of text with no fields, or it is one list and has no
 * lists to name. What it does not have of what was asked (a field, a list by that name) is no refusal: an error never holds a result's own names, so the
 * answer names what it has, as content.
 */
export type SliceRefusal = { readonly why: "no_items" } | { readonly why: "no_fields" } | { readonly why: "no_lists" };

export type Slice = { readonly text: string } | SliceRefusal;

/** What `sylo task read` picks: a range of items, the fields to keep, and which list of an object the items are of. */
export interface PartPick {
  readonly items?: ItemRange;
  readonly fields?: readonly string[];
  readonly list?: string;
}

/** One field of an item: a name, a path of names joined by dots, or for a row of values its position from 1. Undefined when the item has none. */
function fieldOf(item: Json, name: string): Json | undefined {
  if (Array.isArray(item)) {
    return /^\d{1,4}$/u.test(name) ? item[Number(name) - 1] : undefined;
  }
  if (!isObject(item)) {
    return undefined;
  }
  if (Object.hasOwn(item, name)) {
    return item[name];
  }
  let at: Json | undefined = item;
  for (const part of name.split(".")) {
    at = isObject(at) && Object.hasOwn(at, part) ? at[part] : undefined;
  }
  return at;
}

function picked(item: Json, fields: readonly string[]): { readonly value: Json; readonly found: number } {
  const entries = fields.flatMap((name): [string, Json][] => {
    const value = fieldOf(item, name);
    return value === undefined ? [] : [[name, value]];
  });
  return { value: Object.fromEntries(entries), found: entries.length };
}

/** The answer for fields none of the items read have: every name they do have (the answer is paged), so the next call can ask for those. */
function noneOfThose(name: string, has: readonly string[]): Slice {
  return { text: `[none of those fields are in ${name}${has.length === 0 ? "" : `; it has: ${has.join(", ")}`}]` };
}

/**
 * The items and fields asked for of a kept result's text, as `sylo task read --items --fields --list` answers them: a line that says which items of how
 * many, each item on a line (a JSON item behind its number, a text item as it was written), and the range that comes next. Of an object, `--fields` alone
 * keeps the object's own fields, and `--items` reads its largest list or the one `--list` names. `name` is the id as the command was given it. Never throws.
 */
export function sliceResult(text: string, pick: PartPick, name: string): Slice {
  try {
    return sliceOf(text, pick, name);
  } catch {
    return { why: "no_items" };
  }
}

function sliceOf(text: string, pick: PartPick, name: string): Slice {
  const shape = shapeOf(text);
  if (shape === undefined) {
    return { why: "no_items" };
  }
  const fields = pick.fields ?? [];
  if (shape.kind === "object") {
    return pick.items === undefined && pick.list === undefined ? objectSlice(shape.value, fields, name) : listSlice(shape.lists, pick, name);
  }
  if (pick.list !== undefined) {
    return { why: "no_lists" };
  }
  if (shape.kind === "lines") {
    return fields.length > 0 ? { why: "no_fields" } : itemsSlice({ lines: shape.items }, pick, name);
  }
  return itemsSlice({ items: shape.items }, pick, name);
}

/** The items of one list of an object: the one named, or its largest. */
function listSlice(lists: readonly FoundList[], pick: PartPick, name: string): Slice {
  const list = pick.list === undefined ? lists[0] : listNamed(lists, pick.list);
  if (list === undefined) {
    const has = lists.map((each) => clip(oneLine(each.path), NAME_CHARS * 2));
    return lists.length === 0 ? { why: "no_items" } : { text: `[no list by that name in ${name}; its lists: ${listed(has)}]` };
  }
  return itemsSlice({ items: list.items }, pick, lists.length > 1 || pick.list !== undefined ? `${clip(oneLine(list.path), NAME_CHARS * 2)} in ${name}` : name);
}

/** The list of that path; written without the quotes of a name that holds a dot, the one list it can then only be. */
function listNamed(lists: readonly FoundList[], path: string): FoundList | undefined {
  const exact = lists.find((each) => each.path === path);
  if (exact !== undefined) {
    return exact;
  }
  const loose = lists.filter((each) => each.path.replaceAll('"', "") === path.replaceAll('"', ""));
  return loose.length === 1 ? loose[0] : undefined;
}

/** A range of a list's items, whole or with only the fields named. */
function itemsSlice(list: { readonly items: readonly Json[] } | { readonly lines: readonly string[] }, pick: PartPick, name: string): Slice {
  const fields = pick.fields ?? [];
  const total = "lines" in list ? list.lines.length : list.items.length;
  const from = pick.items?.from ?? 1;
  const to = Math.min(pick.items?.to ?? total, total);
  if (from > total) {
    return { text: `[no item ${from}: ${name} has ${count(total, "item")}]` };
  }
  const lines = "lines" in list ? list.lines.slice(from - 1, to) : itemLines(list.items.slice(from - 1, to), from, fields);
  if (lines === undefined) {
    return noneOfThose(name, "lines" in list ? [] : fieldsOf(list.items));
  }
  return { text: [sliceHead({ from, to, total }, fields, name), ...lines, ...nextLine(from, to, total)].join("\n") };
}

/** The line a slice opens with: which items of how many, of what, and the fields kept. */
function sliceHead(range: { readonly from: number; readonly to: number; readonly total: number }, fields: readonly string[], name: string): string {
  const which = range.from === range.to ? `item ${range.from}` : `items ${range.from} to ${range.to}`;
  return `[${which} of ${range.total} of ${name}${fields.length === 0 ? "" : `; fields ${fields.join(", ")}`}]`;
}

/** The range of the same size that follows, while items are left. */
function nextLine(from: number, to: number, total: number): string[] {
  return to < total ? [`[next: --items ${to + 1}-${Math.min(total, to + (to - from + 1))}]`] : [];
}

/** The fields asked for of a result that is one object. */
function objectSlice(value: JsonObject, fields: readonly string[], name: string): Slice {
  const one = picked(value, fields);
  if (one.found === 0) {
    return noneOfThose(
      name,
      Object.keys(value).map((each) => clip(oneLine(each), NAME_CHARS)),
    );
  }
  return { text: `[fields ${fields.join(", ")} of ${name}]\n${JSON.stringify(one.value)}` };
}

/** Each item behind its number, whole or with only `fields`; undefined when none of the items has any of the fields. */
function itemLines(items: readonly Json[], from: number, fields: readonly string[]): string[] | undefined {
  if (fields.length === 0) {
    return items.map((item, at) => `${from + at}. ${JSON.stringify(item)}`);
  }
  const each = items.map((item) => picked(item, fields));
  return each.every((one) => one.found === 0) ? undefined : each.map((one, at) => `${from + at}. ${JSON.stringify(one.value)}`);
}

/** The flags of `sylo task read` that pick a part, as they were written. */
export interface PartAsked {
  readonly items?: string | undefined;
  readonly fields?: string | undefined;
  readonly list?: string | undefined;
}

/** Why a part was not read: a flag that does not read (`bad_items`, `bad_fields`), or what `SliceRefusal` names. */
export type PartRefusal = "bad_items" | "bad_fields" | SliceRefusal["why"];

/** The part of `text` the flags ask for, read from them as they were written; the reason when a flag does not read or the text has no such part. */
export function readPart(text: string, asked: PartAsked, name: string): { readonly text: string } | { readonly refused: PartRefusal } {
  const items = asked.items === undefined ? undefined : itemRange(asked.items);
  if (asked.items !== undefined && items === undefined) {
    return { refused: "bad_items" };
  }
  const fields = asked.fields === undefined ? undefined : fieldNames(asked.fields);
  if (asked.fields !== undefined && fields === undefined) {
    return { refused: "bad_fields" };
  }
  const list = asked.list?.trim();
  const slice = sliceResult(
    text,
    { ...(items === undefined ? {} : { items }), ...(fields === undefined ? {} : { fields }), ...(list === undefined || list === "" ? {} : { list }) },
    name,
  );
  return "why" in slice ? { refused: slice.why } : slice;
}
