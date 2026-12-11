// `pnpm phone-lengths:refresh [path to PhoneNumberMetadata.xml]`: rewrites packages/protocol/src/client/phone-lengths.ts from the metadata of Google's libphonenumber (Apache 2.0),
// fetched from its repository when no file is named. The snapshot is plain data, the national-number lengths a number of each country calling code can have, and the trunk prefix
// (`0`, Hungary's `06`, North America's `1`) the numbers of each calling code are written with at home, so the app and the store judge "impossible" without a phone-number library. It is its own data and never the signup mask of `phone-countries.ts`, whose lengths are one mobile mask a country.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE = "https://raw.githubusercontent.com/google/libphonenumber/master/resources/PhoneNumberMetadata.xml";
export const SNAPSHOT = fileURLToPath(new URL("../../packages/protocol/src/client/phone-lengths.ts", import.meta.url));

/**
 * The kinds of number whose lengths count: the numbers a person gives as theirs or as someone's to ring (lines, mobiles, free, shared-cost and premium numbers, personal numbers, voice
 * over IP, and the universal access numbers businesses give, such as South Africa's `0861 ...`). Not the number that cannot be dialled from abroad, and not pagers or voicemail access.
 */
const KINDS = ["fixedLine", "mobile", "fixedLineOrMobile", "tollFree", "premiumRate", "sharedCost", "personalNumber", "voip", "uan"];

/**
 * A kind of number dialled only inside a country, with no area code, whose length would let the code of a closed plan take it: Canada's `310 ####` (a seven-digit universal access number
 * of the North American plan, whose trunk prefix is `1`) must not let `+1` take seven digits. Metadata names no such flag, so the trunk prefix `1` is what marks the plan.
 */
const CLOSED_PLAN_PREFIX = "1";

// A typed null: `exec` finds nothing in a block with no lengths.
const matchOf = (pattern: RegExp, text: string): RegExpExecArray | null => pattern.exec(text);

/** The lengths a `national="6,[8-10]"` list names. Lengths held only for dialling inside the country (`localOnly`) are not read: with a country code they are not numbers. */
function lengthsOf(list: string): number[] {
  return list.split(",").flatMap((part) => {
    const range = matchOf(/^\[(\d+)-(\d+)\]$/u, part.trim());
    if (range !== null) {
      const [from, to] = [Number(range[1]), Number(range[2])];
      return Array.from({ length: to - from + 1 }, (_, step) => from + step);
    }
    return /^\d+$/u.test(part.trim()) ? [Number(part)] : [];
  });
}

/**
 * Whether a start is that of a number beginning with `prefix`, the trunk prefix a country dials at home: a national number begins with it only in a plan that gives numbers the
 * prefix itself (Russia's `8 800`). A trunk `0` is not met by `00`, the prefix of calls abroad (a carrier's `00777`).
 */
const beginsWith = (start: string, prefix: string): boolean => start.startsWith(prefix.slice(0, PREFIX)) && !(prefix === "0" && start.startsWith("00"));

/** How many digits at the start of a number are read: a `0` then the digit after it is all the trunk-zero rule asks. */
const PREFIX = 2;

const DIGITS: readonly string[] = [..."0123456789"];

/** The starts of `heads` followed by those of `tails`, each cut at two digits. */
function follow(heads: ReadonlySet<string>, tails: ReadonlySet<string>): Set<string> {
  return new Set([...heads].flatMap((head) => (head.length >= PREFIX ? [head] : [...tails].map((tail) => `${head}${tail}`.slice(0, PREFIX)))));
}

/** A reader of one pattern, from left to right: what the starts of a number are, as a set of strings of up to two digits. */
class Starts {
  private at = 0;
  private readonly text: string;
  private readonly pattern: string;

  constructor(pattern: string) {
    this.pattern = pattern;
    this.text = pattern.replace(/\s+/gu, "");
  }

  /** The starts of every number the pattern matches. Over-approximated where the pattern is not plainly digits (a lookahead, a backslash class), so a start is only ruled out when it is certain. */
  read(): ReadonlySet<string> {
    return this.alternation();
  }

  private fail(): never {
    throw new Error(`Cannot read ${this.pattern} at ${this.at}`);
  }

  /** The digits a class `[...]` names. */
  private digitClass(): string[] {
    const close = this.text.indexOf("]", this.at + 1);
    if (close < 0) {
      return this.fail();
    }
    const body = this.text.slice(this.at + 1, close);
    this.at = close + 1;
    const negated = body.startsWith("^");
    const inner = negated ? body.slice(1) : body;
    const named = new Set<string>();
    for (let i = 0; i < inner.length; i++) {
      const [from, dash, to] = [inner[i] ?? "", inner[i + 1], inner[i + 2]];
      if (dash === "-" && to !== undefined) {
        for (let digit = Number(from); digit <= Number(to); digit++) {
          named.add(String(digit));
        }
        i += 2;
      } else if (from === "\\") {
        DIGITS.forEach((digit) => void named.add(digit));
        i += 1;
      } else {
        named.add(from);
      }
    }
    return DIGITS.filter((digit) => named.has(digit) !== negated);
  }

  /** The quantifier after an atom, as the least and most times it repeats (read as two at most, which is all a start reaches). */
  private repeats(): readonly [number, number] {
    const next = this.text[this.at];
    const fixed: Readonly<Record<string, readonly [number, number]>> = { "?": [0, 1], "*": [0, PREFIX], "+": [1, PREFIX] };
    const known = fixed[next ?? ""];
    if (known !== undefined) {
      this.at++;
      return known;
    }
    if (next !== "{") {
      return [1, 1];
    }
    const close = this.text.indexOf("}", this.at);
    const [min = "1", max] = this.text.slice(this.at + 1, close).split(",");
    this.at = close + 1;
    const least = Math.min(Number(min), PREFIX);
    return [least, max === undefined ? least : Math.min(max === "" ? PREFIX : Number(max), PREFIX)];
  }

  /** A bracket opened at the cursor: a lookaround, which is no part of a number (its length is read past), or a group, whose starts they are. */
  private group(): ReadonlySet<string> | undefined {
    this.at++;
    const around = matchOf(/^\?(?:=|!|<=|<!)/u, this.text.slice(this.at))?.[0].length ?? 0;
    const capture = this.text.startsWith("?:", this.at) ? 2 : 0;
    this.at += around + capture;
    const inner = this.alternation();
    this.at++;
    return around > 0 ? undefined : inner;
  }

  /** The starts of the atom at the cursor, or `undefined` for one that is no part of a number (a lookaround, a bound). */
  private atom(): ReadonlySet<string> | undefined {
    const char = this.text[this.at] ?? "";
    if (char === "(") {
      return this.group();
    }
    this.at += char === "[" || char === "\\" ? 0 : 1;
    if (char === "[") {
      return new Set(this.digitClass());
    }
    if (char === "\\") {
      this.at += 2;
      return new Set(DIGITS);
    }
    if (char === "." || /^\d$/u.test(char)) {
      return new Set(char === "." ? DIGITS : [char]);
    }
    return char === "^" || char === "$" ? undefined : this.fail();
  }

  /** One alternation up to its closing bracket, or the end of the pattern. */
  private alternation(): Set<string> {
    const starts = new Set<string>();
    let branch = new Set<string>([""]);
    while (this.at < this.text.length && this.text[this.at] !== ")") {
      if (this.text[this.at] === "|") {
        this.at++;
        branch.forEach((start) => void starts.add(start));
        branch = new Set<string>([""]);
        continue;
      }
      const atom = this.atom();
      const [least, most] = this.repeats();
      if (atom !== undefined) {
        branch = this.repeated(branch, atom, least, most);
      }
    }
    branch.forEach((start) => void starts.add(start));
    return starts;
  }

  /** `branch` followed by `atom` as often as its quantifier lets it, from the least to the most: each count is a start the branch may have. */
  private repeated(branch: ReadonlySet<string>, atom: ReadonlySet<string>, least: number, most: number): Set<string> {
    const counted = new Set<string>();
    let power = new Set(branch);
    for (let count = 0; count <= most; count++) {
      if (count >= least) {
        power.forEach((start) => void counted.add(start));
      }
      power = follow(power, atom);
    }
    return counted;
  }
}

/**
 * The first one or two digits a number matching `pattern` (a libphonenumber `nationalNumberPattern`, extended syntax) can begin with, as strings of up to two digits (a number of one
 * digit gives one). Throws on a pattern it cannot read.
 */
export function startsOf(pattern: string): ReadonlySet<string> {
  return new Starts(pattern).read();
}

export interface Compiled {
  /** Calling code to the sorted, distinct national-number lengths of every country that shares it, over the kinds of number above. */
  readonly lengths: ReadonlyMap<string, readonly number[]>;
  /**
   * The calling codes whose trunk prefix after the code is no part of the number: every country that shares the code writes its national numbers with the same trunk prefix (`0`,
   * Hungary's `06`, North America's `1`), and no kind of number in any of them begins with it, so that prefix after the code (`+44 07700 900123`, `+33 06 12 34 56 78`,
   * `+36 06 30 123 4567`) is the one dialled at home and never a digit of the number, mapped to the prefix. Not +39, whose numbers keep their `0` abroad (`+39 06 ...`), nor a code
   * whose numbers begin with 0 (+242, +225), nor one with no trunk prefix at all.
   */
  readonly trunkPrefix: ReadonlyMap<string, string>;
  /**
   * The calling codes where the trunk prefix may be either: every country that shares it has the same trunk prefix, but some number of a dialled kind begins with it (Rwanda's `06...`
   * lines, Russia's `8 800`). It is never dropped for certain, and a length that fits with it or without it is possible.
   */
  readonly trunkPrefixMaybe: ReadonlyMap<string, string>;
}

/** The blocks of each dialled kind of number in a territory's body, with the kind they are of. */
function kindBlocks(body: string): { kind: string; block: string }[] {
  return KINDS.flatMap((kind) => [...body.matchAll(new RegExp(`<${kind}>([\\s\\S]*?)</${kind}>`, "gu"))].map((block) => ({ kind, block: block[1] ?? "" })));
}

/**
 * Whether a number of any dialled kind in `body` can begin with `prefix`. Over the kinds above only: the general description also holds the forms a number is dialled in from
 * inside (`00...` for abroad), which are no number of the country.
 */
function beginsWithPrefix(body: string, prefix: string): boolean {
  return kindBlocks(body).some(({ block }) =>
    [...block.matchAll(/<nationalNumberPattern>([\s\S]*?)<\/nationalNumberPattern>/gu)].some((pattern) =>
      [...startsOf(pattern[1] ?? "")].some((start) => beginsWith(start, prefix)),
    ),
  );
}

/** The lengths a territory's dialled kinds of number have, less the universal access numbers of a closed plan (`CLOSED_PLAN_PREFIX`) when `closed`. */
function lengthsIn(body: string, closed: boolean): number[] {
  return kindBlocks(body).flatMap(({ kind, block }) =>
    kind === "uan" && closed ? [] : lengthsOf(matchOf(/<possibleLengths\b[^>]*\bnational="([^"]*)"/u, block)?.[1] ?? ""),
  );
}

/** Reads the metadata's text: each territory's kinds of number and their lengths, joined over the territories of one calling code. */
export function compile(text: string): Compiled {
  const byCode = new Map<string, Set<number>>();
  // Per calling code: the trunk prefix of every country that shares it (none for a country with no digits as its prefix), and whether any of them has a number beginning with its own.
  const trunk = new Map<string, { prefixes: Set<string | undefined>; begins: boolean }>();
  for (const territory of text.matchAll(/<territory\b([^>]*\bcountryCode="(\d+)"[^>]*)>([\s\S]*?)<\/territory>/gu)) {
    const [, attributes = "", code = "", body = ""] = territory;
    const written = matchOf(/\bnationalPrefix="([^"]*)"/u, attributes)?.[1];
    const prefix = /^\d+$/u.test(written ?? "") ? written : undefined;
    const seen = trunk.get(code) ?? { prefixes: new Set<string | undefined>(), begins: false };
    seen.prefixes.add(prefix);
    trunk.set(code, { prefixes: seen.prefixes, begins: seen.begins || (prefix !== undefined && beginsWithPrefix(body, prefix)) });
    const lengths = byCode.get(code) ?? new Set<number>();
    for (const length of lengthsIn(body, prefix === CLOSED_PLAN_PREFIX)) {
      lengths.add(length);
    }
    byCode.set(code, lengths);
  }
  const sorted = [...byCode].filter(([, lengths]) => lengths.size > 0).map(([code, lengths]) => [code, [...lengths].sort((a, b) => a - b)] as const);
  const ordered = new Map(sorted.sort(([a], [b]) => Number(a) - Number(b)));
  // The codes every country of which has one and the same trunk prefix.
  const shared = [...ordered.keys()].flatMap((code) => {
    const [only, ...more] = [...(trunk.get(code)?.prefixes ?? [])];
    return only === undefined || more.length > 0 ? [] : [[code, only] as const];
  });
  return {
    lengths: ordered,
    trunkPrefix: new Map(shared.filter(([code]) => trunk.get(code)?.begins === false)),
    trunkPrefixMaybe: new Map(shared.filter(([code]) => trunk.get(code)?.begins === true)),
  };
}

/** `export const <name>`: calling codes to their trunk prefix, one a line. */
function prefixTable(name: string, prefixes: ReadonlyMap<string, string>): string {
  return [`export const ${name}: Readonly<Record<string, string>> = {`, ...[...prefixes].map(([code, prefix]) => `  "${code}": "${prefix}",`), "};"].join("\n");
}

export function render(compiled: Compiled, version: string): string {
  const rows = [...compiled.lengths].map(([code, lengths]) => `  "${code}": [${lengths.join(", ")}],`);
  return [
    `// Generated by tools/src/phone-lengths.ts from the metadata of Google's libphonenumber (https://github.com/google/libphonenumber, Apache 2.0), ${version}.`,
    "// Do not edit: `pnpm phone-lengths:refresh` rewrites it. For each country calling code, the national-number lengths (the digits after the code, no trunk zero) that a number of",
    "// a kind a person gives can have in any country with that code, the union over every country that shares it. It says what a number can be in length, never whether one is assigned.",
    "",
    "export const PHONE_LENGTHS: Readonly<Record<string, readonly number[]>> = {",
    ...rows,
    "};",
    "",
    "/** The calling codes whose trunk prefix after the code is dialled at home and no part of the number (+44 07700 900123 is +44 7700 900123), to that prefix: see `compile` in the generator. */",
    prefixTable("TRUNK_PREFIXES", compiled.trunkPrefix),
    "",
    "/** The calling codes where the trunk prefix after the code may be a trunk prefix or the first digits of a number (some number begins with it: Rwanda's `06...`, Russia's `8 800`). */",
    prefixTable("TRUNK_PREFIXES_MAYBE", compiled.trunkPrefixMaybe),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const file = process.argv[2];
  const text = file === undefined ? await (await fetch(SOURCE)).text() : readFileSync(file, "utf8");
  const compiled = compile(text);
  const [gb, us] = [compiled.lengths.get("44"), compiled.lengths.get("1")];
  if (compiled.lengths.size < 200 || gb?.includes(10) !== true || us?.join() !== "10") {
    throw new Error("The metadata looks wrong: too few calling codes, or +44 or +1 does not hold its known lengths.");
  }
  writeFileSync(SNAPSHOT, render(compiled, `fetched ${new Date().toISOString().slice(0, 10)} from the master branch`));
  process.stdout.write(`${compiled.lengths.size} calling codes\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
