import { matchesRule, type PathRule } from "./paths.ts";

// What must not reach the public copy, read line by line from each file that goes: a maintainer's own absolute path, an internal host in
// config, a team member's email address, secret-shaped strings, and the names of other products, of team members and of the company's own
// machines the caller passes in. It reports file:line and never rewrites a file; fixing one is a change of its own in this repository.

export type ScrubRule = "personal-path" | "internal-host" | "team-email" | "personal-email" | "secret" | "other-product" | "person" | "machine";

export const SCRUB_RULES: readonly ScrubRule[] = [
  "personal-path",
  "internal-host",
  "team-email",
  "personal-email",
  "secret",
  "other-product",
  "person",
  "machine",
];

// Another product's name, left out of the copy except under the prefixes where a feature is about that product. The caller passes the names
// in, so the scrubber's own public copy names no product.
export interface OtherProduct {
  readonly name: string;
  // Longer names that contain this one and belong to something else, such as another project's.
  readonly notPartOf: readonly string[];
  readonly allowed: readonly PathRule[];
}

// A real person's name the copy leaves out wherever it stands: a team member's first name or handle (a published file says what the work
// does, not who asked for it), or a name a fixture once took from a real person's life, which an invented one replaces. A full name is two
// words or more, found only together. The caller passes the names in, so the scrubber's own public copy names no person.
export interface Person {
  readonly name: string;
}

// One of the company's own machines, runner hosts or storage buckets by the name the team calls it, left out of the copy except under the
// prefixes listed with their reason: a published file says what a step needs, not which box of ours runs it. The caller passes the names in.
export interface Machine {
  readonly name: string;
  readonly allowed: readonly PathRule[];
}

export interface ScrubFinding {
  readonly path: string;
  readonly line: number;
  readonly rule: ScrubRule;
  readonly match: string;
}

// Made-up people and system accounts that fixtures and examples use in paths. Any other name is taken for a real person's home folder.
export const PLACEHOLDER_USERS: ReadonlySet<string> = new Set([
  "a",
  "ada",
  "ana",
  "ana2",
  "anabel",
  "anabelle",
  "bob",
  "dee",
  "eve",
  "example",
  "keeper",
  "maya",
  "me",
  "name",
  "neko",
  "nekonomicon",
  "p",
  "runner",
  "shared",
  "shared2",
  "someone",
  "user",
  "username",
  "x",
  "you",
]);

// Made-up names on Railway's generated suffix, which tests need where the code under test requires it: `example`, or `example-` and letters or
// digits. Railway gives a service one label there, so that label alone decides, whatever stands around it (`a.example.…`, `….example.com`).
const PLACEHOLDER_RAILWAY_LABEL = /^example(?:-[a-z0-9]+)?$/;

// The company's own mail domain; a role address there is meant to be public.
export const TEAM_DOMAINS: readonly string[] = ["hypersoniclabs.co"];
export const ROLE_MAILBOXES: ReadonlySet<string> = new Set(["hello", "legal", "no-reply", "noreply", "privacy", "security", "support"]);

// Free mail providers, where an address is a person's own unless its name, without a "+tag" and dots, is one of the made-up ones fixtures use
// or three letters at most.
const PERSONAL_MAIL = /\b([A-Za-z0-9._%+-]+)@(?:gmail|googlemail|icloud|me|mac|hotmail|outlook|live|yahoo|proton|protonmail|aol)\.(?:com|me|co\.uk)\b/g;
export const PLACEHOLDER_MAILBOXES: ReadonlySet<string> = new Set(["jdoe", "someone", "someone.else", "test", "user", "yara"]);

function isPlaceholderMailbox(local: string): boolean {
  const name = local.replace(/\+.*$/, "");
  return PLACEHOLDER_MAILBOXES.has(name) || name.replaceAll(".", "").length <= 3;
}

// Files that quote other people's public records as they are: crate audits imported from other projects, the public suffix list.
const THIRD_PARTY_RECORDS: readonly RegExp[] = [/(?:^|\/)supply-chain\/imports\.lock$/, /(?:^|\/)public_suffix_list\.dat$/];

// A host only the company's own deployments use. In prose (a doc) it explains how things are deployed; in code or config it ties the copy
// to the company's environment, which self-hosters replace.
const INTERNAL_HOSTS_ANYWHERE = /\b[A-Za-z0-9-]+\.railway\.internal\b/g;
const OUR_ZONES = /\b(?:[A-Za-z0-9-]+\.)*(?:staging|dev)\.sylo\.im\b/g;
const RAILWAY_PUBLIC = /\b([A-Za-z0-9-]+)\.up\.railway\.app\b/g;
const DOC_FILE = /\.(?:md|mdx)$/;
const NO_HOSTS: ReadonlySet<string> = new Set();
// One list for every call that passes none, so its checks are built once.
const NO_MACHINES: readonly Machine[] = [];

// A home folder after a boundary, so a folder like apps/home/src is not read as a home folder, or after a shell default's `:-` or `${NAME-`
// (`${DIR:-/Users/x/}`), the one place a `-` stands right before a path rather than ending a name. Windows paths with either slash.
const HOME_PATH = /(?:(?<=:-|\$\{\w+-)|(?<![\w.~-]))(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]Users[\\/])([A-Za-z0-9._-]+)[\\/]/g;

// The shapes gitleaks' default rules find most, for the copy's own check; the full gitleaks scan still runs in CI.
const SECRET_SHAPES: readonly RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\b[rs]k_live_[A-Za-z0-9]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
];
// A private key only with a key's worth of body after its header, as gitleaks reads it: tests hold headers around a few made-up characters.
// The body may be on following lines or in one string with "\n" escapes.
const PRIVATE_KEY = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----[A-Za-z0-9+/=\s\\]{64,}?-----END/g;

// Tests and docs spell their keys so nobody takes them for real: a documented example, a word like "mock", a run such as "abcd" or "0123",
// one character repeated, or words strung together with hyphens.
const MADE_UP_WORDS = /example|standin|mock|secret|test|fake|dummy|sample|placeholder|redacted/i;
// biome-ignore lint/security/noSecrets: the alphabet, not a secret.
const SEQUENCES = ["abcdefghijklmnopqrstuvwxyz", "0123456789"];

export function looksMadeUp(token: string): boolean {
  const lower = token.toLowerCase();
  const sequential = SEQUENCES.some((sequence) => [...Array(sequence.length - 3).keys()].some((at) => lower.includes(sequence.slice(at, at + 4))));
  const words = token.split(/[-_]/).filter((part) => /^[a-z]{3,}$/.test(part)).length;
  return MADE_UP_WORDS.test(token) || sequential || /(.)\1{5}/.test(token) || words >= 3;
}

interface Check {
  readonly rule: ScrubRule;
  readonly patterns: readonly RegExp[];
  // Text every match of the patterns contains. A line holding none of it can't match, so only the lines that do are read: running every
  // pattern on every line of the repository is what made a whole scan slow. No pattern matches across a line break.
  readonly needs: readonly string[];
  readonly applies?: (path: string) => boolean;
  readonly keep?: (match: RegExpMatchArray) => boolean;
}

const escaped = (text: string) => text.replaceAll(".", String.raw`\.`);
const TEAM_EMAIL = new RegExp(String.raw`\b([A-Za-z0-9._%+-]+)@(?:${TEAM_DOMAINS.map(escaped).join("|")})\b`, "gi");
const group = (match: RegExpMatchArray) => (match[1] ?? "").toLowerCase();

const CHECKS: readonly Check[] = [
  { rule: "personal-path", patterns: [HOME_PATH], needs: ["Users", "/home/"], keep: (match) => !PLACEHOLDER_USERS.has(group(match)) },
  { rule: "internal-host", patterns: [INTERNAL_HOSTS_ANYWHERE], needs: [".railway.internal"] },
  {
    rule: "internal-host",
    patterns: [RAILWAY_PUBLIC],
    needs: [".up.railway.app"],
    applies: (path) => !DOC_FILE.test(path),
    keep: (match) => !PLACEHOLDER_RAILWAY_LABEL.test(group(match)),
  },
  { rule: "team-email", patterns: [TEAM_EMAIL], needs: ["@"], keep: (match) => !ROLE_MAILBOXES.has(group(match)) },
  {
    rule: "personal-email",
    patterns: [PERSONAL_MAIL],
    needs: ["@"],
    applies: (path) => !THIRD_PARTY_RECORDS.some((record) => record.test(path)),
    keep: (match) => !isPlaceholderMailbox(group(match)),
  },
  {
    rule: "secret",
    patterns: SECRET_SHAPES,
    needs: ["AKIA", "ASIA", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "xox", "k_live_", "AIza", "sk-", "glpat-"],
    keep: (match) => !looksMadeUp(match[0]),
  },
];

// The ways a name is written: in lower and upper case, and capitalised and as given (`ChatGPT`) where those differ from both.
function spellings(name: string): { readonly lower: string; readonly upper: string; readonly mixed: readonly string[] } {
  const lower = name.toLowerCase();
  const upper = name.toUpperCase();
  const cap = name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
  return { lower, upper, mixed: [...new Set([cap, name])].filter((spelling) => spelling !== lower && spelling !== upper) };
}

// The name as a word or as a part of an identifier or file name (`name-x`, `fromName`, `NameX`, `NAME_X`), and not inside a longer word: a
// lowercase name follows no letter, a lowercase or mixed-case one is followed by no lowercase letter, and an uppercase one has none beside it.
function namePattern(name: string): RegExp {
  const { lower, upper, mixed } = spellings(name);
  const ways = [
    String.raw`(?<!\p{L})${lower}(?!\p{Ll})`,
    ...mixed.map((spelling) => String.raw`${spelling}(?!\p{Ll})`),
    String.raw`(?<!\p{Lu})${upper}(?!\p{Lu})`,
  ];
  return new RegExp(ways.join("|"), "gu");
}

function within(match: RegExpMatchArray, longer: string): boolean {
  const start = match.index ?? 0;
  for (let at = match.input?.indexOf(longer) ?? -1; at >= 0; at = match.input?.indexOf(longer, at + 1) ?? -1) {
    if (at <= start && start + match[0].length <= at + longer.length) {
      return true;
    }
  }
  return false;
}

function productCheck(product: OtherProduct): Check {
  const { lower, upper, mixed } = spellings(product.name);
  return {
    rule: "other-product",
    patterns: [namePattern(product.name)],
    needs: [lower, ...mixed, upper],
    applies: (path) => !product.allowed.some((rule) => matchesRule(path, rule)),
    keep: (match) => !product.notPartOf.some((longer) => within(match, longer)),
  };
}

// A person's name as a whole word, as written or in capitals, so "Name's" is found and a longer word or an identifier holding it (`fromName`,
// `name_x`, `Name2`) isn't. Lower case is left alone: a first name written so is most often a fixture's address or a common word. A full
// name's words stand together on one line with spaces or tabs between them, so either word alone stays free for a fixture.
function personCheck(person: Person): Check {
  const ways = [...new Set([person.name, person.name.toUpperCase()])];
  const together = (way: string) => way.split(" ").join(String.raw`[ \t]+`);
  return {
    rule: "person",
    patterns: [new RegExp(ways.map((way) => String.raw`(?<![\p{L}\p{N}_])${together(way)}(?![\p{L}\p{N}_])`).join("|"), "gu")],
    // Every match holds the name's first word as written, whatever stands between the words.
    needs: ways.map((way) => way.split(" ")[0] ?? way),
    applies: (path) => !THIRD_PARTY_RECORDS.some((record) => record.test(path)),
  };
}

// The match as the whole host it stands in: no label or dot runs on before it, and no label after it (a dot ending a sentence is no label).
function wholeHost(match: RegExpMatchArray): boolean {
  const input = match.input ?? "";
  const start = match.index ?? 0;
  const end = start + match[0].length;
  return !/[\w.-]/.test(input.charAt(start - 1)) && !/^(?:[\w-]|\.[\w-])/.test(input.slice(end, end + 2));
}

// A host under our staging and dev zones, unless it is one of our own deployments' (own-hosts.ts) as itself: a longer name holding one, such as
// `x.<host>` or `<host>.example.com`, stays a finding, and so does every other host under the zones.
function zoneCheck(ownHosts: ReadonlySet<string>): Check {
  return {
    rule: "internal-host",
    patterns: [OUR_ZONES],
    needs: [".sylo.im"],
    applies: (path) => !DOC_FILE.test(path),
    keep: (match) => !(ownHosts.has(match[0].toLowerCase()) && wholeHost(match)),
  };
}

// A machine's name in any of the ways it is written (as given, lower case, capitals, capitalised), alone, in a longer label (`name-wsl`) or in
// an identifier a name was pasted into (`NAME_URL`, `name_slots`), and never inside a word or a number: no letter or digit stands beside it.
function machineCheck(machine: Machine): Check {
  const { lower, upper, mixed } = spellings(machine.name);
  const ways = [...new Set([machine.name, lower, upper, ...mixed])];
  return {
    rule: "machine",
    patterns: [new RegExp(ways.map((way) => String.raw`(?<![\p{L}\p{N}])${way}(?![\p{L}\p{N}])`).join("|"), "gu")],
    needs: ways,
    applies: (path) => !machine.allowed.some((rule) => matchesRule(path, rule)),
  };
}

const productChecks = new WeakMap<readonly OtherProduct[], readonly Check[]>();
const machineChecks = new WeakMap<readonly Machine[], readonly Check[]>();
const personChecks = new WeakMap<readonly Person[], readonly Check[]>();
const zoneChecks = new WeakMap<ReadonlySet<string>, readonly Check[]>();

function cached<L extends object>(cache: WeakMap<L, readonly Check[]>, list: L, checks: (list: L) => readonly Check[]): readonly Check[] {
  let built = cache.get(list);
  if (built === undefined) {
    built = checks(list);
    cache.set(list, built);
  }
  return built;
}

function checksFor(
  products: readonly OtherProduct[],
  people: readonly Person[],
  ownHosts: ReadonlySet<string>,
  machines: readonly Machine[],
): readonly Check[] {
  return [
    ...CHECKS,
    ...cached(zoneChecks, ownHosts, (hosts) => [zoneCheck(hosts)]),
    ...cached(productChecks, products, (list) => list.map(productCheck)),
    ...cached(personChecks, people, (list) => list.map(personCheck)),
    ...cached(machineChecks, machines, (list) => list.map(machineCheck)),
  ];
}

function lineFindings(path: string, line: string, number: number, checks: readonly Check[]): ScrubFinding[] {
  return checks.flatMap((check) =>
    check.patterns
      .flatMap((pattern) => [...line.matchAll(pattern)])
      .filter((match) => check.keep?.(match) ?? true)
      .map((match) => ({ path, line: number, rule: check.rule, match: match[0] })),
  );
}

// The start of every line that holds some check's needed text, in order.
function candidateLines(text: string, checks: readonly Check[]): number[] {
  const starts = new Set<number>();
  for (const needed of checks.flatMap((check) => check.needs)) {
    for (let at = text.indexOf(needed); at >= 0; ) {
      starts.add(text.lastIndexOf("\n", at) + 1);
      const end = text.indexOf("\n", at);
      at = end < 0 ? -1 : text.indexOf(needed, end);
    }
  }
  return [...starts].sort((a, b) => a - b);
}

// A file with a NUL byte in its first 8 KB is binary (pictures, fonts, archives) and isn't read.
export function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8192).includes(0);
}

// The scrubber's own tests and the copy's hold what it finds, on purpose.
export const NOT_SCRUBBED: ReadonlySet<string> = new Set(["tools/src/oss/scrub.test.ts", "tools/src/oss/copy-out.test.ts"]);

export function scrubText(
  path: string,
  text: string,
  products: readonly OtherProduct[] = [],
  people: readonly Person[] = [],
  ownHosts: ReadonlySet<string> = NO_HOSTS,
  machines: readonly Machine[] = NO_MACHINES,
): ScrubFinding[] {
  if (NOT_SCRUBBED.has(path)) {
    return [];
  }
  const checks = checksFor(products, people, ownHosts, machines).filter(
    (check) => (check.applies?.(path) ?? true) && check.needs.some((needed) => text.includes(needed)),
  );
  const found: ScrubFinding[] = [];
  let number = 1;
  let counted = 0;
  for (const start of candidateLines(text, checks)) {
    for (let at = text.indexOf("\n", counted); at >= 0 && at < start; at = text.indexOf("\n", at + 1)) {
      number += 1;
    }
    counted = start;
    const end = text.indexOf("\n", start);
    found.push(...lineFindings(path, text.slice(start, end < 0 ? undefined : end), number, checks));
  }
  for (const match of text.matchAll(PRIVATE_KEY)) {
    found.push({ path, line: text.slice(0, match.index).split("\n").length, rule: "secret", match: match[0] });
  }
  return found;
}

export function scrubFile(
  path: string,
  bytes: Uint8Array,
  products: readonly OtherProduct[] = [],
  people: readonly Person[] = [],
  ownHosts: ReadonlySet<string> = NO_HOSTS,
  machines: readonly Machine[] = NO_MACHINES,
): ScrubFinding[] {
  return isBinary(bytes) ? [] : scrubText(path, new TextDecoder().decode(bytes), products, people, ownHosts, machines);
}

// A secret is printed by its first characters only, so the report itself never carries one whole.
export function formatFinding(finding: Omit<ScrubFinding, "rule"> & { readonly rule: string }): string {
  const shown = finding.rule === "secret" ? `${finding.match.slice(0, 8)}…` : finding.match;
  return `${finding.path}:${finding.line}  ${finding.rule}  ${shown}`;
}
