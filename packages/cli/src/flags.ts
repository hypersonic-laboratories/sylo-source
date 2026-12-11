// Reads the words after `sylo <namespace> <action>` against the action's flags: `--name value` or `--name=value`, a switch alone. A value
// can't start with `--` as a word of its own, so a missing value is caught rather than taking the next flag; `--name=--value` writes one.
import type { FlagValue, FlagValues } from "./command.ts";
import { type ActionDefinition, effectiveFlags, type FlagDefinition, isHidden } from "./definition.ts";
import { usageLine } from "./help.ts";
import { COMMAND_ERROR_CODES, type CommandErrorCode, type ModelError } from "./output.ts";
import { listWords, MAX_SUGGESTIONS, suggest } from "./suggest.ts";
import { codePointLength, isText, NAME } from "./text.ts";

export interface CommandFailure extends ModelError {
  readonly code: CommandErrorCode;
}

export type FlagsRead = { readonly ok: true; readonly values: FlagValues; readonly offset: number } | { readonly ok: false; readonly error: CommandFailure };

const MAX_MESSAGE = 200;
/** The hint of a one-value flag given more than once. */
const ONE_VALUE = "One value per call: run it once for each, in one reply.";

/**
 * Checks `words` against the action's flags, `offset` included when it's paged, and gives the handler's values with defaults filled in. With
 * `strict`, a bare word is refused rather than read as a value: how an example is checked, since it must be written as it should be.
 */
export function readFlags(definition: ActionDefinition, words: readonly string[], options: { readonly strict?: boolean } = {}): FlagsRead {
  const reader = new FlagReader(definition, options.strict === true);
  reader.read(words);
  const failure = earliest(reader.problems());
  return failure === undefined ? { ok: true, ...reader.values() } : { ok: false, error: failure };
}

/**
 * Whether `words`, read as the action's flags, give the flag a bare word before them would be the value of (`primaryFlag`): then a bare word there
 * was no value but an action guessed (`sylo weather now --place Lisbon`). False for a consequential action, which takes no bare word.
 */
export function givesPrimary(definition: ActionDefinition, words: readonly string[]): boolean {
  const primary = primaryFlag(definition);
  if (primary === undefined || definition.gate === "consequential") {
    return false;
  }
  const reader = new FlagReader(definition, false);
  reader.read(words);
  return reader.gives(primary.name);
}

/** The first failure by the spec's reporting order, and among those with that code the first found. */
export function earliest(failures: readonly CommandFailure[]): CommandFailure | undefined {
  let first: CommandFailure | undefined;
  for (const failure of failures) {
    if (first === undefined || COMMAND_ERROR_CODES.indexOf(failure.code) < COMMAND_ERROR_CODES.indexOf(first.code)) {
      first = failure;
    }
  }
  return first;
}

/** The action's usage line when it fits in a hint, or else where to find its manual. */
export function manualHint(definition: ActionDefinition): string {
  const usage = `Usage: ${usageLine(definition)}`;
  return codePointLength(usage) <= MAX_MESSAGE ? usage : `sylo help ${definition.namespace} ${definition.action} prints its manual.`;
}

/** A name the model typed, when the error rules allow echoing it: a valid name no longer than any catalogue name. */
export function typedName(word: string, max: number): string | undefined {
  return NAME.test(word) && word.length <= max ? word : undefined;
}

/**
 * The end of a range, for a listing with `--from` and `--days`: a model that thinks in start and end gives `--to`, which is read as the days
 * between the two dates, the end day included, unless `--days` is given.
 */
const RANGE_ENDS: Spellings = { names: ["to", "end", "until", "through", "before", "end-date", "to-date", "finish"] };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Spellings {
  readonly names: readonly string[];
  readonly only?: "string" | "integer";
  /** Read on these actions only (`<namespace> <action>`); on every action when absent. */
  readonly where?: readonly string[];
  /** Also read on a consequential action: the names mean the same thing wherever they are, so no approval can name another value. */
  readonly safe?: true;
  /** Flags the group's names never land on: a start of a range is not the one day `sylo mail count --day` means. */
  readonly never?: readonly string[];
  /** Names of the group that mean the words themselves on an action with a `--text` flag, so are not read as its flag there: `sylo task steer --message`. */
  readonly textual?: readonly string[];
}

/**
 * Names a model uses for one thing, so an action that has one of them also takes the rest: `sylo time now` takes `--zone` and `sylo schedule
 * create` takes `--tz`, and each takes the other's; `sylo calendar list` takes `--from` and so `--date`, `sylo mail search --limit` takes
 * `--max`, `sylo chat read --last` takes `--limit`, and `sylo calc eval --expr` takes `--expression`. A group with `where` is for the named actions alone: `sylo browser press` takes `--key` for `--keys`, and `sylo browser select` takes
 * `--value`, `--text` and `--label` for `--option`, which a model reaches for from how a page shows a field. An action with two names of a group, or a flag already named so, is not touched. A group with `only` reaches a flag of that type
 * alone, so a name for a day never lands on a flag that counts characters. A `consequential` action takes only the groups marked `safe`: what
 * `--email` or `--after` means there (a recipient, a start) is not for the command line to guess. The typed name is read in lower case with `_` as `-`.
 */
const FLAG_SYNONYMS: readonly Spellings[] = [
  { names: ["tz", "zone", "timezone", "time-zone"], safe: true },
  { names: ["type", "kind"], safe: true },
  { names: ["limit", "max", "max-results", "maxresults", "count", "top", "num", "results", "last"], only: "integer" },
  { names: ["expr", "expression", "formula", "equation"], only: "string" },
  { names: ["query", "q", "search", "term", "keyword", "keywords", "search-query"], only: "string" },
  { names: ["account", "email", "mailbox", "user", "acct"], only: "string" },
  { names: ["from", "start", "since", "date", "day", "on", "after", "begin", "start-date", "from-date"], only: "string", never: ["day"] },
  { names: ["day", "date", "on"], only: "string" },
  { names: ["id", "message", "message-id", "event", "event-id", "thread", "thread-id"], only: "string", textual: ["message", "thread"] },
  { names: ["text", "message"], only: "string", where: ["task steer"] },
  { names: ["place", "city", "location", "town"], only: "string" },
  { names: ["tool", "tool-name", "slug"], only: "string" },
  { names: ["keys", "key", "keystroke", "keystrokes", "hotkey", "shortcut"], only: "string", where: ["browser press"] },
  { names: ["option", "value", "label", "text", "choice", "item", "selection"], only: "string", where: ["browser select"] },
  { names: ["arg", "args", "argument", "arguments", "param", "params", "parameter", "parameters", "input"], only: "string" },
  // Names a model carries over from a neighbouring action (`sylo ledger ask --say`) or from how it thinks of the value, each with one meaning on its action.
  { names: ["outcome", "say", "note", "answer", "result"], only: "string", where: ["ledger close"] },
  { names: ["day", "when"], only: "string", where: ["weather forecast"] },
  { names: ["expr", "expression", "formula"], only: "string", where: ["calc eval"] },
  { names: ["language", "lang"], only: "string", where: ["calc run"] },
  { names: ["text", "content", "body"], only: "string", where: ["doc write"] },
];

type Parsed = { readonly ok: true; readonly value: string | number } | { readonly ok: false; readonly message: string };

class FlagReader {
  readonly #definition: ActionDefinition;
  readonly #command: string;
  readonly #flags: ReadonlyMap<string, FlagDefinition>;
  // Another spelling of a flag this action has, by the name typed.
  readonly #spellings: ReadonlyMap<string, FlagDefinition>;
  // The flag a bare word is the value of, when the action has one such flag and no approval names its value (see `primaryFlag`).
  readonly #primary: FlagDefinition | undefined;
  readonly #strict: boolean;
  readonly #lenient: boolean;
  // Raw values by flag, in the order given; a switch or a flag missing its value records `undefined`.
  readonly #given = new Map<string, (string | undefined)[]>();
  readonly #found: CommandFailure[] = [];
  // The last day a model gave for a listing that takes `--from` and `--days`, as it typed it: read as the days between (see `RANGE_ENDS`).
  #end: string | undefined;

  constructor(definition: ActionDefinition, strict: boolean) {
    this.#definition = definition;
    this.#strict = strict;
    this.#lenient = definition.lenient === true && !strict;
    this.#command = `sylo ${definition.namespace} ${definition.action}`;
    this.#flags = new Map(effectiveFlags(definition).map((flag) => [flag.name, flag]));
    this.#spellings = spellingsOf(this.#flags, definition.gate === "consequential", `${definition.namespace} ${definition.action}`);
    this.#primary = primaryFlag(definition);
  }

  read(words: readonly string[]): void {
    let previous: FlagDefinition | undefined;
    for (let at = 0; at < words.length; at++) {
      const word = words[at] ?? "";
      const next = words[at + 1];
      if (!word.startsWith("-") || word === "-") {
        const taken = this.#bare(previous, word);
        if (taken === undefined) {
          this.#fail(this.#unexpected(previous));
        } else {
          previous = taken;
        }
        continue;
      }
      const flag = this.#flagOf(word);
      if (flag === undefined && this.#isEnd(word)) {
        previous = undefined;
        at += this.#readEnd(word, next);
        continue;
      }
      if (flag === undefined) {
        this.#fail(this.#unknown(word));
        // An unknown flag's value goes with it, so the report is the unknown flag rather than a stray word.
        at += !word.includes("=") && next !== undefined && !next.startsWith("--") ? 1 : 0;
        previous = undefined;
        continue;
      }
      previous = flag;
      at += this.#readValue(flag, word, next);
    }
  }

  /** Whether the words read gave the flag `name`, by its own name or another spelling. */
  gives(name: string): boolean {
    return this.#given.has(name);
  }

  /** A problem with the line; a lenient read has none, it corrects instead. */
  #fail(failure: CommandFailure): void {
    if (!this.#lenient) {
      this.#found.push(failure);
    }
  }

  /**
   * A word that is no flag and no flag's value, read as one the model left unquoted or left its flag off: the value of the action's one
   * flag when it comes first (`sylo web search train strike`), or more of a text flag's value when it follows it (`--title Morning brief`).
   * Only where the action is not consequential, so no approval names a value the model didn't write as a flag; otherwise undefined and the
   * word is refused. Returns the flag the word went to.
   */
  #bare(previous: FlagDefinition | undefined, word: string): FlagDefinition | undefined {
    if (this.#strict || this.#definition.gate === "consequential") {
      return undefined;
    }
    if (
      previous !== undefined &&
      previous.type === "string" &&
      previous.values === undefined &&
      (previous.maxItems === undefined || previous.bareWords === true) &&
      this.#given.has(previous.name)
    ) {
      const raws = this.#given.get(previous.name) ?? [];
      const last = raws.at(-1);
      if (last === undefined) {
        return undefined;
      }
      raws[raws.length - 1] = `${last} ${word}`;
      return previous;
    }
    const primary = this.#primary;
    if (primary !== undefined && (previous === undefined || previous.type === "boolean") && !this.#given.has(primary.name)) {
      this.#record(primary.name, word);
      return primary;
    }
    return undefined;
  }

  /** Whether `word` is another name for the end of the range an action lists, `--to 2026-10-30` for `--from 2026-10-23 --days 7`. */
  #isEnd(word: string): boolean {
    return (
      word.startsWith("--") &&
      RANGE_ENDS.names.includes(flagName(word)) &&
      this.#flags.get("from")?.type === "string" &&
      this.#flags.get("days")?.type === "integer"
    );
  }

  // Returns how many extra words the end took, as `#readValue` does.
  #readEnd(word: string, next: string | undefined): number {
    const inline = word.includes("=") ? word.slice(word.indexOf("=") + 1) : undefined;
    const value = inline ?? (next !== undefined && !next.startsWith("--") ? next : undefined);
    if (value === undefined) {
      this.#found.push({ code: "invalid_flag_value", message: "The last day needs a value.", hint: manualHint(this.#definition) });
      return 0;
    }
    if (this.#end !== undefined) {
      this.#found.push({ code: "repeated_flag", message: "The last day is given twice; give it once." });
    }
    this.#end = value;
    return inline === undefined ? 1 : 0;
  }

  /**
   * The `days` an end the model gave means, counting the end day itself (listing a day too many is harmless, one too few hides an event):
   * a problem when either end isn't a date, `--from` is missing, the end comes first or the range is longer than the flag allows. Nothing
   * when `--days` was given.
   */
  #endDays(): { readonly days?: number; readonly problem?: CommandFailure } {
    if (this.#end === undefined || this.#given.has("days")) {
      return {};
    }
    const refuse = (message: string, hint: string) => ({ problem: { code: "invalid_flag_value" as const, message, hint } });
    const from = this.#given.get("from")?.[0];
    if (from === undefined) {
      return refuse("A last day needs --from, the first day.", "Give --from with it, or --days.");
    }
    const day = (text: string): number => (DATE.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN);
    if (Number.isNaN(day(this.#end))) {
      return refuse("The end of the range takes a date, such as 2026-10-30.", "Give --from and --days instead.");
    }
    if (Number.isNaN(day(from))) {
      return refuse("With a last day, --from takes a date, such as 2026-10-23.", "Give --from and --days instead.");
    }
    const days = Math.round((day(this.#end) - day(from)) / 86_400_000) + 1;
    const bounds = this.#flags.get("days");
    const { min = 1, max = 31 } = bounds?.type === "integer" ? bounds : {};
    if (days < min) {
      return refuse("The last day is before the first.", "Give --from and --days instead.");
    }
    if (days > max) {
      return refuse(`A range is at most ${max} days.`, "Ask for a shorter range, then the next one.");
    }
    return { days };
  }

  /** The flag a `--name` word names, by its own name or another spelling of it. */
  #flagOf(word: string): FlagDefinition | undefined {
    if (!word.startsWith("--")) {
      return undefined;
    }
    const typed = flagName(word);
    return this.#flags.get(typed) ?? this.#spellings.get(typed);
  }

  problems(): CommandFailure[] {
    if (this.#lenient) {
      return [];
    }
    const problems = [...this.#found];
    for (const [name, raws] of this.#given) {
      const flag = this.#flags.get(name);
      if (flag !== undefined) {
        problems.push(...this.#repeated(flag, raws.length), ...this.#invalid(flag, raws));
      }
    }
    const { problem } = this.#endDays();
    if (problem !== undefined) {
      problems.push(problem);
    }
    const missing = effectiveFlags(this.#definition).filter((flag) => flag.type !== "boolean" && flag.required === true && !this.#given.has(flag.name));
    if (missing.length > 0) {
      problems.push({ code: "missing_flag", message: this.#missingMessage(missing), hint: manualHint(this.#definition) });
    }
    return problems;
  }

  values(): { readonly values: FlagValues; readonly offset: number } {
    const { days } = this.#endDays();
    const entries = (this.#definition.flags ?? []).map((flag): [string, FlagValue | undefined] => [
      flag.name,
      flag.name === "days" && days !== undefined ? days : this.#value(flag),
    ]);
    const offset = this.#definition.output.paged === true ? this.#parsedOf("offset")[0] : undefined;
    return { values: Object.fromEntries(entries), offset: typeof offset === "number" ? offset : 0 };
  }

  // Returns how many extra words the flag took: 1 when its value was the next word.
  #readValue(flag: FlagDefinition, word: string, next: string | undefined): number {
    const inline = word.includes("=") ? word.slice(word.indexOf("=") + 1) : undefined;
    if (flag.type === "boolean") {
      this.#record(flag.name, undefined);
      if (inline !== undefined) {
        this.#found.push({ code: "invalid_flag_value", message: `--${flag.name} is a switch and takes no value.` });
      }
      return 0;
    }
    if (inline !== undefined) {
      this.#record(flag.name, inline);
      return 0;
    }
    if (next !== undefined && !next.startsWith("--")) {
      this.#record(flag.name, next);
      return 1;
    }
    this.#record(flag.name, undefined);
    const hint = next === undefined ? manualHint(this.#definition) : `Write --${flag.name}=<value> for a value that starts with --.`;
    this.#found.push({ code: "invalid_flag_value", message: `--${flag.name} needs a value.`, hint });
    return 0;
  }

  #record(name: string, raw: string | undefined): void {
    const raws = this.#given.get(name);
    if (raws === undefined) {
      this.#given.set(name, [raw]);
    } else {
      raws.push(raw);
    }
  }

  #unexpected(previous: FlagDefinition | undefined): CommandFailure {
    if (previous === undefined) {
      return { code: "unexpected_argument", message: `${this.#command} takes flags, not bare words.`, hint: manualHint(this.#definition) };
    }
    if (previous.type === "boolean") {
      return {
        code: "unexpected_argument",
        message: `A word after --${previous.name} is neither a flag nor a flag's value.`,
        hint: `--${previous.name} is a switch: give it alone, without a value.`,
      };
    }
    return {
      code: "unexpected_argument",
      message: `A word after the value of --${previous.name} is neither a flag nor a flag's value.`,
      hint: `Put a value with spaces in quotes, such as --${previous.name} "two words".`,
    };
  }

  #unknown(word: string): CommandFailure {
    if (!word.startsWith("--")) {
      return { code: "unknown_flag", message: "Flags start with two dashes.", hint: manualHint(this.#definition) };
    }
    const typed = flagName(word);
    if (typed === "") {
      return { code: "unexpected_argument", message: "A flag needs a name after its two dashes.", hint: manualHint(this.#definition) };
    }
    const name = typedName(typed, 32);
    const message = name === undefined ? `${this.#command} has no such flag.` : `${this.#command} has no flag --${name}.`;
    return { code: "unknown_flag", message, hint: this.#flagsHint(typed) };
  }

  /**
   * The answer to a flag the action doesn't have, in one line that is enough to retry right without `sylo help`: what the typed word was probably
   * after first (a flag close in spelling, then a flag one of whose values it is: `--down` is `--direction down`), then the action's own usage
   * line, or when that is too long for a hint its flags by name, required ones marked, cut to fit. Only catalogue names are written, never the typed word.
   */
  #flagsHint(typed: string): string {
    // A hidden flag is no one's to be guessed at: it is in no hint, as it is in no manual.
    const flags = [...this.#flags.values()].filter((flag) => !isHidden(flag));
    const close = suggest(
      typed,
      flags.map((flag) => flag.name),
    ).map((candidate) => `--${candidate}`);
    const valued = flags.filter((flag) => flag.type === "string" && flag.values?.includes(typed) === true).map((flag) => `--${flag.name} ${typed}`);
    const guess = [...close, ...valued].slice(0, MAX_SUGGESTIONS);
    const lead = guess.length > 0 ? `Did you mean ${listWords(guess, "or")}? ` : "";
    const usage = `Usage: ${usageLine(this.#definition)}`;
    if (codePointLength(lead + usage) <= MAX_MESSAGE) {
      return lead + usage;
    }
    const terms = [...flags.filter(isNeeded), ...flags.filter((flag) => !isNeeded(flag))].map((flag) =>
      isNeeded(flag) ? `--${flag.name} (needed)` : `--${flag.name}`,
    );
    const render = (shown: number) => `${lead}Flags: ${terms.slice(0, shown).join(", ")}${shown < terms.length ? `, and ${terms.length - shown} more` : ""}.`;
    let fit = terms.length;
    while (fit > 1 && codePointLength(render(fit)) > MAX_MESSAGE) {
      fit--;
    }
    return codePointLength(render(fit)) <= MAX_MESSAGE ? render(fit) : render(fit).slice(lead.length);
  }

  #repeated(flag: FlagDefinition, count: number): CommandFailure[] {
    const most = flag.type === "boolean" ? 1 : (flag.maxItems ?? 1);
    if (count <= most) {
      return [];
    }
    if (most > 1) {
      return [{ code: "repeated_flag", message: `--${flag.name} is given ${count} times; it takes at most ${most}.` }];
    }
    // A value given twice is most often two asks in one call (two days, two pages): each is a call of its own, all in one reply. Never on a consequential
    // action, where a call for each value would be an act for each (two calls, two events): that one keeps the plain refusal.
    const hint = flag.type === "boolean" || this.#definition.gate === "consequential" ? {} : { hint: ONE_VALUE };
    return [{ code: "repeated_flag", message: `--${flag.name} is given ${count} times; give it once.`, ...hint }];
  }

  #invalid(flag: FlagDefinition, raws: readonly (string | undefined)[]): CommandFailure[] {
    return raws.flatMap((raw) => {
      const parsed = raw === undefined ? undefined : parseValue(flag, raw);
      return parsed === undefined || parsed.ok ? [] : [{ code: "invalid_flag_value" as const, message: parsed.message }];
    });
  }

  #missingMessage(missing: readonly FlagDefinition[]): string {
    const all = `${this.#command} needs ${listWords(
      missing.map((flag) => `--${flag.name}`),
      "and",
    )}.`;
    return codePointLength(all) <= MAX_MESSAGE ? all : `${this.#command} needs --${missing[0]?.name} and ${missing.length - 1} more flags.`;
  }

  #value(flag: FlagDefinition): FlagValue | undefined {
    if (flag.type === "boolean") {
      return this.#given.has(flag.name);
    }
    const parsed = this.#parsedOf(flag.name);
    if (flag.maxItems !== undefined) {
      const kept = flag.type === "integer" ? parsed.filter((value) => typeof value === "number") : parsed.filter((value) => typeof value === "string");
      return this.#lenient ? kept.slice(0, flag.maxItems) : kept;
    }
    return (this.#lenient ? parsed.at(-1) : parsed[0]) ?? flag.default;
  }

  #parsedOf(name: string): (string | number)[] {
    const flag = this.#flags.get(name);
    const raws = this.#given.get(name) ?? [];
    const read = this.#lenient && flag?.type === "integer" ? { ...flag, clamp: true as const } : flag;
    return read === undefined ? [] : raws.flatMap((raw) => (raw === undefined ? [] : parsedValue(read, raw)));
  }
}

/**
 * The one flag a bare word can be the value of: the action's only required flag, or with none required its only flag that takes a value, when
 * that is a text flag taken once. An action with two ways to read a bare word has none.
 */
function primaryFlag(definition: ActionDefinition): FlagDefinition | undefined {
  const valued = (definition.flags ?? []).filter((each) => each.type !== "boolean");
  const required = valued.filter((each) => each.required === true);
  const only = required.length > 0 ? required : valued;
  const flag = only.length === 1 ? only[0] : undefined;
  return flag !== undefined && flag.type === "string" && (flag.maxItems === undefined || flag.bareWords === true) ? flag : undefined;
}

function isNeeded(flag: FlagDefinition): boolean {
  return flag.type !== "boolean" && flag.required === true;
}

function spellingsOf(flags: ReadonlyMap<string, FlagDefinition>, consequential: boolean, action: string): ReadonlyMap<string, FlagDefinition> {
  const spellings = new Map<string, FlagDefinition>();
  for (const group of FLAG_SYNONYMS.filter((each) => (!consequential || each.safe === true) && (each.where === undefined || each.where.includes(action)))) {
    const held = group.names.filter((name) => flags.has(name));
    const flag = held.length === 1 ? flags.get(held[0] ?? "") : undefined;
    if (flag !== undefined && (group.only === undefined || flag.type === group.only) && group.never?.includes(flag.name) !== true) {
      const textual = flags.get("text")?.type === "string" ? (group.textual ?? []) : [];
      for (const name of group.names.filter((other) => !flags.has(other) && !textual.includes(other))) {
        spellings.set(name, flag);
      }
    }
  }
  return spellings;
}

function flagName(word: string): string {
  const end = word.indexOf("=");
  return (end < 0 ? word.slice(2) : word.slice(2, end)).toLowerCase().replaceAll("_", "-");
}

function parsedValue(flag: FlagDefinition, raw: string): (string | number)[] {
  const parsed = parseValue(flag, raw);
  return parsed.ok ? [parsed.value] : [];
}

// One # before the digits is the id as lists show it (`#12`), so a copied id reads as the number.
const INTEGER = /^#?-?[0-9]{1,16}$/;

function parseValue(flag: FlagDefinition, raw: string): Parsed {
  switch (flag.type) {
    case "integer":
      return parseInteger(flag, raw);
    case "boolean":
      return { ok: false, message: `--${flag.name} is a switch and takes no value.` };
    default:
      return parseString(flag, raw);
  }
}

function parseInteger(flag: FlagDefinition & { readonly type: "integer" }, raw: string): Parsed {
  const value = INTEGER.test(raw) ? Number(raw.startsWith("#") ? raw.slice(1) : raw) : Number.NaN;
  const { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = flag;
  if (flag.clamp === true && Number.isSafeInteger(value)) {
    return { ok: true, value: Math.min(max, Math.max(min, value)) };
  }
  if (Number.isSafeInteger(value) && value >= min && value <= max) {
    // "-0" reads as -0, which isn't the integer a handler expects.
    return { ok: true, value: value === 0 ? 0 : value };
  }
  return { ok: false, message: `--${flag.name} takes a whole number${integerRange(flag.min, flag.max)}.` };
}

function parseString(flag: FlagDefinition & { readonly type: "string" }, raw: string): Parsed {
  if (flag.values !== undefined) {
    if (flag.values.includes(raw)) {
      return { ok: true, value: raw };
    }
    const choices = `--${flag.name} takes ${listWords(flag.values, "or")}.`;
    return { ok: false, message: isText(choices, MAX_MESSAGE) ? choices : `--${flag.name} takes one of the values its manual lists.` };
  }
  const length = codePointLength(raw);
  if (length === 0) {
    return { ok: false, message: `--${flag.name} can't be empty.` };
  }
  const most = flag.maxLength ?? Number.MAX_SAFE_INTEGER;
  return length <= most ? { ok: true, value: raw } : { ok: false, message: `--${flag.name} takes at most ${most} characters; this value has ${length}.` };
}

function integerRange(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) {
    return ` from ${min} to ${max}`;
  }
  if (min !== undefined) {
    return ` of at least ${min}`;
  }
  return max === undefined ? "" : ` of at most ${max}`;
}
