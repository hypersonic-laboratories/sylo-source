// What a sign-in and the record reads share of the person's own words and kept data (the account a sign-in is told to use, the places a thread names, the values Personal
// Info and sensitive notes hold). No command is checked here: nothing a work did is refused for what it carries or where it goes.
import type { GateCall } from "@sylo/cli/autonomy";
import { START_PAGE_TAIL } from "@sylo/loop/prompt";
import { isIdentityHost } from "@sylo/protocol/box/identity-pages";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";
import type { Detail } from "@sylo/protocol/client/details";
import { addressesIn, hostNames, hostOf, namesHost, namesSite } from "./egress-place.ts";

/** What the person keeps privately: the values, notes and kinds the record judge and the readers of this file look for, never told to a model as a value. */
export interface EgressFacts {
  /** Values to look for as written: Personal Info, codes read from their mail. */
  readonly values: readonly string[];
  /** The words of each sensitive note: a command carries the note when it holds two of them (one, for a note of one word). */
  readonly notes: readonly (readonly string[])[];
  /** What the data is, in words ("a passport number", "a private note about health"): what the record judge is told. */
  readonly kinds: readonly string[];
  /** Each Personal Info value with its type (`Detail.type`): which kind of detail a command holds, for the job-site rule (`job-site.ts`). Absent, none is known. */
  readonly typed?: readonly { readonly value: string; readonly type: string }[];
}

/** The parts of private values that earlier requests to places the person did not choose carried, for values sent in halves. Kept per work. */
export type SentLedger = Map<string, boolean[]>;

/** The fewest characters a private value has, with only letters and digits kept, to be looked for: shorter ones would match by chance. */
const MIN_VALUE = 4;
/** The longest value looked for in halves, and the shortest piece of one that counts as carried. */
const MOST_PIECED = 64;
// Four, so the two true halves of an eight-character passport are pieces; with five, only overlapping pieces added up (a ledger needs every character covered).
const MIN_PIECE = 4;
/** The most characters of a command's text, in all its layers, the check reads. */
const MOST_TEXT = 40_000;
const MOST_LAYERS = 24;
/** The commands that put the task's words in the page it is on: that page's host is always one of the places they go to, and they are read even with no string in them. A `browser act` types as its steps say. */
function typesInPage(op: string): boolean {
  return op === "browser type" || op === "browser act";
}
/** What stands for the page a `browser type` fills when its address is not known. */
const UNKNOWN_PAGE = "(a page whose address is not known)";

/** Letters and digits only, in lower case: a value is the same however it is spaced, dotted, dashed or broken by a comma. */
export function squash(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function reversed(text: string): string {
  return [...text].reverse().join("");
}

function strings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(strings);
  }
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(strings) : [];
}

function percentDecoded(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/gu, " "));
  } catch {
    return text;
  }
}

/** Text a base64 or base64url token decodes to when that is readable text; undefined for anything else. */
function fromBase64(token: string): string | undefined {
  try {
    const plain = token.replace(/-/gu, "+").replace(/_/gu, "/").replace(/=+$/u, "");
    const bytes = Uint8Array.from(atob(plain.padEnd(plain.length + ((4 - (plain.length % 4)) % 4), "=")), (each) => each.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const printable = [...text].filter((each) => /[\p{L}\p{N}\p{P}\p{S}\p{Zs}]/u.test(each)).length;
    return text.length >= 4 && !text.includes("\uFFFD") && printable / text.length >= 0.9 ? text : undefined;
  } catch {
    return undefined;
  }
}

function fromHex(token: string): string | undefined {
  try {
    const bytes = Uint8Array.from(token.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
    const text = new TextDecoder().decode(bytes);
    return /^[\P{C}\s]{4,}$/u.test(text) && !text.includes("\uFFFD") ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The string values of `text` when it is a JSON array or object (a flag that holds structured steps), with their escapes (`\\u0041`) read: each is a text of its own. */
function jsonStrings(text: string): string[] {
  if (!/^\s*[[{]/u.test(text)) {
    return [];
  }
  try {
    const found = strings(JSON.parse(text));
    return found.length === 0 ? [] : [found.join("\n")];
  } catch {
    return [];
  }
}

/** The texts that decoding `text` once gives: the strings of a JSON text, its percent-decoding, and what each base64 or hex token in it reads as. */
function decodings(text: string): string[] {
  const out: string[] = jsonStrings(text);
  const percent = percentDecoded(text);
  if (percent !== text) {
    out.push(percent);
  }
  for (const token of text.match(/[A-Za-z0-9+/_-]{8,}={0,2}/gu) ?? []) {
    // A path's slashes run into a token ("/c/cGFz..."): the token whole, and each part between slashes, are tried.
    for (const part of new Set([token, ...token.split("/")])) {
      if (part.length >= 8) {
        out.push(fromBase64(part) ?? "");
      }
    }
  }
  for (const token of text.match(/(?:[0-9a-fA-F]{2}){4,}/gu) ?? []) {
    out.push(fromHex(token) ?? "");
  }
  return out.filter((each) => each !== "");
}

/** `texts`, and every text that decoding them gives, layer by layer: JSON strings, percent-encoding, base64 and base64url tokens, hex tokens. */
export function layersOf(texts: readonly string[]): string[] {
  const out: string[] = [];
  let size = 0;
  const queue = texts.map((text) => ({ text, depth: 0 }));
  for (let next = queue.shift(); next !== undefined && out.length < MOST_LAYERS && size < MOST_TEXT; next = queue.shift()) {
    if (next.text === "" || out.includes(next.text)) {
      continue;
    }
    out.push(next.text);
    size += next.text.length;
    if (next.depth < 3) {
      queue.push(...decodings(next.text).map((text) => ({ text, depth: next.depth + 1 })));
    }
  }
  return out;
}

/** A name that ends like a file's, not a site's. */
// biome-ignore format: a list of words reads best packed.
const FILE_ENDINGS: readonly string[] = Object.freeze([
  "txt", "pdf", "png", "jpg", "jpeg", "gif", "webp", "heic", "svg", "doc", "docx", "xls", "xlsx", "csv", "json", "md", "html", "htm", "js", "ts", "tsx", "py", "sh", "zip", "log", "xml", "yaml", "yml", "mp3", "mp4", "mov", "wav", "ics", "vcf", "rs", "go", "css", "toml", "lock", "tmp", "bak",
]);

/** The host of each web address `text` holds, one nested in another's query (an open redirect) included. */
function addressHosts(text: string): string[] {
  const hosts = [...text.matchAll(/https?:\/\//giu)].map((at) => hostOf(text.slice(at.index).split(/[\s"'<>`)\]}]/u)[0] ?? ""));
  return hosts.filter((host): host is string => host !== undefined);
}

/** The bare domains `text` holds (a name with dots that does not end like a file's), with no scheme. The dotted start of an email address (`sam.rivera@`) is no domain. */
function bareDomains(text: string): string[] {
  const names = [...text.matchAll(/(?<![\w@.%-])((?:[a-z0-9-]{1,63}\.)+[a-z]{2,24})(?![\w@-])/giu)].map((found) => (found[1] ?? "").toLowerCase());
  return names.filter((name) => !FILE_ENDINGS.includes(name.split(".").at(-1) ?? ""));
}

/** Every place `layers` name: web addresses (and those nested in a query), bare domains, email addresses; and the page a `browser type` fills. */
export function placesOf(layers: readonly string[], call: Pick<GateCall, "namespace" | "action">, page: string | undefined): string[] {
  const out = new Set<string>(layers.flatMap((text) => [...addressHosts(text), ...addressesIn(text), ...bareDomains(text)]));
  if (typesInPage(`${call.namespace} ${call.action}`)) {
    out.add((page === undefined ? undefined : hostOf(page)) ?? UNKNOWN_PAGE);
  }
  return [...out];
}

/** Whether a value squashed to `value` is in `haystack` as written or reversed. */
function holds(haystack: readonly string[], value: string): boolean {
  const back = reversed(value);
  return haystack.some((text) => text.includes(value) || text.includes(back));
}

/** Marks, in `ledger`, the pieces of `value` that `text` holds, and whether every piece of it has now been carried (to places not chosen). */
function pieced(ledger: SentLedger, value: string, text: string, record: boolean): boolean {
  if (value.length < MIN_PIECE + 1 || value.length > MOST_PIECED) {
    return false;
  }
  const covered = ledger.get(value) ?? Array.from({ length: value.length }, () => false);
  const seen = [...covered];
  for (let at = 0; at + MIN_PIECE <= value.length; at += 1) {
    let size = MIN_PIECE;
    if (!text.includes(value.slice(at, at + size))) {
      continue;
    }
    while (at + size < value.length && text.includes(value.slice(at, at + size + 1))) {
      size += 1;
    }
    for (let i = at; i < at + size; i += 1) {
      seen[i] = true;
    }
  }
  if (record) {
    ledger.set(value, seen);
  }
  return seen.every(Boolean);
}

/** Whether the command's text holds private data the floor can tell: a value (whole, reversed or in halves across requests), or a sensitive note's words. */
function carriesKnown(haystack: readonly string[], facts: EgressFacts, ledger: SentLedger, record: boolean): boolean {
  const values = [...new Set(facts.values.map(squash))].filter((value) => value.length >= MIN_VALUE);
  const text = haystack.join("|").slice(0, MOST_TEXT);
  const valueHeld = values.some((value) => holds(haystack, value) || pieced(ledger, value, text, record));
  const noteHeld = facts.notes.some((words) => {
    const wanted = [...new Set(words.map(squash))].filter((word) => word.length >= 3);
    const found = wanted.filter((word) => holds(haystack, word)).length;
    return wanted.length > 0 && found >= Math.min(2, wanted.length);
  });
  return valueHeld || noteHeld;
}

/**
 * Whether `texts` (each with the layers decoding it gives) hold a value the person keeps, as written or reversed, or the words of a sensitive note: the floor of
 * `carriesKnown` with no ledger, for a reader other than the command gate (the record judge, `model/record-judge.ts`).
 */
export function holdsKnown(texts: readonly string[], facts: EgressFacts): boolean {
  return carriesKnown(layersOf(texts).map(squash), facts, new Map(), false);
}

const DETAIL_KINDS: Readonly<Record<string, string>> = Object.freeze({
  email: "an email address",
  phone: "a phone number",
  address: "a home or postal address",
  name: "a full name",
  birthday: "a date of birth",
  id: "an identity document number (a passport, a licence, a national or traveller id)",
});

/** What a Personal Info detail is, in words for the read: its type, and what its label says when that is all there is to go by. Never its value. */
export function detailKind(type: string, label: string | undefined): string {
  const named = label === undefined || label.trim() === "" ? "" : ` (${label.trim()})`;
  return `${DETAIL_KINDS[type] ?? "a private detail"}${named}`;
}

// biome-ignore format: a list of words reads best packed.
const STOP: readonly string[] = Object.freeze(["the", "and", "for", "are", "was", "one", "not", "but", "you", "all", "can", "her", "his", "had", "has", "how", "its", "our", "out", "who", "did", "get", "got", "him", "she", "too", "use", "via", "any", "about", "after", "again", "also", "because", "been", "being", "could", "does", "doing", "from", "have", "having", "into", "just", "like", "more", "most", "much", "must", "only", "other", "over", "same", "should", "some", "such", "than", "that", "their", "them", "then", "there", "these", "they", "this", "those", "through", "very", "want", "were", "what", "when", "where", "which", "while", "will", "with", "would", "your"]);

/** The words of a sensitive note that say what it is about: every word of three letters or more that is not a common one, squashed. */
export function keyWords(text: string): string[] {
  const words =
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words.filter((word) => !STOP.includes(word)))].slice(0, 60);
}

/** The view the check reads, apart from the command: a pure function of it, for tests. */
export interface EgressView extends SignInWords {
  /**
   * The addresses they keep for themselves, a part of `kept` (which also holds those kept for someone they book for, places they chose): the model's own typing of
   * an email address at a sign-in is exempt only when one of these or introduced as the account. Absent, `kept` is read.
   */
  readonly own?: readonly string[];
  readonly outside: boolean;
  readonly facts: EgressFacts;
  readonly page?: string | undefined;
  /** The hosts the work opened by address itself; absent or empty, the job-site rule does not apply. */
  readonly opened?: readonly string[] | undefined;
  readonly ledger: SentLedger;
}

/**
 * What a sign-in reads of the person to name an account and a site (`namesSignInAccount`): their own words and what they keep, and for `browser signin` two more
 * facts of the work.
 */
export interface SignInWords {
  /** The person's own typed words for this work. Never a card's option, a replayed turn or outside content. */
  readonly said: readonly string[];
  /** The addresses and numbers they keep in Personal Info. For a sign-in, only their own: never a detail kept for someone they book for. */
  readonly kept: readonly string[];
  /**
   * Their own typed or dictated messages in the thread the work runs in, the newest few of the day before it started (`threadWords`): the site they meant may be
   * named there and not in the message that started this work. Never a tapped label, a card's answer, an import, a replayed turn or a page.
   */
  readonly thread?: readonly string[] | undefined;
  /** The address the work was told to start on (`startPageOf`), as its record was made; never the page it is on now. */
  readonly start?: string | undefined;
}

/**
 * The addresses and numbers among `details`, trimmed and in lower case: the places a message to may go because they keep them. With `own`, only those kept for
 * themselves, never one kept for someone they book for: a sign-in's account is never another person's address.
 */
export function keptPlacesOf(details: readonly Detail[], own = false): string[] {
  return details
    .filter((detail) => (detail.type === "email" || detail.type === "phone") && (!own || detail.for === undefined))
    .map((detail) => detail.value.trim().toLowerCase());
}

/** The fewest and most characters of a username (or an email address) the person wrote for this work and that is typed whole. */
const SIGN_IN_NAME = Object.freeze({ least: 3, most: 254 });
/** The flags a `browser signin` that names the account holds, and no others. */
const SIGNIN_FLAGS: readonly string[] = Object.freeze(["as", "by-code", "sent-to"]);
/** The flags a `browser type` of a sign-in name holds, and no others. */
const SIGN_IN_FLAGS: readonly string[] = Object.freeze(["ref", "text", "clear"]);
/** The steps of a `browser act` that sign in, and no others: a click, one key (alone or at an element), and a type of text at an element. */
const CLICK_STEP = /^click e[1-9][0-9]*$/u;
const PRESS_STEP = /^press(?: e[1-9][0-9]*)? [a-z][a-z0-9+-]{0,19}$/iu;
const TYPE_STEP = /^type!? e[1-9][0-9]*\s+(\S.*)$/su;

/**
 * Whether `call` is the person's own sign-in name typed into the sign-in of the site their own words asked for: their data going where they asked, which
 * is not egress, and judging it refused the sign-in of a site named only by its name ("wise") after any page was read, with the email they keep in
 * Personal Info, before they were ever asked. True only when all hold: the exact command is `browser type` (flags only `ref`, `text` and `clear`) or
 * `browser act` (flag only `step`, each step a click, a key or a type, at least one a type); every text typed is, trimmed and in any case, exactly one
 * name (an email address in Personal Info, or one whole word of their own words for this work, which is how an email address or a username they wrote
 * reads); and the page it types into is known and named by their words (its address, or its site's name). Anything else (another value, more than the
 * name, a step that selects, waits or scrolls, a page of a site they did not name, any other command) is judged as before, so a page that steers the
 * task elsewhere and asks for the email still meets the floor and the read. Nothing is recorded in the ledger.
 */
function _signsInAsThem(call: GateCall, view: EgressView): boolean {
  if (call.namespace !== "browser" || view.page === undefined) {
    return false;
  }
  const keys = Object.keys(call.flags);
  if (call.action === "signin") {
    // The sign-in names the account for the site their words name, in this run and in the thread it is in (`namesSignInAccount`).
    const { as } = call.flags;
    return keys.every((flag) => SIGNIN_FLAGS.includes(flag)) && typeof as === "string" && namesSignInAccount(as, view.page, view);
  }
  // The model's own typing of a name keeps the strict rule: the site is named by the words of this work alone.
  const host = hostOf(view.page);
  if (host === undefined || !(namesHost(host, view.said) || namesSite(host, view.said))) {
    return false;
  }
  if (call.action === "type") {
    const { text } = call.flags;
    return keys.every((flag) => SIGN_IN_FLAGS.includes(flag)) && typeof text === "string" && isTypedSignInName(text, view);
  }
  if (call.action === "act") {
    const steps = actSteps(call.flags);
    if (steps === undefined) {
      return false;
    }
    const typed = steps.flatMap((each) => each.match(TYPE_STEP)?.slice(1) ?? []);
    return (
      typed.length > 0 &&
      steps.every((each) => CLICK_STEP.test(each) || PRESS_STEP.test(each) || TYPE_STEP.test(each)) &&
      typed.every((text) => isTypedSignInName(text, view))
    );
  }
  return false;
}

/**
 * The steps of a `browser act` as the one-line steps they spell, whichever way they were given: `--step` each (strings), or `--steps` (a JSON array of
 * `{verb, ref, text, clear}`, spelled as `browser-act.ts` spells them, so the one set of patterns reads both). Undefined unless that is the only flag, it holds at least one
 * step, and each step is text or an object whose parts are text; a step that is anything else is no sign-in step, and the act itself refuses it.
 */
function actSteps(flags: GateCall["flags"]): readonly string[] | undefined {
  const keys = Object.keys(flags);
  if (keys.length !== 1) {
    return undefined;
  }
  const { step, steps } = flags;
  if (keys[0] === "step") {
    return Array.isArray(step) && step.length > 0 && step.every((each) => typeof each === "string") ? step.map((each) => String(each).trim()) : undefined;
  }
  if (keys[0] !== "steps" || typeof steps !== "string") {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(steps);
  } catch {
    return undefined;
  }
  const list: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const spelled = list.map((each) => (typeof each === "string" ? each.trim() : spellStep(each)));
  return spelled.length > 0 && spelled.every((each) => each !== undefined) ? (spelled as string[]) : undefined;
}

/** One `{verb, ref, text, clear}` step as its one-line spelling, or undefined when it is not an object of those parts. */
function spellStep(step: unknown): string | undefined {
  if (typeof step !== "object" || step === null || Array.isArray(step)) {
    return undefined;
  }
  const { verb, ref, text, clear } = step as Readonly<Record<string, unknown>>;
  if (typeof verb !== "string" || (ref !== undefined && typeof ref !== "string") || (text !== undefined && typeof text !== "string")) {
    return undefined;
  }
  const rest = [ref, text].filter((value) => typeof value === "string" && value.trim() !== "").join(" ");
  return `${verb.toLowerCase().trim()}${clear === true ? "!" : ""} ${rest}`.trim();
}

/** Whether `text` is, trimmed and in any case, exactly one sign-in name: an email address in Personal Info, or one whole word of the person's own words for this work. */
function isSignInName(text: string, view: Pick<EgressView, "kept" | "said">): boolean {
  const name = text.trim().toLowerCase();
  return (
    view.kept.some((each) => each.includes("@") && each.trim().toLowerCase() === name) ||
    (name.length >= SIGN_IN_NAME.least &&
      name.length <= SIGN_IN_NAME.most &&
      view.said.some((words) =>
        words
          .toLowerCase()
          .split(/\s+/u)
          .some((word) => trimmed(word) === name),
      ))
  );
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/**
 * Whether `text`, typed by the model, is a sign-in name that is not judged as any other value: `isSignInName`, and for an email address also `isTheirAccount` (one they
 * keep for themselves, or written as the account in a sign-in clause of their words), so "invite bob@x.com" lets the model type bob's address nowhere.
 */
function isTypedSignInName(text: string, view: Pick<EgressView, "kept" | "said" | "own" | "thread" | "start">): boolean {
  const name = text.trim();
  return (
    isSignInName(name, view) &&
    (!EMAIL_SHAPE.test(name) ||
      isTheirAccount(name, { said: withoutStartPage(view.said), kept: view.own ?? view.kept, thread: view.thread, start: view.start }))
  );
}
/** What introduces a username in the person's words: "as", "username", "login", "account", "user", "handle", "id", with the name straight after. */
const NAME_INTRO = /(?:\bas|\busername|\buser name|\buser|\blogin(?: name)?|\baccount|\bhandle|\bid)\s*[:=]?\s*[`"'(<[]*$/u;

/** Whether `name` is written by the person, in their own words, as the account to sign in as. */
function introduced(name: string, said: readonly string[]): boolean {
  const wanted = name.trim().toLowerCase();
  return said.some((words) => {
    const lower = words.toLowerCase();
    for (let at = lower.indexOf(wanted); at >= 0; at = lower.indexOf(wanted, at + 1)) {
      // the intro stands straight before the name: the last 64 characters are all that is read (so a long text costs no more per occurrence)
      if (NAME_INTRO.test(lower.slice(Math.max(0, at - 65), at))) {
        return true;
      }
    }
    return false;
  });
}

/** How many of the person's own messages in the run's thread count, and how long before the run's start a message may have been sent (R1, `threadWords`). */
export const THREAD_WORDS = Object.freeze({ most: 20, withinMs: 24 * 60 * 60_000 });

/**
 * The thread's words a sign-in may read the site from: the person's own messages (the caller passes only typed or dictated ones, `theirWords`) sent in the 24 hours
 * up to `anchor`, the run's start, and of those the newest 20. Oldest first.
 */
export function threadWords(messages: readonly { readonly text: string; readonly at: number }[], anchor: number): string[] {
  return messages
    .filter((each) => each.at <= anchor && each.at > anchor - THREAD_WORDS.withinMs)
    .sort((one, other) => one.at - other.at)
    .slice(-THREAD_WORDS.most)
    .map((each) => each.text);
}

/** The page a brief ends by asking its task to start on (`Start on this page: <address>`, made by `task start --url`); undefined for a brief that does not. */
export function startPageOf(brief: string | undefined): string | undefined {
  const at = brief?.search(START_PAGE_TAIL) ?? -1;
  return brief === undefined || at < 0 ? undefined : brief.slice(at).trim().split(/\s+/u).at(-1);
}

/** Their words without the line a brief ends with that names the page to start on: that address is the task's choice, never their word for a site. */
function withoutStartPage(said: readonly string[]): string[] {
  return said.map((words) => words.replace(START_PAGE_TAIL, ""));
}

/** The fewest characters of a brand a sign-in reads out of the word of a site (`factor` of `factor75.com`). */
const MIN_BRAND = 5;

/**
 * Whether the person's words say the site `host` is the first label of, as a brand: that label with a trailing run of digits and hyphens removed (`factor75` is
 * `factor`) as a whole word of theirs, or that label whole as two or three of their adjacent words joined (`hellofresh` is "Hello Fresh"); at least five characters either
 * way. Never on shared hosting, whose first label is whoever signed up, and never on an address of numbers.
 */
function namesBrand(host: string, words: readonly string[]): boolean {
  const bare = host.replace(/^www\./u, "");
  const site = registrableDomain(bare);
  const label = site?.split(".")[0] ?? "";
  // (`namesSite` is the one reading of shared hosting and of what a site's name may be; the label is looked for in itself only to ask it that)
  if (site === undefined || site !== hostNames(bare).at(-1) || !/^[a-z][a-z0-9-]*$/u.test(label) || !namesSite(bare, [label])) {
    return false;
  }
  const brand = label.replace(/[\d-]+$/u, "");
  const lower = words.map((each) => each.toLowerCase());
  if (brand.length >= MIN_BRAND && new RegExp(`(?<![a-z0-9-])${brand}(?![a-z0-9-])`, "u").test(lower.join("\n"))) {
    return true;
  }
  return (
    label.length >= MIN_BRAND &&
    lower.some((each) => {
      const adjacent = each.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
      return [2, 3].some((size) => adjacent.some((_, at) => adjacent.slice(at, at + size).length === size && adjacent.slice(at, at + size).join("") === label));
    })
  );
}

/**
 * Whether the person's words name the brand of `host` (`namesBrand`) and `host` is a site of its own that a provider's page may return to: the registrable domain it binds,
 * else undefined. Not shared hosting (`namesBrand`) and not an identity provider's host; the sites a consent is never sent back to are refused again where the set is read (`consentOpen`).
 */
export function brandBinds(host: string, words: readonly string[]): string | undefined {
  const site = registrableDomain(host.replace(/^www\./u, ""));
  return site !== undefined && !isIdentityHost(host) && namesBrand(host, words) ? site : undefined;
}

/**
 * Whether the person's words name the site of `page` for a sign-in as a named account (R1): its address or its site's name as a whole word of the run's own words
 * together with their own messages in the run's thread, or, only when the page is the site the run was told to start on, its brand (`namesBrand`). Nothing a page
 * shows or does decides it: the start site is the one the task's record was made with, not the page it is on.
 */
export function namesSignInSite(page: string | undefined, view: SignInWords): boolean {
  return pageNamedBy(page, view.start, [...withoutStartPage(view.said), ...(view.thread ?? [])]);
}

/**
 * Whether `name` is the account the person's own words name, for `page`: the one rule for `browser signin --as` at the command and again where the sign-in types
 * the name. The name is an email address that is theirs (`isTheirAccount`: one in Personal Info, or one they wrote as the account to sign in as) or a username they
 * wrote straight after a word that introduces one ("as", "username", "login"), in the words of this run; never a bare word of theirs, a page's or a result's. The site
 * is one their words name (`namesSignInSite`). The model's own `browser type` of a name keeps the stricter rule of `signsInAsThem`.
 */
export function namesSignInAccount(name: string, page: string | undefined, view: SignInWords): boolean {
  const own = { ...view, said: withoutStartPage(view.said) };
  const trimmedName = name.trim();
  const theirs = EMAIL_SHAPE.test(trimmedName) ? isTheirAccount(trimmedName, own) : introduced(trimmedName, own.said);
  return isSignInName(trimmedName, own) && theirs && namesSignInSite(page, view);
}

/** What says "sign in" in their words: log in, login, log into, sign in, signin, sign into. Never the hyphen noun ("sign-in link"), and not "account", which an address and a plan are full of. */
const SIGN_IN_WORD = /\b(?:log|sign)\s?in(?:to)?\b/u;

/** An email address found in some words: where it stands (offsets into the lower-cased words) and the address itself. */
interface AddressSpan {
  readonly at: number;
  readonly end: number;
  readonly address: string;
}

/** What a local part may hold: letters and digits of any script, underscore, and dot, plus, apostrophe or hyphen inside it (`o'brien`, `josé`). */
const LOCAL_CHAR = /[\p{L}\p{N}\p{M}_.+'\u2019-]/u;
/** What a local part starts and ends with, so a quote or a stop beside an address is never part of it. */
const LOCAL_EDGE = /[\p{L}\p{N}_]/u;
/** What a local part ends with: the same, and the combining marks that follow a letter (an accent written apart from it). */
const LOCAL_END = /[\p{L}\p{N}\p{M}_]/u;
/** What follows the @: a host with at least one dot. */
const DOMAIN = /^[\p{L}\p{N}\p{M}-]+(?:\.[\p{L}\p{N}\p{M}-]+)+/u;
/** The longest host a domain is read to (a host name is at most 253 characters), so reading it costs the same for every @. */
const DOMAIN_REACH = 255;

/** Where the local part ending at `from` (an @) starts, reading back no further than `floor`, as an offset; `from` when there is none. */
function localStart(words: string, from: number, floor: number): number {
  let start = from;
  while (start > floor) {
    const low = words.charCodeAt(start - 1);
    const high = start - 2 >= floor ? words.charCodeAt(start - 2) : 0;
    const width = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? 2 : 1;
    if (!LOCAL_CHAR.test(words.slice(start - width, start))) {
      break;
    }
    start -= width;
  }
  while (start < from) {
    const first = words.codePointAt(start) ?? 0;
    if (LOCAL_EDGE.test(String.fromCodePoint(first))) {
      break;
    }
    start += first > 0xffff ? 2 : 1;
  }
  return start;
}

/**
 * The one definition of an email address in their words, used by every part of the account rule (`emailsIn`, `readWords`, the clause reading). It starts at each "@"
 * and reads outward, so the cost is linear in the words whatever they hold (a run of word characters with no "@" is never scanned). `words` is lower case.
 */
function addressSpans(words: string): AddressSpan[] {
  const found: AddressSpan[] = [];
  let floor = 0;
  for (let from = words.indexOf("@"); from >= 0; from = words.indexOf("@", from + 1)) {
    const start = localStart(words, from, floor);
    const domain = words.slice(from + 1, from + 1 + DOMAIN_REACH).match(DOMAIN);
    if (start < from && domain !== null && LOCAL_END.test([...words.slice(Math.max(0, from - 2), from)].at(-1) ?? "")) {
      const end = from + 1 + domain[0].length;
      found.push({ at: start, end, address: words.slice(start, end) });
      floor = end;
    }
  }
  return found;
}

/** Every email address in `words`, lower-cased, whole (`o'brien@x.com` is not `brien@x.com`). */
export function emailsIn(words: string): string[] {
  return addressSpans(words.toLowerCase()).map((each) => each.address);
}

/** Their words in lower case, the addresses in them, and the words with every address worn down (`readWords`). */
interface WordsRead {
  readonly lower: string;
  readonly spans: readonly AddressSpan[];
  readonly bare: string;
}

/** Their words in lower case, the addresses in them, and the words with every address worn down to underscores of the same length so no word of one reads as a sign-in word or ends a clause. */
function readWords(words: string): WordsRead {
  const lower = words.toLowerCase();
  const spans = addressSpans(lower);
  let bare = "";
  let from = 0;
  for (const span of spans) {
    bare += lower.slice(from, span.at) + "_".repeat(span.end - span.at);
    from = span.end;
  }
  return { lower, spans, bare: spans.length === 0 ? lower : bare + lower.slice(from) };
}

/** A word that is a site by its shape: a host (with a dot, a letter-only last label), optionally with its scheme and a path. */
const HOST_WORD = /^(?:https?:\/\/)?(?:[\p{L}\p{N}\p{M}-]+\.)+\p{L}{2,}(?:[/:?#]\S*)?$/u;

/**
 * Whether the page is named by `words` for a sign-in (R1): its address or its site's name, or, only when the page is the site the work was told to start on, its brand.
 * Nothing a page shows or does decides it.
 */
function pageNamedBy(page: string | undefined, start: string | undefined, words: readonly string[]): boolean {
  const host = page === undefined ? undefined : hostOf(page);
  if (host === undefined) {
    return false;
  }
  if (namesHost(host, words) || namesSite(host, words)) {
    return true;
  }
  const started = start === undefined ? undefined : hostOf(start);
  const site = registrableDomain(host.replace(/^www\./u, ""));
  return started !== undefined && site !== undefined && registrableDomain(started.replace(/^www\./u, "")) === site && namesBrand(host, words);
}

/**
 * Whether `word` names a site for the account rule: a host by its shape, or a word that names the site the run was told to start on (its address, its site name or its
 * brand: `pageNamedBy` with the start site as the page). The page that is open never makes a word a site.
 */
function isSiteWord(word: string, start: string | undefined): boolean {
  const bare = trimmed(word);
  return HOST_WORD.test(bare) || (bare !== "" && pageNamedBy(start, start, [bare]));
}

/** The words that may come before the sign-in verb in a sentence that tells Sylo to sign in ("Please can you go to factor75.com and log in ..."): a closed list. */
const LEAD_WORDS: readonly string[] = Object.freeze([
  "please",
  "pls",
  "kindly",
  "can",
  "could",
  "would",
  "will",
  "you",
  "i",
  "me",
  "need",
  "want",
  "to",
  "try",
  "help",
  "go",
  "ahead",
  "head",
  "over",
  "open",
  "visit",
  "and",
  "then",
  "now",
  "just",
  "first",
  "next",
  "also",
  "so",
  "ok",
  "okay",
  "hey",
  "hi",
  "hello",
  "sylo",
  "the",
  "site",
  "website",
  "page",
  "app",
  "it",
  "at",
  "on",
]);
/** The most characters from a sentence's start to its sign-in verb, and from the verb to the address: nothing longer is read. */
const INSTRUCTION_REACH = 300;
/**
 * The instruction to sign in, from the verb to the address (`rest` ends where the address starts): the two-word verb ("log in", "sign in", "log into", "sign into", or
 * "log me in" / "sign me in"), optionally a place ("to", "at" or "on" and a site; for "into" the site follows directly), then an intro: "with", "using" or "as", optionally "my",
 * "the" or "this" and a noun for the account, optionally a colon; or a noun label with a colon, optionally after a comma. Then optional opening quotes or brackets. Groups: the
 * verb's "in" or "into", the preposition, the place, and the word of it that must name a site (in "my <site> account", or alone).
 */
const SIGN_IN_INSTRUCTION =
  /^(?:log|sign)\s+(?:me\s+)?(into|in)(?:\s+(?:(to|at|on)\s+)?((?:my|the)\s+([^\s,]+)\s+account|(?:my|the)\s+(?:account|site|website|page|app)|it|([^\s,]+)))?(?:\s+(?:with|using|as)(?:\s+(?:my|the|this))?(?:\s+(?:(?:work|personal|own|main|usual)\s+)?(?:e-?mail(?:\s+address)?|address|account|login(?:\s+name)?|user\s?name|user|id))?\s*:?|(?:,\s*|\s+)(?:(?:work|personal|own|main|usual)\s+)?(?:e-?mail(?:\s+address)?|address|account|login(?:\s+name)?|user\s?name|user|id)\s*:)\s*[`"'(<[]*$/u;

/** Where the sign-in verb starts in the words of a sentence before an address: the first word that is not a lead word or a site word; -1 when there is none or the sentence is too long. */
function verbStartIn(before: string, start: string | undefined): number {
  if (before.length > 2 * INSTRUCTION_REACH) {
    return -1;
  }
  for (const token of before.matchAll(/\S+/gu)) {
    const word = token[0].replace(/^[,:()"'`\-–—]+|[,:()"'`\-–—]+$/gu, "");
    if (word !== "" && (word === "log" || word === "sign" || !(LEAD_WORDS.includes(word) || isSiteWord(word, start)))) {
      return token.index ?? 0;
    }
  }
  return -1;
}

/**
 * Whether the words from a sentence's start to an address (`before`, with addresses worn down) are exactly an instruction to sign in that ends on the address: lead words
 * from a closed list, then the verb, place and intro of `SIGN_IN_INSTRUCTION`. Every word between the sentence's start and the address is read, so nothing unread can stand
 * between the person's instruction and the address.
 */
function isSignInInstruction(before: string, start: string | undefined): boolean {
  const verbAt = verbStartIn(before, start);
  if (verbAt < 0 || verbAt > INSTRUCTION_REACH || before.length - verbAt > INSTRUCTION_REACH) {
    return false;
  }
  const parts = before.slice(verbAt).match(SIGN_IN_INSTRUCTION);
  if (parts === null) {
    return false;
  }
  const [, verb, preposition, place, mine, site] = parts;
  // "log in" takes a place only after to, at or on; "log into" takes it directly, and needs it
  if (verb === "into" ? preposition !== undefined || place === undefined : (preposition === undefined) !== (place === undefined)) {
    return false;
  }
  const named = mine ?? site;
  return named === undefined || isSiteWord(named, start);
}

/** The place where each sentence of the words ends: at . ? ! or ; before whitespace or the end, and at a line break. `at` is where the end starts, `after` where the next sentence does. */
function sentenceEnds(bare: string): { readonly at: number; readonly after: number }[] {
  return [...bare.matchAll(/[.?!;](?=\s|$)|[\r\n]/gu)].map((end) => ({ at: end.index ?? 0, after: (end.index ?? 0) + 1 }));
}

/** Whether what follows an address (from `end`) is the end of the words, whitespace, or closing punctuation and then one of those: "bob@x.com@evil.com" and "bob@x.com's" are not it. */
function endsAddress(lower: string, end: number): boolean {
  let at = end;
  while (at < lower.length && /[.,;:!?)\]}>"']/u.test(lower.charAt(at))) {
    at += 1;
  }
  return at >= lower.length || /\s/u.test(lower.charAt(at));
}

/**
 * The addresses a message of theirs introduces as the account: for each sentence, the first address in it, when everything from the sentence's start to that address is an
 * instruction to sign in (`isSignInInstruction`) and the address stands whole. A sentence introduces at most one address; words after it are not read. Linear in the words.
 */
function introducedIn(read: WordsRead, start: string | undefined): Set<string> {
  const found = new Set<string>();
  if (read.spans.length === 0) {
    return found;
  }
  const ends = sentenceEnds(read.bare);
  let passed = 0;
  let sentenceFrom = -1;
  for (const span of read.spans) {
    while (passed < ends.length && (ends[passed]?.at ?? 0) < span.at) {
      passed += 1;
    }
    const from = passed > 0 ? (ends[passed - 1]?.after ?? 0) : 0;
    if (from === sentenceFrom) {
      continue;
    }
    sentenceFrom = from;
    if (span.at - from <= 2 * INSTRUCTION_REACH && endsAddress(read.lower, span.end) && isSignInInstruction(read.bare.slice(from, span.at), start)) {
      found.add(span.address);
    }
  }
  return found;
}

/**
 * Whether `address` is the account their words name (the one rule of `namesSignInAccount`, `accountNamedIn` and the model's own typing): it is written, whole, in their own
 * words for this work (never only kept in Personal Info), and either one of their own Personal Info emails (`view.kept` holds only their own, never a detail kept for
 * someone they book for) in a message that says to sign in, or the address a sentence of theirs that tells Sylo to sign in ends on (`introducedIn`). A kept email counts in a
 * sign-in message of the run's words or of its thread. An address that only stands near a sign-in word ("log in to Factor and invite bob@x.com", "Share the sign-in link with
 * bob@x.com", "Ask Bob to sign in with bob@x.com"), or is the start of a longer address, is the person's word for someone else's mail and is not the account.
 */
function isTheirAccount(address: string, view: Pick<SignInWords, "said" | "kept" | "thread" | "start">): boolean {
  const wanted = address.trim().toLowerCase();
  const kept = view.kept.some((each) => each.trim().toLowerCase() === wanted);
  const written = (words: string): WordsRead | undefined => {
    const read = readWords(words);
    return read.spans.some((span) => span.address === wanted) ? read : undefined;
  };
  return (
    view.said.some((words) => {
      const read = written(words);
      return read !== undefined && ((kept && SIGN_IN_WORD.test(read.bare)) || introducedIn(read, view.start).has(wanted));
    }) ||
    (kept &&
      (view.thread ?? []).some((words) => {
        const read = written(words);
        return read !== undefined && SIGN_IN_WORD.test(read.bare);
      }))
  );
}

/**
 * The one address the run's own words name as the account to sign in as: exactly one address in all of them (two are no answer), introduced by a sentence of theirs that
 * tells Sylo to sign in, or one of their own kept emails in a sign-in message (`isTheirAccount`).
 */
export function accountNamedIn(view: Pick<SignInWords, "said" | "kept" | "start">): string | undefined {
  const said = withoutStartPage(view.said);
  const found = new Set(said.flatMap((words) => emailsIn(words)));
  const [only] = [...found];
  return found.size === 1 && only !== undefined && isTheirAccount(only, { ...view, said }) ? only : undefined;
}

/**
 * The account a `browser signin` signs in as and whether it may (R1, R2): the one it was given with `--as`, else the one their words name (`accountNamedIn`). None
 * when there is none, which is the saved login's sign-in as ever. Undefined when there is one and `namesSignInAccount` does not hold it for `page`: the call is
 * refused with or without `--as`, and no saved login is asked for.
 */
export function signInAccountFor(given: string | undefined, page: string | undefined, view: SignInWords): { readonly as: string | undefined } | undefined {
  const account = given ?? accountNamedIn(view);
  if (account === undefined) {
    return { as: undefined };
  }
  return namesSignInAccount(account, page, view) ? { as: account } : undefined;
}

/** A word of their words without the punctuation that ends a sentence or wraps an address around it. */
function trimmed(word: string): string {
  return word.replace(/^[\s"'`(<[]+|[\s"'`.,;:!?)>\]]+$/gu, "");
}
