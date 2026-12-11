/**
 * Bundles: an export that is a folder of the person's own files rather than a list of conversations (Muse's pack, and the same for any app that
 * hands back its notes as files). One reader for all of them: an adapter turns the archive into typed parts, and what is sent is made from the
 * parts. Nothing here knows an app; an app's layout lives in its adapter (./muse).
 *
 *   const listing = listZip(zip.entries);            // what may be opened at all: names vetted, the unsafe counted and left
 *   const bundle  = await adapter.read(zip, listing, { today });
 *   const taken   = bundleToTaken(bundle);           // the memory and dated notes, in the shape ./history takes
 *
 * - The archive is untrusted data. A name is a label, never a path written anywhere, so `../x`, an absolute name and a symbolic link are inert:
 *   they are skipped and counted. Files that look like secrets (by name, and by line in the text) are left out and counted. An entry that would
 *   inflate far past what it packs to is never opened. Nothing is logged: not a name, not a word.
 * - A part carries the text of one file (or one record) as it came. Which parts go to your Sylo now, and which are only counted, is decided in
 *   one place (./dry-run): the parts hold everything the adapter found, so each later step reads the same parts.
 */
import type { Said, Service, Taken, Talk } from "./formats";
import { type Zip, type ZipEntry, ZipProblem } from "./zip";

export const LIMITS = {
  /** Entries in one archive: a directory with more is not a person's pack. */
  entries: 5_000,
  /** The most of the archive's text opened, once inflated, summed. */
  inflated: 300 * 1024 * 1024,
  /** A packed size to inflated size ratio no real text comes near; an entry over it (and over `floor`) is never opened. */
  ratio: 100,
  floor: 1024 * 1024,
  /** One text file opened whole. */
  text: 2 * 1024 * 1024,
  /** One file of conversations or records, parsed whole: far more than a person's pages, and what a phone can hold once decoded and parsed. */
  chats: 64 * 1024 * 1024,
  /** One file kept as a file: beyond it, it is left. */
  file: 50 * 1024 * 1024,
} as const;

/** What a text file is about, which decides where its words are placed in what is sent (the person's own pages first, notes last). */
export type Topic = "memory" | "about_you" | "goal" | "person" | "group" | "shopping" | "notes";

/** The settings and wishes an app keeps in text: carried as proposals the person reads, not as facts. */
export type Slot = "persona" | "name" | "wishes" | "lessons" | "checks";

export type Cadence = "runonce" | "interval" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "unknown";

export type Part =
  /** A file of what the app knows of the person, as it came (headings kept, lines that look like secrets removed). */
  | { readonly kind: "memory_text"; readonly topic: Topic; readonly label: string; readonly text: string }
  /** A note of one day: its lines, each to be dated by the day. */
  | { readonly kind: "dated_text"; readonly day: string; readonly label: string; readonly lines: readonly string[] }
  | { readonly kind: "instructions"; readonly slot: Slot; readonly label: string; readonly text: string }
  | { readonly kind: "schedule"; readonly id: string; readonly cadence: Cadence; readonly key: string; readonly title: string; readonly body: string }
  | { readonly kind: "hook"; readonly name: string }
  | { readonly kind: "skill"; readonly name: string; readonly files: number }
  | { readonly kind: "file"; readonly label: string; readonly bytes: number }
  | { readonly kind: "connector"; readonly name: string; readonly connected: boolean }
  | { readonly kind: "login_site"; readonly name: string }
  | { readonly kind: "chat"; readonly taken: Taken };

/** Why a file of the archive was not opened. */
export type Why = "secret" | "unsafe" | "link" | "too_big" | "zip_bomb" | "damaged";

export const WHYS: readonly Why[] = ["secret", "unsafe", "link", "too_big", "zip_bomb", "damaged"];

export type Left = { readonly files: Readonly<Record<Why, number>>; readonly lines: number };

/** What the app's own pack says it could not get, by fixed kinds: its free text is never shown. */
export type Absent = "memory" | "journal" | "people" | "schedules" | "hooks" | "feed" | "connectors" | "logins" | "goals" | "skills" | "files" | "other";

export type Bundle = {
  readonly service: Service;
  readonly parts: readonly Part[];
  /** The person's home time zone, when the pack says it. */
  readonly zone?: string;
  readonly absent: readonly Absent[];
  /** What the pack says it left behind itself, by the reasons it gives. */
  readonly packed: { readonly too_big: number; readonly secret: number; readonly other: number };
  readonly left: Left;
};

export type Item = { readonly path: string; readonly entry: ZipEntry };

export type Listing = { readonly items: readonly Item[]; readonly files: Readonly<Record<Why, number>> };

export type Context = {
  readonly today: string;
  readonly onPart?: (done: number, of: number) => void;
  /** Read the other side's answers in any conversations the pack holds (./formats `ReadOptions`). */
  readonly answers?: boolean;
};

export type Adapter = {
  readonly service: Service;
  /** Whether the archive is this app's, by the shape of its names alone. */
  matches(paths: readonly string[]): boolean;
  read(zip: Zip, listing: Listing, context: Context): Promise<Bundle>;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// Names

const SECRET_NAMES = [
  /(^|\/)\.env(\.|$)/iu,
  /\.env$/iu,
  /credentials?/iu,
  /\.(?:pem|key|p12|pfx|jks|kdbx|keychain|ovpn)$/iu,
  /(^|\/)\.(?:ssh|aws|gnupg|kube|docker)(\/|$)/iu,
  /(^|\/)\.netrc$/iu,
  /(^|\/)id_(?:rsa|dsa|ecdsa|ed25519)/iu,
  /token|secret|passw(?:or)?d|passcode/iu,
];

/** Whether a file's name says it holds a secret: the same names the pack was asked to leave out. */
export const secretName = (path: string): boolean => SECRET_NAMES.some((each) => each.test(path));

const JUNK = /(^|\/)(?:__MACOSX|\.DS_Store|Thumbs\.db)(\/|$)/u;

/** `ok` with the name as a label, `junk` for what an archive tool adds, or `unsafe`: a path that climbs, is absolute, names a drive or holds a control character. */
export function readName(name: string): { kind: "ok"; path: string } | { kind: "junk" } | { kind: "unsafe" } {
  if (JUNK.test(name) || name.endsWith("/")) return { kind: "junk" };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a name is the point
  if (/[\u0000-\u001f\u007f\\]/u.test(name)) return { kind: "unsafe" };
  if (name.startsWith("/") || /^[a-z]:/iu.test(name) || name.startsWith("~")) return { kind: "unsafe" };
  const parts = name.split("/");
  if (parts.some((part) => part === ".." || part === "" || part === ".")) return { kind: "unsafe" };
  return { kind: "ok", path: name };
}

/** A name for the page and the reading: letters, digits and a few marks only, so a name can carry no instruction or markup of its own. */
export function labelOf(path: string): string {
  return path.replace(/[^\p{L}\p{N} ._/-]/gu, "_").slice(0, 120);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The listing

const emptyWhy = (): Record<Why, number> => ({ secret: 0, unsafe: 0, link: 0, too_big: 0, zip_bomb: 0, damaged: 0 });

/**
 * What of an archive may be opened: each entry named, vetted and sorted into `items` (the usable) and a count by why (the left). An archive with
 * more entries than a pack has is refused whole.
 */
export function listZip(entries: readonly ZipEntry[], limits: { entries?: number; file?: number } = {}): Listing {
  if (entries.length > (limits.entries ?? LIMITS.entries)) throw new ZipProblem("archive_too_big");
  const fileCap = limits.file ?? LIMITS.file;
  const files = emptyWhy();
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const named = readName(entry.name);
    if (named.kind === "junk") continue;
    if (named.kind === "unsafe") {
      files.unsafe += 1;
      continue;
    }
    if (entry.link) {
      files.link += 1;
      continue;
    }
    if (secretName(named.path)) {
      files.secret += 1;
      continue;
    }
    if (entry.size > LIMITS.floor && (entry.packed === 0 || entry.size / entry.packed > LIMITS.ratio)) {
      files.zip_bomb += 1;
      continue;
    }
    if (entry.size > fileCap) {
      files.too_big += 1;
      continue;
    }
    if (seen.has(named.path)) continue;
    seen.add(named.path);
    items.push({ path: named.path, entry });
  }
  return { items, files };
}

/** The items with the one folder they all lie in taken off, unless that folder is one the adapter itself names (`keep`). */
export function stripRoot(items: readonly Item[], keep: readonly string[]): Item[] {
  const first = items[0]?.path.split("/")[0];
  if (first === undefined || keep.includes(first)) return [...items];
  if (!items.every((item) => item.path.startsWith(`${first}/`))) return [...items];
  return items.map((item) => ({ path: item.path.slice(first.length + 1), entry: item.entry }));
}

/** What an adapter counts as it reads: files left by why, secret-looking lines taken out, and the bytes opened so far. */
export type Tally = { readonly files: Record<Why, number>; lines: number; bytes: number };

export const newTally = (): Tally => ({ files: emptyWhy(), lines: 0, bytes: 0 });

/**
 * The one place an entry of an archive is opened. The reader holds the entry to its declared size (./zip), and the limits here are held to the bytes
 * that came back: the file's own cap, then the archive's running total. Undefined when the file is over its cap or damaged (counted in the tally);
 * an archive that opens more than `LIMITS.inflated` in all is refused whole. No adapter and no import path opens an entry any other way.
 */
export async function readBytes(zip: Zip, item: Item, tally: Tally, max: number = LIMITS.text): Promise<Uint8Array | undefined> {
  if (item.entry.size > max) {
    tally.files.too_big += 1;
    return undefined;
  }
  let bytes: Uint8Array;
  try {
    bytes = await zip.read(item.entry, max);
  } catch (error) {
    if (error instanceof ZipProblem && error.why === "entry_too_big") tally.files.too_big += 1;
    else tally.files.damaged += 1;
    return undefined;
  }
  if (bytes.length > max) {
    tally.files.too_big += 1;
    return undefined;
  }
  tally.bytes += bytes.length;
  if (tally.bytes > LIMITS.inflated) throw new ZipProblem("archive_too_big");
  return bytes;
}

/** An opened text file: the bytes as text, or undefined when it is too big, binary or damaged (counted in the tally). */
export async function readText(zip: Zip, item: Item, tally: Tally, max: number = LIMITS.text): Promise<string | undefined> {
  const bytes = await readBytes(zip, item, tally, max);
  if (bytes === undefined) return undefined;
  // a NUL in the first bytes is a binary file named like text
  if (bytes.subarray(0, 4096).includes(0)) {
    tally.files.damaged += 1;
    return undefined;
  }
  return new TextDecoder().decode(bytes).replace(/^\uFEFF/u, "");
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Lines

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

const SECRET_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./u,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/u,
  /\b(?:password|passwd|passcode|pwd|secret|api[ _-]?key|access[ _-]?token|auth[ _-]?token|token)\s*(?:is|[:=])\s*\S{4,}/iu,
  /\b\d{3}-\d{2}-\d{4}\b/u,
];

/** Whether a line holds something that is a secret whatever the sentence around it says: a key, a token, a password said aloud, a card or a national number. */
export function secretLine(line: string): boolean {
  if (SECRET_SHAPES.some((each) => each.test(line))) return true;
  // a card as it is written: four groups of four (and a shorter last), the 4-6-5 of some, or one run of digits; a date or a phone number is none of these
  for (const run of line.matchAll(/\b(?:\d{4}[ -]){3}\d{1,7}\b|\b\d{4}[ -]\d{6}[ -]\d{5}\b|\b\d{13,19}\b/gu)) {
    const digits = run[0].replace(/[ -]/gu, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}

/** The text with the lines that look like secrets taken out, and how many. Structure (headings, blank lines) is kept. */
export function clearSecrets(text: string): { text: string; dropped: number } {
  let dropped = 0;
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    if (secretLine(line)) dropped += 1;
    else kept.push(line);
  }
  return { text: kept.join("\n").trim(), dropped };
}

/** The sayings of a note: one per line, without bullets, numbers, headings and rules, secret-looking lines taken out (and counted). */
export function noteLines(text: string): { lines: string[]; dropped: number } {
  let dropped = 0;
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw
      .trim()
      .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, "")
      .trim();
    if (line === "" || /^#{1,6}(\s|$)/u.test(line) || /^(?:[-*_=]\s*){3,}$/u.test(line) || /^<!--.*-->$/u.test(line)) continue;
    if (secretLine(line)) {
      dropped += 1;
      continue;
    }
    lines.push(line);
  }
  return { lines, dropped };
}

/**
 * What a conversation file holds with the lines that look like secrets taken out of each message and of the service's own notes, and how many. A
 * message that was only such a line goes; `messages` still counts what the export held, as before.
 */
export function clearTaken(taken: Taken): { taken: Taken; dropped: number } {
  let dropped = 0;
  const talks: Talk[] = [];
  for (const talk of taken.talks) {
    const said: Said[] = [];
    for (const each of talk.said) {
      const out = clearSecrets(each.text);
      dropped += out.dropped;
      if (out.text === "") continue;
      // the reply and the answer go off the device with the message: the same lines come out of them (not counted: they are not the person's words), and one
      // that was only such lines is not sent
      const reply = each.reply === undefined ? undefined : clearSecrets(each.reply);
      const answer = each.answer === undefined ? undefined : clearSecrets(each.answer);
      const { reply: _was, answer: _had, ...rest } = each;
      said.push({
        ...rest,
        text: out.dropped === 0 ? each.text : out.text,
        ...(reply === undefined || reply.text === "" ? {} : { reply: reply.text }),
        ...(answer === undefined || answer.text === "" ? {} : { answer: answer.text }),
      });
    }
    talks.push({ ...talk, said });
  }
  const memory: string[] = [];
  for (const each of taken.memory) {
    const out = clearSecrets(each);
    dropped += out.dropped;
    if (out.text !== "") memory.push(out.text);
  }
  return { taken: { ...taken, talks, memory }, dropped };
}

/** Lines of what a text says: not blank, not a heading. */
export const contentLines = (text: string): number => text.split(/\r?\n/u).filter((line) => line.trim() !== "" && !/^\s*#{1,6}(\s|$)/u.test(line)).length;

// ---------------------------------------------------------------------------------------------------------------------------------
// Days

/** Whether a string is a real calendar day, `YYYY-MM-DD`, that is not after `today`: a note dated in the future is a plan, not a day that happened. */
export function isRealDay(day: string, today: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (match === null) return false;
  const [, y, m, d] = match;
  const at = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return at.toISOString().slice(0, 10) === day && day <= today && Number(y) >= 1970;
}

export const dayAt = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

// ---------------------------------------------------------------------------------------------------------------------------------
// What is sent

const TOPIC_ORDER: readonly Topic[] = ["memory", "about_you", "goal", "person", "group", "shopping", "notes"];

/**
 * The parts as the reading takes them: the app's own pages of the person first and whole (each under a line naming where it came from), then
 * each note's lines dated by the note's day, then any conversations. Settings, schedules, files and the rest are not sent here.
 */
export function bundleToTaken(bundle: Bundle): Taken[] {
  const blocks: string[] = [];
  for (const topic of TOPIC_ORDER) {
    for (const part of bundle.parts) {
      if (part.kind === "memory_text" && part.topic === topic && part.text.trim() !== "") blocks.push(`=== ${part.label} ===\n${part.text}`);
    }
  }
  const talks: Talk[] = [];
  let messages = 0;
  for (const part of bundle.parts) {
    if (part.kind !== "dated_text") continue;
    const at = dayAt(part.day);
    const said: Said[] = part.lines.map((text) => ({ at, text }));
    messages += said.length;
    talks.push({ at, said });
  }
  const out: Taken[] = [{ service: bundle.service, talks, memory: blocks, messages }];
  for (const part of bundle.parts) if (part.kind === "chat") out.push({ ...part.taken, service: bundle.service });
  return out;
}

/** The bundles of one service as one: parts together, counts added. */
export function mergeBundles(all: readonly Bundle[]): Bundle | undefined {
  const first = all[0];
  if (first === undefined) return undefined;
  const files = emptyWhy();
  let lines = 0;
  const packed = { too_big: 0, secret: 0, other: 0 };
  for (const each of all) {
    for (const why of WHYS) files[why] += each.left.files[why];
    lines += each.left.lines;
    packed.too_big += each.packed.too_big;
    packed.secret += each.packed.secret;
    packed.other += each.packed.other;
  }
  const zone = all.find((each) => each.zone !== undefined)?.zone;
  return {
    service: first.service,
    parts: all.flatMap((each) => each.parts),
    ...(zone === undefined ? {} : { zone }),
    absent: [...new Set(all.flatMap((each) => each.absent))],
    packed,
    left: { files, lines },
  };
}
