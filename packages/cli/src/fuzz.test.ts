// Seeded fuzz tests of the command line: the same seed gives the same cases, so a failure reproduces from its seed and case number.
import { describe, expect, test } from "vitest";
import { NAMESPACES, webSearch } from "./catalog.fixture.ts";
import { defineCommand, defineNamespace, type FlagValuesOf } from "./command.ts";
import { CommandLine, type Outcome } from "./command-line.ts";
import { MAX_COMMAND_LENGTH, quote, type SyntaxProblem, tokenize } from "./parse.ts";
import { ManualsRead } from "./run.ts";
import { codePointLength } from "./text.ts";

const SEED = 0x5eed;
const CASES = 2000;

// mulberry32: small, fast and good enough to spread cases; the tests need repeatable variety, not secrecy.
class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  below(count: number): number {
    return Math.floor(this.next() * count);
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) {
      throw new Error("pick from an empty list");
    }
    return item;
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  times<T>(most: number, make: () => T): T[] {
    return Array.from({ length: this.below(most + 1) }, make);
  }
}

const LETTERS = Array.from({ length: 26 }, (_, index) => String.fromCodePoint(0x61 + index));
const WORD_CHARS = [...LETTERS, ..."0123456789", ..."@%+=:,./_-"];
const SPECIALS = [..." \t\n\r'\"\\|&;", ..."<>()$`*?", ..."[]{}~#!^", "--", "\0", "\u0007", "\u0085", "\u00a0", "\u2028", "é", "日", "🦔", "\ud800", "\udc00"];
const TOKENS = [
  "sylo",
  "help",
  "web",
  "search",
  "read",
  "mail",
  "send",
  "note",
  "add",
  "find",
  "time",
  "now",
  "--query",
  "--limit",
  "--freshness",
  "--site",
  "--offset",
  "--help",
  "--to",
  "--subject",
  "--body",
  "--text",
  "--tag",
  "--pinned",
  "--url",
  "day",
  "dentist",
  "crash",
  "3",
  "-1",
];
// Every character a value may hold, the awkward ones weighted up; U+0000 and lone surrogates can't be written, so values never hold them.
const VALUE_CHARS = [...WORD_CHARS, ...SPECIALS.filter((char) => char !== "\0" && char.isWellFormed()), "'", '"', "\\", " ", "\n", "🦔"];

const STARTS = [
  "",
  "sylo",
  "sylo help",
  "sylo web search --query",
  "sylo web read --url",
  "sylo note add --text",
  "sylo mail send",
  "sylo time now",
  "sylo note find",
];

// Mostly catalogue words with the odd stray character, so that cases reach every stage up to the handler, not just the reader's refusals.
function anyCommand(random: Random): string {
  const pieces = random.times(12, () => {
    const kind = random.below(10);
    if (kind < 6) {
      return random.pick(TOKENS);
    }
    return kind < 8 ? random.times(6, () => random.pick(WORD_CHARS)).join("") : random.pick(SPECIALS);
  });
  return [random.pick(STARTS), ...pieces].join(random.chance(0.9) ? " " : "");
}

function anyValue(random: Random): string {
  return random.times(20, () => random.pick(VALUE_CHARS)).join("");
}

function bareWord(random: Random): string {
  return [random.pick(WORD_CHARS.slice(0, 36)), ...random.times(8, () => random.pick(WORD_CHARS))].join("");
}

function context(manuals = new ManualsRead()) {
  return { manuals, ctx: { calls: [] }, signal: new AbortController().signal };
}

const ERROR_LINE = /^error [a-z][a-z0-9]*(?:_[a-z0-9]+)*: [^\n]+(?:\nhint: [^\n]+)?$/;

// An error is one error line and maybe a hint; a refusal adds the manual after a blank line.
function expectWellFormed(outcome: Outcome, where: string): void {
  if (outcome.error !== undefined) {
    const head = outcome.error === "help_required" || outcome.manual === true ? (outcome.text.split("\n\n")[0] ?? "") : outcome.text;
    expect(head, where).toMatch(ERROR_LINE);
    expect(head.startsWith(`error ${outcome.error}: `), where).toBe(true);
  }
}

describe("random command lines", () => {
  const commandLine = CommandLine.build(NAMESPACES);

  test("never crash the reader or the command line, and every error keeps the error format", async () => {
    const random = new Random(SEED);
    let read = 0;
    let ran = 0;
    for (let index = 0; index < CASES; index++) {
      const command = anyCommand(random);
      const tokens = tokenize(command);
      if (tokens.ok) {
        read++;
        expect(tokens.words.every((word) => typeof word === "string")).toBe(true);
      }
      // Twice in one run, so a consequential action's second call gets past the manual rule.
      const manuals = new ManualsRead();
      for (const attempt of [1, 2]) {
        const outcome = await commandLine.execute(command, context(manuals));
        expectWellFormed(outcome, `case ${index}, attempt ${attempt}: ${JSON.stringify(command)}`);
        ran += outcome.error === undefined && outcome.action !== undefined ? 1 : 0;
      }
    }
    expect(read).toBeGreaterThan(CASES / 5);
    expect(ran).toBeGreaterThan(CASES / 50);
  });
});

describe("quoting", () => {
  test("any value round-trips through quote", () => {
    const random = new Random(SEED + 1);
    for (let index = 0; index < CASES; index++) {
      const values = random.times(6, () => anyValue(random));
      const separator = random.pick([" ", "  ", "\t", " \t "]);
      const command = ["sylo", ...values.map(quote)].join(separator);
      expect(tokenize(command), `case ${index}: ${JSON.stringify(values)}`).toEqual({ ok: true, words: ["sylo", ...values] });
    }
  });

  test("a quoted value reaches the handler exactly as written", async () => {
    const random = new Random(SEED + 2);
    const seen: string[] = [];
    const echo = defineCommand(webSearch.definition, async (flags) => {
      seen.push(flags.query);
      return "ok";
    });
    const commandLine = CommandLine.build([defineNamespace({ name: "web", summary: "The web." }, [echo])]);
    for (let index = 0; index < CASES; index++) {
      const value = anyValue(random);
      seen.length = 0;
      const outcome = await commandLine.execute(`sylo web search --query=${quote(value)}`, context());
      if (value === "") {
        expect(outcome.error).toBe("invalid_flag_value");
      } else {
        expect(outcome.error, `case ${index}: ${JSON.stringify(value)}`).toBeUndefined();
        expect(seen).toEqual([value]);
      }
    }
  });
});

describe("shell constructs", () => {
  // Each construct, and what it's refused as when it stands outside quotes.
  const constructs: readonly (readonly [string, SyntaxProblem])[] = [
    ["|", "pipe"],
    ["| head", "pipe"],
    ["||", "and_or"],
    ["&&", "and_or"],
    ["&", "background"],
    [";", "separator"],
    [">", "redirect"],
    [">>", "redirect"],
    ["<", "redirect"],
    ["<<", "redirect"],
    ["&>", "redirect"],
    ["(", "subshell"],
    [")", "subshell"],
    ["$(whoami)", "substitution"],
    ["$((1+1))", "substitution"],
    ["`whoami`", "backtick"],
    ["$HOME", "variable"],
    [`\${HOME}`, "variable"],
    ["$1", "variable"],
    ["$", "variable"],
    ["*", "glob"],
    ["?", "glob"],
    ["[a]", "glob"],
    ["{a,b}", "braces"],
    ["}", "braces"],
    ["~", "tilde"],
    ["~/x", "tilde"],
    ["\nsylo time now", "line_break"],
    ['"$HOME"', "variable"],
    ['"a $(whoami)"', "substitution"],
    ['"`whoami`"', "backtick"],
  ];

  test("are always refused, wherever they stand outside quotes", () => {
    const random = new Random(SEED + 3);
    for (let index = 0; index < CASES; index++) {
      const pieces = ["sylo", ...random.times(8, () => (random.chance(0.5) ? bareWord(random) : quote(anyValue(random))))];
      const [construct, problem] = random.pick(constructs);
      const at = 1 + random.below(pieces.length);
      const glue = random.below(3);
      if (glue === 0 || at === pieces.length) {
        pieces.splice(at, 0, construct);
      } else if (glue === 1) {
        pieces[at] = `${pieces[at]}${construct}`;
      } else {
        pieces[at] = `${construct}${pieces[at]}`;
      }
      const command = pieces.join(" ");
      expect(tokenize(command), `case ${index}: ${JSON.stringify(command)}`).toEqual({ ok: false, problem });
    }
  });

  test("a word starting with # is refused as a comment; inside a word it's text", () => {
    const random = new Random(SEED + 4);
    for (let index = 0; index < CASES / 4; index++) {
      const word = bareWord(random);
      expect(tokenize(`sylo a #${word}`)).toEqual({ ok: false, problem: "comment" });
      expect(tokenize(`sylo a ${word}#${word}`)).toEqual({ ok: true, words: ["sylo", "a", `${word}#${word}`] });
    }
  });

  test("are plain text inside single quotes", () => {
    for (const [construct] of constructs) {
      expect(tokenize(`sylo a ${quote(construct)}`)).toEqual({ ok: true, words: ["sylo", "a", construct] });
    }
  });
});

// A value typed into a command, which no error may repeat back.
const MARKER = "Secret-42";
const FLAG_WORDS = [
  "--query",
  "--query",
  "--limit",
  "--freshness",
  "--site",
  "--offset",
  "--qeury",
  "--Query",
  "-q",
  "--",
  "--limit=",
  "--site=x",
  "--query=a b",
];
// The first eight are valid for some flag; the rest aren't valid anywhere.
const FLAG_VALUES = [
  "dentist",
  "a b",
  "3",
  "day",
  "week",
  "🦔",
  MARKER,
  `${MARKER} two`,
  "",
  "0",
  "11",
  "-5",
  "007",
  "1.5",
  "year",
  "Day",
  "--",
  "x".repeat(401),
];

describe("random flags", () => {
  test("reach the handler only as the definition allows, and errors never repeat a value", async () => {
    const random = new Random(SEED + 5);
    const seen: FlagValuesOf<typeof webSearch.definition>[] = [];
    const checking = defineCommand(webSearch.definition, async (flags) => {
      seen.push(flags);
      return "ok";
    });
    const commandLine = CommandLine.build([defineNamespace({ name: "web", summary: "The web." }, [checking])]);
    let ran = 0;
    for (let index = 0; index < CASES; index++) {
      // Flags mostly followed by a value, mostly a valid one, so a fair share of cases reach the handler.
      const pairs = random.times(4, () => [
        random.pick(FLAG_WORDS),
        ...(random.chance(0.85) ? [random.pick(FLAG_VALUES.slice(0, random.chance(0.8) ? 8 : undefined))] : []),
      ]);
      const words = [...(random.chance(0.7) ? ["--query", random.pick(FLAG_VALUES)] : []), ...pairs.flat()];
      const command = `sylo web search ${words.map(quote).join(" ")}`;
      seen.length = 0;
      const outcome = await commandLine.execute(command, context());
      const where = `case ${index}: ${JSON.stringify(command)}`;
      expect(outcome.text.includes(MARKER), where).toBe(false);
      if (outcome.error !== undefined) {
        expect(seen, where).toEqual([]);
        expect(["unexpected_argument", "unknown_flag", "repeated_flag", "missing_flag", "invalid_flag_value"], where).toContain(outcome.error);
        continue;
      }
      expect(seen, where).toHaveLength(1);
      ran++;
      const [flags] = seen;
      expect(flags && codePointLength(flags.query) >= 1 && codePointLength(flags.query) <= 400, where).toBe(true);
      expect(flags && Number.isSafeInteger(flags.limit) && flags.limit >= 1 && flags.limit <= 10, where).toBe(true);
      expect([undefined, "day", "week", "month"], where).toContain(flags?.freshness);
      expect(flags && flags.site.length <= 3 && flags.site.every((site) => codePointLength(site) >= 1 && codePointLength(site) <= 253), where).toBe(true);
    }
    expect(ran).toBeGreaterThan(CASES / 20);
  });

  test("an overlong command is refused before it's read", () => {
    expect(tokenize(`sylo ${"a ".repeat(MAX_COMMAND_LENGTH)}`)).toEqual({ ok: false, problem: "too_long" });
  });
});
