// The forms of `extract`'s arguments and answer (the browser-box spec, rule 198): the selectors it takes, a field as the command line and the wire both write it, and the
// result's rows. Pure, so your Sylo and the box read the same text the same way.

/** What a field reads of the element it names, in the order the spec lists them. */
export const extractReads = ["text", "href", "src", "alt", "title", "label", "datetime"] as const;
export type ExtractRead = (typeof extractReads)[number];

/** The most fields one call reads, the most rows it skips, the most rows it answers and how many it answers when it is not told. */
export const MAX_EXTRACT_FIELDS = 12;
export const MAX_EXTRACT_SKIP = 10_000;
export const MAX_EXTRACT_LIMIT = 200;
export const DEFAULT_EXTRACT_LIMIT = 50;
/** The most elements one call looks at, rows and fields together: past it the box stops and says how many rows it did not reach. */
export const MAX_EXTRACT_SCANNED = 5000;
/** The most code points of a selector. */
export const MAX_EXTRACT_SELECTOR = 200;
/** The text a value that is an address only the person acts on, or that a sign-in could be in, is written as. */
export const HIDDEN_ADDRESS = "(hidden)";

const NAME = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const REFUSED = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
// The characters a selector is written in: names, the combinators and the attribute and structural forms. No backslash (an escape could spell a word this check looks for),
// brace, semicolon, slash or angle bracket.
const SELECTOR_CHARACTERS = /^[\p{L}\p{N} _\-#.,>+~*[\]=^$|"':()]+$/u;
// The pseudo-classes a selector may name: ones that depend on the tree's shape alone. Any that reads a control's state (`:checked`, `:valid`, `:placeholder-shown`, `:focus`,
// `:autofill`, ...) would tell the reader of the rows what a field holds, one yes or no at a time, and a pseudo-element selects nothing.
const SHAPE_PSEUDOS: ReadonlySet<string> = new Set([
  "first-child",
  "last-child",
  "only-child",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "empty",
  "not",
  "is",
  "where",
  "has",
]);

/**
 * Whether a selector is one `extract` takes: a line of at most 200 code points in the characters above, with only tree-shape pseudo-classes and no attribute selector that
 * mentions `value` (a field's own value attribute, which a selector could compare a letter at a time). Whether it is valid CSS is the page's engine's to say.
 */
export function isExtractSelector(value: unknown): value is string {
  if (typeof value !== "string" || !value.isWellFormed() || value.trim() === "" || [...value].length > MAX_EXTRACT_SELECTOR || REFUSED.test(value)) {
    return false;
  }
  if (!SELECTOR_CHARACTERS.test(value)) {
    return false;
  }
  for (const group of value.matchAll(/\[[^\]]*\]/gu)) {
    if (/value/iu.test(group[0])) {
      return false;
    }
  }
  const colons = value.match(/:+[^:\s,>+~*[\]=^$|"'()#.]*/gu) ?? [];
  return colons.every((each) => each.startsWith(":") && !each.startsWith("::") && SHAPE_PSEUDOS.has(each.slice(1).toLowerCase()));
}

/** A field of an extract: the name its column has, the selector of the element below the row to read (none: the row itself) and what to read of it. */
export interface ExtractField {
  readonly name: string;
  readonly at: string | undefined;
  readonly read: ExtractRead;
}

/**
 * A field as one text: `<name>=<selector>@<read>`, the selector empty for the row itself. The command line's `--field` and the wire's `fields` write it alike. The name has
 * no `=` or `@` and the read none of either, so the first `=` and the last `@` split it whichever characters the selector holds.
 */
export function parseExtractField(text: unknown): ExtractField | undefined {
  if (typeof text !== "string") {
    return undefined;
  }
  const equals = text.indexOf("=");
  const at = text.lastIndexOf("@");
  if (equals < 1 || at < equals) {
    return undefined;
  }
  const [name, selector, read] = [text.slice(0, equals), text.slice(equals + 1, at), text.slice(at + 1)];
  const reads: readonly string[] = extractReads;
  if (name.length > 32 || !NAME.test(name) || !reads.includes(read) || (selector !== "" && !isExtractSelector(selector))) {
    return undefined;
  }
  return { name, at: selector === "" ? undefined : selector, read: read as ExtractRead };
}

/** The fields of a call: 1 to 12 texts that each read as a field, with no name twice. */
export function parseExtractFields(value: unknown): readonly ExtractField[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_EXTRACT_FIELDS) {
    return undefined;
  }
  const fields = value.map(parseExtractField);
  if (fields.some((each) => each === undefined)) {
    return undefined;
  }
  const read = fields as readonly ExtractField[];
  return new Set(read.map((each) => each.name)).size === read.length ? read : undefined;
}

/** The result's rows (rule 198): one list of values for each row, in the order of the call's fields, and how many rows more the page holds than were written. */
export interface BoxExtract {
  readonly rows: readonly (readonly (string | null)[])[];
  readonly more: number;
}

/** An `extract` result as rule 198 gives it, `{"rows":[[...]],"more":n}`; undefined for anything else. */
export function readBoxExtract(text: string): BoxExtract | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const members = Object.entries(parsed);
  const { rows, more } = parsed as { rows?: unknown; more?: unknown };
  const fine =
    members.length === 2 &&
    typeof more === "number" &&
    Number.isSafeInteger(more) &&
    more >= 0 &&
    Array.isArray(rows) &&
    rows.every(
      (row) => Array.isArray(row) && row.length >= 1 && row.length <= MAX_EXTRACT_FIELDS && row.every((cell) => cell === null || typeof cell === "string"),
    );
  return fine ? { rows: rows as BoxExtract["rows"], more } : undefined;
}
