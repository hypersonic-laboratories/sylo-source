import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Where people read what we write. Repo docs (README.md, AGENTS.md) name the banned words on purpose and aren't scanned.
// A root is a folder, or one file of copy in a folder that is mostly code: the backend's emails and their stop page, the link Worker's page.
export const COPY_ROOTS: readonly string[] = [
  "apps/api/src/mail",
  "apps/app",
  "apps/desktop",
  "apps/link/src/page.ts",
  "apps/site",
  "packages/call/src/lines.ts",
  "packages/loop/src/onboarding.ts",
];
export const ALLOWLIST_PATH = "tools/lint-copy.allowlist.json";

const EXTENSIONS = new Set([".ts", ".tsx", ".html", ".json", ".webmanifest", ".js", ".plist", ".po"]);
const SKIPPED_DIRS = new Set([".expo", ".git", ".wrangler", "android", "build", "dist", "ios", "node_modules", "target"]);
const SKIPPED_FILES = /^(?:package\.json|tsconfig.*\.json|.*\.test\.tsx?)$/;
const BANNED = /\b(?:agents?|assistants?|chatbots?|bots?|machines?)\b/i;
// The same rule in the app's other languages, read from the translation catalogs (apps/app/src/locales/<language>/<area>.po): the being is never an
// agent, assistant, bot or machine there either. Korean has no word boundary, so a term counts unless a syllable precedes it (로봇 is a robot, not a bot).
const BANNED_BY_LANGUAGE: Readonly<Record<string, RegExp>> = {
  ko: /(?<![가-힣])(?:에이전트|어시스턴트|비서|챗봇|봇|머신|기계)/,
  es: /\b(?:agentes?|asistentes?|chatbots?|bots?|máquinas?)\b/i,
};
const EM_DASH = /—/;
// The site never calls the Sylo "it": a sentence naming the Sylo (not the product "Sylo Cloud") may not also say it or its.
const SITE_ROOT = "apps/site/";
const NAMES_SYLO = /\bSylo\b(?!\s+Cloud)/;
const IT_PRONOUN = /\b(?:it|its|itself|it's|it’s)\b/i;
// Double quotes and backticks only: in double-quoted prose a bare ' is an apostrophe, and pairing on it swallows whole lines.
const STRING_LITERAL = /(["`])((?:\\.|(?!\1)[^\\])*)\1/g;
// Bare JSX text that reads as prose: starts with a capital and runs on, so generics, comparisons and arrows don't match.
const JSX_TEXT = />(\s*[A-Z][^<>]{14,})</g;
const HTML_TEXT = />([^<>]+)</g;
const HTML_COPY_ATTRIBUTE = /\b(?:title|content|aria-label|alt|placeholder)\s*=\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/gi;

export interface CopyAllowlist {
  // Lower-case substrings that are fine wherever they appear, such as "user agent" or a product name.
  readonly phrases: readonly string[];
  // Files skipped while their copy is being fixed, each with the reason: a punch list, not a permanent allowance.
  readonly pendingFiles: Readonly<Record<string, string>>;
}

interface Snippet {
  readonly line: number;
  readonly text: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function parseAllowlist(json: string): CopyAllowlist {
  const value: unknown = JSON.parse(json);
  if (!isRecord(value)) {
    throw new Error(`${ALLOWLIST_PATH} must hold an object`);
  }
  const { phrases, pendingFiles = {} } = value;
  if (!isStringArray(phrases)) {
    throw new Error(`${ALLOWLIST_PATH}: "phrases" must be a list of strings`);
  }
  if (!isStringRecord(pendingFiles)) {
    throw new Error(`${ALLOWLIST_PATH}: "pendingFiles" must map paths to reasons`);
  }
  return { phrases: phrases.map((phrase) => phrase.toLowerCase()), pendingFiles };
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

// A string with no spaces that reads as a route, path or identifier once `${...}` is collapsed, rather than prose.
function looksLikeCodeToken(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") {
    return true;
  }
  if (/\s/.test(trimmed)) {
    return false;
  }
  const collapsed = trimmed.replace(/\$\{[^}]*\}/g, "X");
  return /^\.{0,2}\//.test(collapsed) || /^[\w./:-]+$/.test(collapsed);
}

// Checks what a person reads, not the code around it: comment lines and import or export-from lines are blanked.
function stripCommentsAndImports(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      const comment = trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
      const moduleLine = /^(?:import|export)\s.*\bfrom\b/.test(trimmed) || /^import\s+["']/.test(trimmed);
      return comment || moduleLine ? "" : line;
    })
    .join("\n");
}

function* stringLiterals(source: string): Generator<Snippet> {
  for (const match of source.matchAll(STRING_LITERAL)) {
    const [, quote, text = ""] = match;
    // A backtick is also an inline-code mark in JSX prose; a long or many-line capture is a mis-paired one, not a template literal.
    if (quote === "`" && (text.length > 400 || text.split("\n").length > 5)) {
      continue;
    }
    yield { line: lineAt(source, match.index), text };
  }
}

function* matches(source: string, pattern: RegExp, group: number): Generator<Snippet> {
  for (const match of source.matchAll(pattern)) {
    yield { line: lineAt(source, match.index), text: match[group] ?? "" };
  }
}

// A catalog's copy is its translations: each msgstr, its wrapped lines joined, with the line it starts on.
function catalogTranslations(raw: string): Snippet[] {
  const found: Snippet[] = [];
  let current: { line: number; text: string } | null = null;
  const lines = raw.split("\n");
  for (const [index, line] of lines.entries()) {
    if (line.startsWith("msgstr ")) {
      current = { line: index + 1, text: JSON.parse(line.slice(7)) as string };
    } else if (current && line.startsWith('"')) {
      current.text += JSON.parse(line) as string;
    } else if (current) {
      found.push(current);
      current = null;
    }
  }
  if (current) {
    found.push(current);
  }
  return found;
}

function snippets(path: string, raw: string): Snippet[] {
  if (path.endsWith(".po")) {
    return catalogTranslations(raw);
  }
  if (path.endsWith(".html")) {
    const html = raw.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
    return [...matches(html, HTML_TEXT, 1), ...matches(html, HTML_COPY_ATTRIBUTE, 2)];
  }
  // A property list's copy is its strings, such as the reasons macOS gives when it asks for a permission. Its comments, which nobody reads
  // there, are blanked to their line breaks, so line numbers hold.
  if (path.endsWith(".plist")) {
    const plist = raw.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ""));
    return [...matches(plist, HTML_TEXT, 1)];
  }
  const source = stripCommentsAndImports(raw);
  const found = [...stringLiterals(source)];
  if (path.endsWith(".tsx")) {
    found.push(...matches(source, JSX_TEXT, 1));
  }
  return found;
}

function problems(text: string, onSite: boolean, allowlist: CopyAllowlist, banned: RegExp = BANNED): string[] {
  if (looksLikeCodeToken(text)) {
    return [];
  }
  const allowed = (value: string): boolean => allowlist.phrases.some((phrase) => value.toLowerCase().includes(phrase));
  const found: string[] = [];
  if (onSite) {
    for (const sentence of text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/)) {
      if (NAMES_SYLO.test(sentence) && IT_PRONOUN.test(sentence) && !allowed(sentence)) {
        found.push(`${JSON.stringify(sentence.trim())} (your Sylo, never "it")`);
      }
    }
  }
  // The em dash ignores the allowlist, which exists for the banned words: a tagline allowed for its words still can't carry one.
  if (EM_DASH.test(text)) {
    found.push(`${JSON.stringify(text.trim())} (an em dash: use a plain "-")`);
  }
  if (banned.test(text) && !allowed(text)) {
    found.push(JSON.stringify(text.trim()));
  }
  return found;
}

export function checkSource(path: string, raw: string, allowlist: CopyAllowlist): string[] {
  const onSite = path.startsWith(SITE_ROOT);
  const language = path.endsWith(".po") ? Object.keys(BANNED_BY_LANGUAGE).find((code) => path.includes(`/locales/${code}/`)) : undefined;
  const banned = (language ? BANNED_BY_LANGUAGE[language] : undefined) ?? BANNED;
  const findings = new Set<string>();
  for (const { line, text } of snippets(path, raw)) {
    for (const problem of problems(text, onSite, allowlist, banned)) {
      findings.add(`${path}:${line}: ${problem}`);
    }
  }
  return [...findings];
}

export function findCopyFiles(repoRoot: string, roots: readonly string[] = COPY_ROOTS): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory() && !SKIPPED_DIRS.has(entry.name)) {
        walk(path);
      } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name)) && !SKIPPED_FILES.test(entry.name)) {
        files.push(path);
      }
    }
  };
  for (const root of roots) {
    if (!existsSync(join(repoRoot, root))) {
      continue;
    }
    if (statSync(join(repoRoot, root)).isFile()) {
      files.push(root);
    } else {
      walk(root);
    }
  }
  return files.sort();
}

export function lintCopy(repoRoot: string): { readonly checked: number; readonly findings: string[] } {
  const allowlist = parseAllowlist(readFileSync(join(repoRoot, ALLOWLIST_PATH), "utf8"));
  const files = findCopyFiles(repoRoot).filter((file) => !Object.hasOwn(allowlist.pendingFiles, file));
  const findings = files.flatMap((file) => checkSource(file, readFileSync(join(repoRoot, file), "utf8"), allowlist));
  return { checked: files.length, findings };
}

function main(): number {
  const { checked, findings } = lintCopy(fileURLToPath(new URL("../../", import.meta.url)));
  if (findings.length === 0) {
    console.log(`lint:copy: clean (${checked} files checked).`);
    return 0;
  }
  console.error('lint:copy: a banned word, an em dash, or "it" for the Sylo in user-facing copy:');
  for (const finding of findings) {
    console.error(`  ${finding}`);
  }
  console.error(`${findings.length} finding(s). Fix the copy ("your agent" becomes "your Sylo"), or add a real exception to ${ALLOWLIST_PATH}.`);
  return 1;
}

if (import.meta.main) {
  process.exitCode = main();
}
