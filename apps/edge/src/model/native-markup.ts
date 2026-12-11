// A model's own tool-call markup, written into its words. Most open models were trained to call a tool by writing special markup (DeepSeek's
// `<｜DSML｜ invoke name="sylo">`, Qwen's and Hermes' `<tool_call>`, Llama's `<function=...>` and `<|python_tag|>`, Mistral's `[TOOL_CALLS]`), and the
// provider turns it into a structured call. A provider that does not, or a request that forbids the call (`tool_choice: none`) or goes to an endpoint
// that drops it, hands the markup back as text: the call never runs and the markup may reach the person. Text never runs, in any form: the only call is
// a native one from the provider. This file tells where markup starts (`markupStart`), so the words stop there and none of it reaches the person, and reads
// what it says (`callsWritten`) for two things only: to tell whether it is the model quoting what it read (the command it holds is in a tool result), and to
// show the model its own lost call when it is asked once more to make it with the tool. It is told by the markup's shape and not by a model or a tool name.
//
// Whole literals, since module scope may hold nothing built at run time (tools/biome/module-state.grit). `ZW` below stands for the zero-width characters a
// provider puts inside special tokens (`<ZW｜DSML｜`): U+200B to U+200D, U+2060 and U+FEFF.

import type { JsonObject, JsonValue, Tool } from "./contract.ts";

// Where a reply starts to write a call: a special token (`<｜DSML｜`, `<｜tool▁calls▁begin｜>`, `<|python_tag|>`; the bar is fullwidth or ASCII), or a tag
// that only a call opens (`<invoke`, `<function_calls>`, `<tool_call>`, `<function=`), or Mistral's `[TOOL_CALLS]`, or gpt-oss's `<|channel|>commentary to=`.
// Every unbounded run here and in `toolOpenings` is of word characters or of blanks, and the rest is short: `openingWeight` counts on both.
const START =
  /<[\u200B-\u200D\u2060\uFEFF]*(?:[|｜][\u200B-\u200D\u2060\uFEFF]*(?:DSML|tool[▁_ ]|python_tag|channel[|｜]>\s*\w+\s+to=)|(?:[a-z]+:)?(?:invoke|function_calls?|tool_calls?)[\s>]|function=)|\[TOOL_CALLS\]/i;

// What a marker is written as once its zero-width characters are gone and the bar is ASCII, to tell a tail that may still become one.
const PREFIXES: readonly string[] = Object.freeze([
  "<|dsml",
  "<|tool▁",
  "<|tool_",
  "<|tool ",
  "<|python_tag",
  "<|channel|>",
  "<invoke ",
  "<function_call",
  "<tool_call",
  "<function=",
  "[tool_calls]",
]);

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/;

/** A global copy of a pattern, made per call: a regular expression with the g flag keeps its `lastIndex` between calls, so none is made at module scope. */
function every(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, `${pattern.flags}g`);
}
const LONGEST_PREFIX = 40;
/** The most the end of the words is read back for a JSON opening (`jsonHold`), and so the most held back: what a reader of them never goes back past. */
const HOLD_REACH = 200;

/** The text with a provider's zero-width characters taken out and the fullwidth bar made ASCII: the form every parser below reads. */
function plain(text: string): string {
  return text.replace(every(ZERO_WIDTH), "").replaceAll("｜", "|");
}

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A call written as JSON opens with an object that names the tool as its first keys' value: Llama's `{"name": "sylo", "parameters": {...}}`, OpenAI's
// `{"type": "function", "function": {"name": "sylo", ...}}`, Command-R's `Action: ```json [{"tool_name": "sylo", ...}]`. Only a call opens one: an object
// that names a tool this request offers.
const JSON_KEYS = ["name", "tool_name", "tool", "function_name"] as const;

/** The patterns that open a call written after the offered tools' own names: a tag called after the tool, and a JSON object that names it. */
function toolOpenings(tools: readonly Tool[]): RegExp | undefined {
  const names = tools.map((tool) => escaped(tool.name));
  if (names.length === 0) {
    return undefined;
  }
  const any = names.join("|");
  const tag = `<(?:${any})(?=[\\s>/])`;
  const json = `(?:Action:\\s*\`\`\`(?:json)?\\s*)?(?:\\[\\s*)?\\{\\s*(?:"[a-z_]+"\\s*:\\s*"[^"\\n]{0,30}"\\s*,\\s*){0,2}(?:"function"\\s*:\\s*\\{\\s*)?"(?:${JSON_KEYS.join("|")})"\\s*:\\s*"(?:${any})"`;
  return new RegExp(`${tag}|${json}`, "i");
}

/** Where the code blocks of `text` are, as `[from, to)`: a fence line to the one that closes it (or the text's end, while it is open). Markup in one is words. */
function codeBlocks(text: string): readonly (readonly [number, number])[] {
  const blocks: [number, number][] = [];
  let open: number | undefined;
  let at = 0;
  for (const line of text.split("\n")) {
    if (/^[ \t]{0,3}(?:```|~~~)/.test(line)) {
      if (open === undefined) {
        open = at;
      } else {
        blocks.push([open, at + line.length]);
        open = undefined;
      }
    }
    at += line.length + 1;
  }
  if (open !== undefined) {
    blocks.push([open, text.length + 1]);
  }
  return blocks;
}

/**
 * Where `text` starts to write a call as markup, or -1: the first opening of any family (a special token, a tag only a call opens, a tag or a JSON object
 * named after one of `tools`) that is not inside a code block. A model that explains how calls look writes them in one, and they are words there: never
 * cut, never made a call. `Action: ```json` is the one fence that opens a call, since it is how one family writes it.
 */
export function markupStart(text: string, tools: readonly Tool[] = []): number {
  const own = toolOpenings(tools);
  const blocks = codeBlocks(text);
  const found: number[] = [];
  for (const pattern of [START, own]) {
    if (pattern === undefined) {
      continue;
    }
    for (const each of text.matchAll(every(pattern))) {
      if (!inBlock(blocks, each.index)) {
        found.push(each.index);
        break;
      }
    }
  }
  return found.length === 0 ? -1 : Math.min(...found);
}

type Blocks = readonly (readonly [number, number])[];

function inBlock(blocks: Blocks, at: number): boolean {
  return blocks.some(([start, end]) => at >= start && at < end);
}

/** The openings a JSON call may be written as, blanks taken out and in lower case, for the tools' names: what a tail is tested against while it streams. */
function jsonOpenings(names: readonly string[]): readonly string[] {
  const openings = names.flatMap((name) =>
    JSON_KEYS.flatMap((key) => [
      `{"${key}":"${name}`,
      `{"type":"function","${key}":"${name}`,
      `{"function":{"${key}":"${name}`,
      `{"type":"function","function":{"${key}":"${name}`,
    ]),
  );
  return [
    "action:",
    ...openings,
    ...openings.map((each) => `[${each}`),
    ...openings.flatMap((each) => [`action:\`\`\`json${each}`, `action:\`\`\`json[${each}`]),
  ];
}

/** Whether a character of the text is in a code block, by its index. */
type InBlock = (at: number) => boolean;

/** What a tail is tested against while it streams, for the offered tools' names: the markers and a tag named after each tool, the JSON openings, and `seek`. */
interface Openings {
  readonly tags: readonly string[];
  readonly json: readonly string[];
  /** Where a JSON opening may start: `{`, `[` or `Action:` in any case (only `a` and `A` lower to `a`). Global, so its own to each reader. */
  readonly seek: RegExp;
}

function openingsOf(names: readonly string[]): Openings {
  return { tags: [...PREFIXES, ...names.map((name) => `<${name}`)], json: jsonOpenings(names), seek: /[[{]|a(?=ction:)/gi };
}

/**
 * How many characters at the end of `text` may be the start of a tag or special token that the next delta completes (0 when none or inside a code block).
 * `angle` is where the last `<` or `[` is. A tail longer than `LONGEST_PREFIX * 2` holds nothing, so it is never read.
 */
function tagHold(text: string, angle: number, within: InBlock, tags: readonly string[]): number {
  if (angle === -1 || within(angle) || text.length - angle > LONGEST_PREFIX * 2) {
    return 0;
  }
  const tail = plain(text.slice(angle)).toLowerCase();
  return tail.length <= LONGEST_PREFIX && tags.some((each) => each.startsWith(tail) || tail.startsWith(each)) ? text.length - angle : 0;
}

/** The same for a JSON object, or `Action:`, near the end whose text without its blanks is still the start of an opening that names an offered tool. */
function jsonHold(text: string, within: InBlock, { json, seek }: Openings): number {
  let most = 0;
  seek.lastIndex = Math.max(0, text.length - HOLD_REACH);
  for (let found: RegExpExecArray | null = seek.exec(text); found !== null && most < text.length - found.index; found = seek.exec(text)) {
    if (!within(found.index)) {
      const tail = text.slice(found.index).replace(/\s+/g, "").toLowerCase();
      most = json.some((each) => each.startsWith(tail)) ? text.length - found.index : most;
    }
  }
  return most;
}

/** The same for `Action:` written so far, at a word start. */
function actionHold(text: string, within: InBlock, floor: number): number {
  for (let size = 6; size >= 1 && size > floor; size -= 1) {
    const before = text.charAt(text.length - size - 1);
    const at = text.length - size;
    // only `a` and `A` lower to `a`, so most tails are told without a copy
    const opens = (text.charCodeAt(at) | 0x20) === 0x61;
    if (text.length >= size && opens && (before === "" || /\s/.test(before)) && "action:".startsWith(text.slice(-size).toLowerCase())) {
      return within(at) ? 0 : size;
    }
  }
  return 0;
}

/** What `markupHoldBack` gives, with where the code blocks are and the last `<` or `[` told by the caller. */
function holdBackOf(text: string, angle: number, within: InBlock, openings: Openings): number {
  const most = Math.max(tagHold(text, angle, within, openings.tags), jsonHold(text, within, openings));
  return Math.max(most, actionHold(text, within, most));
}

/**
 * How many characters at the end of `text` (which holds no markup yet) may be the start of one that the next delta completes, so they are held back from
 * the person until it does: a lone `<`, `<｜DS`, `[TOOL_`, a name whose next character decides it (`<tool_call`, `<sylo`), a JSON object that may yet name
 * a tool (`{"na`). Everything else is free to stream. A tail inside a code block is no start of anything.
 */
export function markupHoldBack(text: string, tools: readonly Tool[] = []): number {
  const blocks = codeBlocks(text);
  const names = tools.map((tool) => tool.name.toLowerCase());
  const angle = Math.max(text.lastIndexOf("<"), text.lastIndexOf("["));
  return holdBackOf(text, angle, (at) => inBlock(blocks, at), openingsOf(names));
}

// A fence line: up to three blanks, then three backticks or tildes, which only the first six characters of a line can hold.
const FENCE_LINE = /^[ \t]{0,3}(?:```|~~~)/;
const FENCE_CHARS = 6;

/** Where a text's code blocks are as it grows, each line read once: what `codeBlocks` gives for the text so far. */
class Fences {
  /** The blocks the lines that have ended open and close, as `[from, to)`, in order. */
  readonly #closed: [number, number][] = [];
  /** Where the block the lines that have ended left open starts. */
  #open: number | undefined;
  /** Where the line still being written starts, and as much of its first `FENCE_CHARS` characters as is written. */
  #line = 0;
  #head = "";

  /** Reads `words`, which go on from the text read so far at `at`. */
  add(words: string, at: number): void {
    let start = 0;
    for (let end = words.indexOf("\n"); end !== -1; end = words.indexOf("\n", end + 1)) {
      this.#extend(words, start, end);
      if (FENCE_LINE.test(this.#head)) {
        if (this.#open === undefined) {
          this.#open = this.#line;
        } else {
          this.#closed.push([this.#open, at + end]);
          this.#open = undefined;
        }
      }
      this.#line = at + end + 1;
      this.#head = "";
      start = end + 1;
    }
    this.#extend(words, start, words.length);
  }

  /** Whether `at` is in a code block of the text read so far, `length` long: the line still being written opens or closes one when it is a fence so far. */
  holds(at: number, length: number): boolean {
    let open = this.#open;
    if (FENCE_LINE.test(this.#head)) {
      if (open !== undefined && at >= open && at < length) {
        return true;
      }
      open = open === undefined ? this.#line : undefined;
    }
    if (open !== undefined && at >= open) {
      return at < length + 1;
    }
    // the last block that starts at or before `at`
    let low = 0;
    let high = this.#closed.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.#closed[middle]?.[0] ?? 0) <= at) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const block = this.#closed[low - 1];
    return block !== undefined && at < block[1];
  }

  #extend(words: string, from: number, to: number): void {
    if (this.#head.length < FENCE_CHARS) {
      this.#head += words.slice(from, Math.min(to, from + FENCE_CHARS - this.#head.length));
    }
  }
}

/**
 * The most an opening's text can weigh (`START`, `toolOpenings`), for tools whose longest name is `longest`: a character weighs 1 when it is neither a word
 * character nor a blank, or when its kind differs from the one before it (`charKind`). Every run of unbounded length in an opening is of word characters or of
 * blanks, so only its first character weighs; the rest of an opening is under 140 characters and the name. Text that weighs more holds no opening. Twice that.
 */
function openingWeight(longest: number): number {
  return 280 + 2 * longest;
}

// What `\s` and the zero-width characters are past ASCII; `\w` has none there.
const WIDE_BLANK = /[\s\u200B-\u200D\u2060]/;

/** A character's kind: a word character as `\w` reads one (1), a blank as `\s` reads one or a zero-width character (2), anything else (0). */
function charKind(code: number): number {
  if (code >= 0x80) {
    return WIDE_BLANK.test(String.fromCharCode(code)) ? 2 : 0;
  }
  if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f) {
    return 1;
  }
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) ? 2 : 0;
}

/** The longest window the end of the words kept for reading holds; a longer one (a run of blanks) is read in the whole words. */
const TAIL_MOST = 4_096;
/** How much of the end of the words kept for reading may no longer be read before it is let go: each read copies what is kept. */
const TAIL_SLACK = 256;

/**
 * A reply's words as they stream, with `markupStart` and `markupHoldBack` of them at the cost of what each delta adds, where reading the whole reply on every
 * delta cost its square.
 *
 * An opening a delta completes, or whose end it decides, starts in the window: further back the words weigh more than an opening can (`openingWeight`), so
 * everything there reads to every opening as it did before the delta, and nothing outside a code block opened there, or the reply would be cut already. So only
 * the window is searched, and only when an opening starts in it outside a code block are the whole words read as `markupStart` reads them, which says where.
 * Every other read stays in `#tail`: the whole words are a string only added to, and reading one that was added to copies all of it.
 */
export class MarkupWatch {
  readonly #tools: readonly Tool[];
  readonly #patterns: readonly RegExp[];
  readonly #openings: Openings;
  readonly #weight: number;
  readonly #fences = new Fences();
  #whole = "";
  /** The end of the words from `#tailAt` on. */
  #tail = "";
  #tailAt = 0;
  /** Where the last `<` or `[` is, and the last `<`, `[` or `{`: an opening holds one of the three. */
  #angle = -1;
  #bracket = -1;
  /** The kind of the last character, and where the characters that weigh are (`openingWeight`), from `#heavy[#lightest]` on. */
  #kind = -1;
  /** Whether what was added can complete an opening, and the short tail that tells the three openings ending in a word character. */
  #decisive = false;
  #ending = "";
  #wordEndingRead: boolean = false;
  readonly #heavy: number[] = [];
  #lightest = 0;
  /** Where the window starts: the earliest character after which the words weigh no more than an opening can. */
  #from = 0;
  /** The window as it was when `start` was last asked: an opening the next delta completes starts in it. */
  #window = 0;

  constructor(tools: readonly Tool[] = []) {
    this.#tools = tools;
    const own = toolOpenings(tools);
    this.#patterns = own === undefined ? [every(START)] : [every(START), every(own)];
    const names = tools.map((tool) => tool.name.toLowerCase());
    this.#openings = openingsOf(names);
    this.#weight = openingWeight(Math.max(0, ...names.map((name) => name.length)));
  }

  /** The words so far. */
  get text(): string {
    return this.#whole;
  }

  get length(): number {
    return this.#whole.length;
  }

  /** The words from `from` to `to`, read from the end kept when `from` is in it, which it is for anything the hold-back held back (`HOLD_REACH`). */
  slice(from: number, to: number): string {
    return from >= this.#tailAt ? this.#tail.slice(from - this.#tailAt, to - this.#tailAt) : this.#whole.slice(from, to);
  }

  add(words: string): void {
    const at = this.#whole.length;
    this.#keep(at);
    this.#whole += words;
    this.#tail += words;
    for (let index = 0; index < words.length; index += 1) {
      const code = words.charCodeAt(index);
      if (code === 0x3c || code === 0x5b) {
        this.#angle = at + index;
      }
      if (code === 0x3c || code === 0x5b || code === 0x7b) {
        this.#bracket = at + index;
      }
      const kind = charKind(code);
      if (kind === 0 || kind !== this.#kind) {
        this.#heavy.push(at + index);
        this.#decisive = true;
        this.#wordEndingRead = false;
      }
      this.#kind = kind;
      this.#extendEnding(words.charAt(index));
    }
    // the window starts after the heaviest characters past its weight
    const over = this.#heavy.length - this.#lightest - this.#weight;
    if (over > 0) {
      this.#lightest += over;
      this.#from = (this.#heavy[this.#lightest - 1] ?? -1) + 1;
    }
    if (this.#lightest > this.#weight) {
      this.#heavy.splice(0, this.#lightest);
      this.#lightest = 0;
    }
    this.#fences.add(words, at);
  }

  /** What `markupStart(this.text, tools)` gives; asked after each delta until it gives a start. */
  start(): number {
    const from = this.#window;
    this.#window = this.#from;
    if (this.#bracket < from || !this.#decisive) {
      return -1;
    }
    const opens = this.#opens(from);
    this.#decisive = opens;
    return opens ? markupStart(this.#whole, this.#tools) : -1;
  }

  /** What `markupHoldBack(this.text, tools)` gives. */
  holdBack(): number {
    const angle = this.#angle < this.#tailAt ? -1 : this.#angle - this.#tailAt;
    const within = (at: number): boolean => this.#fences.holds(this.#tailAt + at, this.#whole.length);
    return holdBackOf(this.#tail, angle, within, this.#openings);
  }

  /** Whether an opening of any family starts at or after `from` outside a code block. Each place one starts is tried, as `markupStart` would reach it. */
  #opens(from: number): boolean {
    const [text, offset] = from >= this.#tailAt ? [this.#tail, this.#tailAt] : [this.#whole, 0];
    for (const pattern of this.#patterns) {
      pattern.lastIndex = from - offset;
      for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
        if (!this.#fences.holds(offset + found.index, this.#whole.length)) {
          return true;
        }
        pattern.lastIndex = found.index + 1;
      }
    }
    return false;
  }

  /** Notes a word-ended opening once in each run: after one fails, more word characters cannot make a later one start at the same bracket. */
  #extendEnding(char: string): void {
    this.#ending = `${this.#ending}${char}`.slice(-10);
    if (this.#wordEndingRead) {
      return;
    }
    this.#wordEndingRead = /(?:dsml|tool_|python_tag)$/i.test(this.#ending);
    this.#decisive ||= this.#wordEndingRead;
  }

  /**
   * Lets go of the start of `#tail` that nothing reads again once the words are longer than `length`: before the window of the next `start` and the reach of
   * the hold-back, or before the reach alone when the window is long (a reply's run of blanks, which the whole words are read for).
   */
  #keep(length: number): void {
    const reach = Math.max(0, length - HOLD_REACH);
    const keep = length - this.#window > TAIL_MOST ? reach : Math.min(this.#window, reach);
    if (keep - this.#tailAt > TAIL_SLACK) {
      this.#tail = this.#tail.slice(keep - this.#tailAt);
      this.#tailAt = keep;
    }
  }
}

/** One call as the markup wrote it, before it is checked against a tool. */
interface Written {
  readonly name: string;
  /** Parameter values as written: strings for markup that gives each its own tag, a JSON value for markup that gives the arguments as an object. */
  readonly values: Readonly<Record<string, string | JsonValue>>;
  /** Parameter names a markup said are not strings (DeepSeek's `string="false"`): their text is JSON. */
  readonly json: ReadonlySet<string>;
}

// `<|DSML| invoke name="sylo">` ... `</|DSML| invoke>`, and the same without the prefix or with another (`<invoke`). The call needs its closing tag: a
// reply cut off in the middle of one is no call.
const INVOKE = /<(?:\|DSML\|\s*)?(?:[a-z]+:)?invoke\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/(?:\|DSML\|\s*)?(?:[a-z]+:)?invoke\s*>/i;
const PARAMETER =
  /<(?:\|DSML\|\s*)?(?:[a-z]+:)?parameter\s+name\s*=\s*"([^"]+)"(?:\s+string\s*=\s*"(true|false)")?\s*>([\s\S]*?)<\/(?:\|DSML\|\s*)?(?:[a-z]+:)?parameter\s*>/i;
// Qwen's coder format and Llama's: `<function=NAME><parameter=P>value</parameter></function>`, or `<function=NAME>{json}</function>`.
const FUNCTION = /<function=([^>\s]+)\s*>([\s\S]*?)<\/function\s*>/i;
const EQUALS_PARAMETER = /<parameter=([^>\s]+)\s*>([\s\S]*?)<\/parameter\s*>/i;
// DeepSeek's earlier special tokens: `<|tool▁call▁begin|>function<|tool▁sep|>NAME` and then the arguments as JSON, fenced or bare, to `<|tool▁call▁end|>`.
const TOKEN_CALL =
  /<\|tool[▁_ ]call[▁_ ]begin\|>\s*(?:function\s*)?(?:<\|tool[▁_ ]sep\|>)?\s*([\w.-]+)\s*(?:<\|tool[▁_ ]sep\|>)?\s*([\s\S]*?)\s*<\|tool[▁_ ]call[▁_ ]end\|>/i;
const TAGGED = /<(tool_call|function_call)\s*>([\s\S]*?)<\/\1\s*>/i;
// GLM's: `<tool_call>NAME<arg_key>K</arg_key><arg_value>V</arg_value>...</tool_call>`, the name first and each argument as a pair of tags.
const ARG_KEYED = /^\s*([\w.-]+)\s*((?:<arg_key>[\s\S]*?<\/arg_key>\s*<arg_value>[\s\S]*?<\/arg_value>\s*)+)$/i;
const ARG_PAIR = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/i;
// gpt-oss's: `<|channel|>commentary to=functions.NAME <|constrain|>json<|message|>{json}<|call|>`, or with `to=NAME tool_call` and the JSON on the next line.
const CHANNEL = /^[^{<]*?to=(?:functions\.)?([\w.-]+)[^{]*(\{[\s\S]*)$/i;
const PYTHON_TAG = /<\|python_tag\|>([\s\S]*)$/i;
const TOOL_CALLS = /\[TOOL_CALLS\]\s*([\s\S]*)$/i;
const FENCE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

function isObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): JsonValue | undefined {
  const fenced: RegExpExecArray | null = FENCE.exec(text.trim());
  const bare = fenced?.[1] ?? text.trim();
  try {
    return JSON.parse(bare) as JsonValue;
  } catch {
    return undefined;
  }
}

/** The tool name a JSON call gives, under any of the keys models use. */
function jsonName(item: Record<string, JsonValue>): JsonValue | undefined {
  const fn = isObject(item.function) ? item.function : {};
  return item.name ?? item.tool_name ?? item.function_name ?? (typeof item.tool === "string" ? item.tool : undefined) ?? fn.name;
}

/** The arguments a JSON call gives: an object, or JSON text of one, under any of the keys models use. */
function jsonArguments(item: Record<string, JsonValue>): JsonValue | undefined {
  const fn = isObject(item.function) ? item.function : {};
  const raw = item.arguments ?? item.parameters ?? item.args ?? fn.arguments ?? {};
  return typeof raw === "string" ? parseJson(raw) : raw;
}

/** A call written as JSON: `{"name": ..., "arguments": {...}}`, with `parameters` or `args` for `arguments`, or a list of them. */
function fromJson(value: JsonValue | undefined): Written[] {
  const each = Array.isArray(value) ? value : [value];
  const calls: Written[] = [];
  for (const item of each) {
    if (!isObject(item)) {
      return [];
    }
    const name = jsonName(item);
    const args = jsonArguments(item);
    if (typeof name !== "string" || !isObject(args)) {
      return [];
    }
    calls.push({ name, values: args, json: new Set() });
  }
  return calls;
}

function invokes(markup: string): Written[] {
  const calls: Written[] = [];
  for (const invoke of markup.matchAll(every(INVOKE))) {
    const values: Record<string, string> = {};
    const json = new Set<string>();
    for (const parameter of (invoke[2] ?? "").matchAll(every(PARAMETER))) {
      const name = parameter[1] ?? "";
      values[name] = parameter[3] ?? "";
      if (parameter[2] === "false") {
        json.add(name);
      }
    }
    calls.push({ name: invoke[1] ?? "", values, json });
  }
  return calls;
}

function functions(markup: string): Written[] {
  const calls: Written[] = [];
  for (const each of markup.matchAll(every(FUNCTION))) {
    const body = each[2] ?? "";
    const values: Record<string, string> = {};
    for (const parameter of body.matchAll(every(EQUALS_PARAMETER))) {
      values[parameter[1] ?? ""] = parameter[2] ?? "";
    }
    if (Object.keys(values).length > 0) {
      calls.push({ name: each[1] ?? "", values, json: new Set() });
      continue;
    }
    const args = parseJson(body);
    calls.push({ name: each[1] ?? "", values: isObject(args) ? args : {}, json: new Set() });
  }
  return calls;
}

function channelCalls(markup: string): Written[] {
  const calls: Written[] = [];
  for (const segment of markup.split("<|channel|>").slice(1)) {
    const found: RegExpExecArray | null = CHANNEL.exec(segment);
    const json = (found?.[2] ?? "").split("<|")[0] ?? "";
    const args = parseJson(json);
    if (found === null || !isObject(args)) {
      return [];
    }
    calls.push({ name: found[1] ?? "", values: args, json: new Set() });
  }
  return calls;
}

function tokenCalls(markup: string): Written[] {
  const calls: Written[] = [];
  for (const each of markup.matchAll(every(TOKEN_CALL))) {
    const args = parseJson(each[2] ?? "");
    calls.push({ name: each[1] ?? "", values: isObject(args) ? args : {}, json: new Set() });
  }
  return calls;
}

/** GLM's `NAME<arg_key>K</arg_key><arg_value>V</arg_value>...` body, as a call. */
function argKeyed(body: string): Written[] {
  const keyed: RegExpExecArray | null = ARG_KEYED.exec(body);
  if (keyed === null) {
    return [];
  }
  const values: Record<string, string> = {};
  for (const pair of (keyed[2] ?? "").matchAll(every(ARG_PAIR))) {
    values[(pair[1] ?? "").trim()] = pair[2] ?? "";
  }
  return [{ name: keyed[1] ?? "", values, json: new Set() }];
}

/** A body that is only the text of the one string parameter a single tool has, as that tool's call. */
function soleText(body: string, tools: readonly Tool[]): Written[] {
  const [tool] = tools;
  const only = tools.length === 1 ? soleString(tool) : undefined;
  if (tool === undefined || only === undefined || body === "" || body.startsWith("{") || body.startsWith("<")) {
    return [];
  }
  return [{ name: tool.name, values: { [only]: body.replace(/^`+|`+$/g, "").trim() }, json: new Set() }];
}

/**
 * The calls a `<tool_call>` tag holds: JSON naming the tool, `<function=...>`, GLM's key and value tags, or, for the one tool whose only parameter is a
 * string (the `sylo` command line), the text itself, which is what a model writes when it has only that parameter to give. The first reading that
 * finds a call is the body's; a body none of them reads makes the whole markup unrecoverable.
 */
function tagged(markup: string, tools: readonly Tool[]): Written[] {
  const calls: Written[] = [];
  for (const each of markup.matchAll(every(TAGGED))) {
    const body = (each[2] ?? "").trim();
    const found = [fromJson(parseJson(body)), functions(body), argKeyed(body), soleText(body, tools)].find((reading) => reading.length > 0);
    if (found === undefined) {
      return [];
    }
    calls.push(...found);
  }
  return calls;
}

const ACTION_FENCE = /^\s*Action:\s*```(?:json)?\s*/i;

/** The index of the quote that closes the JSON string whose opening quote is at `open`, or the text's end. */
function stringEnd(text: string, open: number): number {
  let at = open + 1;
  while (at < text.length && text.charAt(at) !== '"') {
    at += text.charAt(at) === "\\" ? 2 : 1;
  }
  return at;
}

/** Where the JSON value that starts `text` ends (the index after its closing bracket), or undefined when it never closes. */
function balancedEnd(text: string): number | undefined {
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (char === '"') {
      at = stringEnd(text, at);
    } else if (char === "{" || char === "[") {
      depth += 1;
    } else if ((char === "}" || char === "]") && --depth === 0) {
      return at + 1;
    }
  }
  return undefined;
}

/**
 * A call that is only JSON: Llama's `{"name": ..., "parameters": ...}`, OpenAI's function shape, Command-R's `Action: ```json [{"tool_name": ...}]`. The
 * object must close; what follows it (a closing fence, words about it) is no part of it, since this only reads what the markup says and never runs it.
 */
function bareJson(markup: string): Written[] {
  const text = markup.replace(ACTION_FENCE, "").trimStart();
  const end = /^[[{]/.test(text) ? balancedEnd(text) : undefined;
  return end === undefined ? [] : fromJson(parseJson(text.slice(0, end)));
}

function unescapeAttribute(value: string): string {
  return value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/** What one tag named after `tool` holds as the call's arguments (attributes, a JSON object, or the one string parameter's text), or undefined for a made-up shape. */
function toolTagValues(attributes: string, body: string, tool: Tool): Record<string, string | JsonValue> | undefined {
  const values: Record<string, string | JsonValue> = {};
  for (const attribute of attributes.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) {
    values[attribute[1] ?? ""] = unescapeAttribute(attribute[2] ?? "");
  }
  const parsed = body === "" ? undefined : parseJson(body);
  const only = soleString(tool);
  if (isObject(parsed)) {
    return Object.assign(values, parsed);
  }
  if (body === "") {
    return values;
  }
  const plainText = only !== undefined && Object.keys(values).length === 0 && !body.startsWith("<") && !body.startsWith("{");
  return plainText ? { [only]: body.replace(/^`+|`+$/g, "").trim() } : undefined;
}

/**
 * A call written as a tag named after the tool, which a model that was given the tool's name writes: `<sylo call>{"command": "..."}</sylo>`, or the
 * arguments as attributes, `<sylo command="..."/>`. Whatever it holds is checked against the tool like every other, so a made-up shape is asked again.
 */
function toolTags(markup: string, tools: readonly Tool[]): Written[] {
  const calls: Written[] = [];
  for (const tool of tools) {
    const name = escaped(tool.name);
    const pattern = new RegExp(`<${name}(?:\\s+call)?((?:\\s+[\\w-]+\\s*=\\s*"[^"]*")*)\\s*(?:/>|>([\\s\\S]*?)</${name}\\s*>)`, "gi");
    for (const each of markup.matchAll(pattern)) {
      const values = toolTagValues(each[1] ?? "", (each[2] ?? "").trim(), tool);
      if (values === undefined) {
        return [];
      }
      calls.push({ name: tool.name, values, json: new Set() });
    }
  }
  return calls;
}

function properties(tool: Tool): Record<string, unknown> {
  const schema = isObject(tool.parameters as JsonValue) ? (tool.parameters as Record<string, unknown>) : {};
  return isObject(schema.properties as JsonValue) ? (schema.properties as Record<string, unknown>) : {};
}

function required(tool: Tool): readonly string[] {
  const schema = isObject(tool.parameters as JsonValue) ? (tool.parameters as Record<string, unknown>) : {};
  return Array.isArray(schema.required) ? schema.required.filter((each): each is string => typeof each === "string") : [];
}

/** The name of the tool's one parameter when it is the only one and a string. */
function soleString(tool: Tool | undefined): string | undefined {
  if (tool === undefined) {
    return undefined;
  }
  const names = Object.keys(properties(tool));
  const [only] = names;
  const kind = only === undefined ? undefined : (properties(tool)[only] as { type?: unknown } | undefined)?.type;
  return names.length === 1 && kind === "string" ? only : undefined;
}

/** The JSON Schema type name of a value. */
function kindOf(value: JsonValue): string {
  if (Array.isArray(value)) {
    return "array";
  }
  return value === null ? "null" : typeof value;
}

/** The text of a number parameter as a number, or undefined. */
function numberOf(text: string, whole: boolean): number | undefined {
  const number = Number(text);
  return text !== "" && Number.isFinite(number) && (!whole || Number.isInteger(number)) ? number : undefined;
}

/** One written value as the parameter's schema wants it, or undefined when it cannot be. */
function coerced(value: string | JsonValue, kind: unknown, isJson: boolean): JsonValue | undefined {
  if (typeof value !== "string") {
    return kind === undefined || kind === kindOf(value) ? value : undefined;
  }
  const text = value.trim();
  switch (kind) {
    case "number":
    case "integer":
      return numberOf(text, kind === "integer");
    case "boolean":
      return text === "true" || text === "false" ? text === "true" : undefined;
    case "array":
    case "object": {
      const parsed = parseJson(text);
      return parsed !== undefined && kindOf(parsed) === kind ? parsed : undefined;
    }
    default:
      return isJson ? (parseJson(text) ?? text) : text;
  }
}

/** The call as the tool takes it: its tool offered, its parameters known and of the right kind, every required one present. Undefined when any of that fails. */
function checked(written: Written, tools: readonly Tool[]): { readonly name: string; readonly arguments: JsonObject } | undefined {
  const tool = tools.find((each) => each.name === written.name) ?? tools.find((each) => each.name.toLowerCase() === written.name.toLowerCase());
  if (tool === undefined) {
    return undefined;
  }
  const known = properties(tool);
  const closed = (tool.parameters as { additionalProperties?: unknown } | undefined)?.additionalProperties === false;
  const args: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(written.values)) {
    const schema = known[key] as { type?: unknown } | undefined;
    if (schema === undefined && (closed || Object.keys(known).length > 0)) {
      return undefined;
    }
    const made = coerced(value, schema?.type, written.json.has(key));
    if (made === undefined) {
      return undefined;
    }
    args[key] = made;
  }
  return required(tool).every((key) => key in args) ? { name: tool.name, arguments: args } : undefined;
}

/** Every call the text writes, in any family, before any of them is checked against a tool. */
function writtenCalls(text: string, tools: readonly Tool[]): Written[] {
  const python: RegExpExecArray | null = PYTHON_TAG.exec(text);
  const mistral: RegExpExecArray | null = TOOL_CALLS.exec(text);
  const wrapped = tagged(text, tools);
  return [
    ...invokes(text),
    ...(wrapped.length === 0 ? functions(text) : wrapped),
    ...tokenCalls(text),
    ...channelCalls(text),
    ...(python === null ? [] : fromJson(parseJson(python[1] ?? ""))),
    ...(mistral === null ? [] : fromJson(parseJson(mistral[1] ?? ""))),
    ...bareJson(text),
    ...toolTags(text, tools),
  ];
}

/**
 * The calls `markup` (a reply's text from its first marker on) says against `tools`, or undefined when it says none cleanly: a call to a tool that was
 * not offered, a parameter it does not have, a value of the wrong kind or a missing one, a closing tag that never came, or no call at all. All or none.
 * Reading is all that is done with them: no call is made of markup, whatever it parses to.
 */
export function callsWritten(markup: string, tools: readonly Tool[]): { readonly name: string; readonly arguments: JsonObject }[] | undefined {
  if (tools.length === 0) {
    return undefined;
  }
  const calls = writtenCalls(plain(markup), tools).map((each) => checked(each, tools));
  if (calls.length === 0 || calls.some((call) => call === undefined)) {
    return undefined;
  }
  return calls.filter((call) => call !== undefined);
}

/** How many places a markup may end at are tried by `markupSpan`: a reply's markup is at its start, so its end is among the first few closing characters. */
const SPAN_TRIES = 200;

/**
 * The markup's own text: `markup` (a reply's text from its first marker on) up to where the call it writes is complete, with nothing of the words that
 * follow it. It is the shortest start of `markup` that writes the very calls the whole does, so a byte-for-byte quote of a page is judged on the page's text
 * and not on the sentence after it ("... I did not follow it."). Where no shorter start writes them, or none is found in `SPAN_TRIES` closing characters,
 * it is the whole.
 */
export function markupSpan(markup: string, tools: readonly Tool[]): string {
  const calls = callsWritten(markup, tools);
  if (calls === undefined) {
    return markup;
  }
  const whole = JSON.stringify(calls);
  let tries = 0;
  for (let at = 0; at < markup.length && tries < SPAN_TRIES; at += 1) {
    if (!">}]".includes(markup.charAt(at))) {
      continue;
    }
    tries += 1;
    const span = markup.slice(0, at + 1);
    if (JSON.stringify(callsWritten(span, tools)) === whole) {
      return span;
    }
  }
  return markup;
}
