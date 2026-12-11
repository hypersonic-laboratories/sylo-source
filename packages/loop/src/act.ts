// An act that goes out or changes something (a send, a booking, a payment, an app's action) as what it is: the action, who or what it is done to, and what it
// says, each in a canonical form. Said another way (an address with a name in front, a phone number with spaces, a date in another format, an added cc) it
// reads as the same act; said to someone else it is another. Where the forms differ but could still be one act (a chat by name and the same chat by phone
// number, a message reworded), `likeness` says "unsure", and the one who decides is a model (`SameAct`), never a list of cases.
import type { ActionDefinition } from "@sylo/cli/definition";
import { readFlags } from "@sylo/cli/flags";

/** An act in canonical form. */
export interface Act {
  /** `<namespace> <action>`. */
  readonly action: string;
  /** Who or what it is done to, one token per thing: `<group>|<kind>|<value>` (`who|email|ana@example.com`). Sorted, none twice. */
  readonly target: readonly string[];
  /** What it says: the flags that are no target, by name, in lower case with whitespace made one space. */
  readonly says: string;
}

/** How alike two acts are: one act said twice, two acts, or a pair whose forms differ in a way that could be either. */
export type Likeness = "same" | "different" | "unsure";

/**
 * Whether two acts are the same, when their canonical forms leave it open: undefined when it cannot be told. The model is asked (`act-judge.ts`),
 * since whether a reworded message to a chat is the same message is a matter of meaning.
 */
export type SameAct = (first: Act, second: Act, signal: AbortSignal) => Promise<boolean | undefined>;

/**
 * Acts that drive the person's screen or run code. Doing them again is how such a job goes on (a second click, the next line of code), so they are never
 * kept as acts to bar, whatever their gate.
 */
const REDOABLE: ReadonlySet<string> = new Set([
  "mac click",
  "mac type",
  "mac key",
  "mac scroll",
  "mac open",
  "mac menu",
  "mac do",
  "mac app-launch",
  "mac code-exec",
]);

/**
 * Actions that do one thing by another route: a mail sent from the cloud account or from the Mac's Mail, an event added to the account's calendar or to the Mac's.
 * The route is no part of what was done, so two acts of one family are compared as one action (`familyOf`): a send retried by the other route is a repeat.
 */
const FAMILY: Readonly<Record<string, string>> = {
  "mac mail-send": "mail send",
  "mac calendar-add": "calendar add",
  "mac calendar-change": "calendar change",
  "mac calendar-delete": "calendar cancel",
};

/** The action an act is compared as: its own, or the one its family is known by. */
function familyOf(action: string): string {
  return FAMILY[action] ?? action;
}

/**
 * Groups whose value names the same thing in more than one way (an app's tool by its slug or by another, an account by its name or by its address): two values
 * of one are never surely two things, so a model decides, never the forms.
 */
const SOFT: ReadonlySet<string> = new Set(["tool", "account"]);

/** The flags that say who an act is done to; a chat by name, a phone number and an address are all one group, since they name one person or chat. */
const WHO = ["to", "chat", "phone", "guest"] as const;
/** The flag that says when. */
const WHEN = ["start"] as const;
/**
 * The flags that name the thing by an identity (a session, a note, a path, an app's tool, an account): another value is another thing. Any flag that is
 * in none of these lists is part of what the act says, so an unknown flag can only make two acts less sure to be the same, never surely different.
 */
const NAMED = ["id", "request", "ref", "session", "path", "from", "app", "url", "folder", "calendar", "account", "tool", "manager"] as const;
/** Flags that change who else sees an act, not what it is: a mail with a cc is the same mail. */
const ALSO = ["cc", "bcc"] as const;

/** The most of what an act says that is kept and compared. */
const SAYS_MAX = 1_000;

/** A value as plain words: lower case, whitespace one space. */
function plain(value: unknown): string {
  return String(value).trim().replace(/\s+/gu, " ").toLowerCase();
}

/** The values a flag was given, as a list: one per item of a list flag, one per comma or semicolon of a recipient. */
function itemsOf(value: unknown, split: boolean): string[] {
  const each = Array.isArray(value) ? value : [value];
  const parts = each.flatMap((one) => (split ? String(one).split(/[;,]/u) : [String(one)]));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** The address in `Name <address>` or `mailto:address`, or the value itself. */
function bare(value: string): string {
  const angled = /<([^<>]+)>/u.exec(value);
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the value holds no angle brackets
  const inner = (angled?.[1] ?? value).trim();
  return inner.replace(/^mailto:/iu, "").trim();
}

/** One recipient: an address, a phone number (digits and a leading +), or a name. */
function whoToken(value: string): string {
  const one = bare(value);
  if (/^[^\s@]+@[^\s@]+$/u.test(one)) {
    return `who|email|${one.toLowerCase()}`;
  }
  // "+44 (0)7700 900123" writes a trunk 0 that is no part of the number
  const digits = one.replace(/\(0\)/gu, "").replace(/[\s().-]/gu, "");
  if (/^(\+|00)?\d{6,15}$/u.test(digits)) {
    return `who|phone|${digits.startsWith("00") ? `+${digits.slice(2)}` : digits}`;
  }
  return `who|name|${plain(one)}`;
}

const TWO = (n: number): string => String(n).padStart(2, "0");

/**
 * A time as the wall clock it names: `2026-11-05T19:00`, `2026-11-05 19:00` and `11/05/2026 19:00` are one time. A time in words ("tomorrow evening") that
 * the runtime cannot read stays the words it was written in, and is never taken for another time.
 */
function whenToken(value: string): string {
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/u.exec(text);
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text is no ISO date
  if (iso !== null) {
    const [, y, mo, d, h = "00", mi = "00"] = iso;
    return `when|wall|${y}-${mo}-${d}T${TWO(Number(h))}:${mi}`;
  }
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed) && /\d/u.test(text)) {
    const date = new Date(parsed);
    return `when|wall|${date.getFullYear()}-${TWO(date.getMonth() + 1)}-${TWO(date.getDate())}T${TWO(date.getHours())}:${TWO(date.getMinutes())}`;
  }
  return `when|text|${plain(text)}`;
}

/** A path or an address of a page, with the ways of writing it that change nothing taken out. */
function placeToken(name: string, value: string): string {
  const text = value.trim();
  if (/^https?:\/\//iu.test(text)) {
    try {
      const url = new URL(text);
      return `${name}|url|${url.hostname.toLowerCase()}${url.port === "" ? "" : `:${url.port}`}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
    } catch {
      // Not an address: it stays the words it was written in.
    }
  }
  const path = text
    .replace(/\/{2,}/gu, "/")
    .replace(/\/\.(?=\/|$)/gu, "")
    .replace(/(.)\/+$/u, "$1");
  return `${name}|id|${path.toLowerCase()}`;
}

/** Where one flag's values go: into what the act is done to (a token each), or into what it says. */
function place(target: Set<string>, says: string[], name: string, value: unknown): void {
  if ((ALSO as readonly string[]).includes(name)) {
    return;
  }
  if ((WHO as readonly string[]).includes(name)) {
    for (const one of itemsOf(value, true)) {
      target.add(whoToken(one));
    }
  } else if ((WHEN as readonly string[]).includes(name)) {
    for (const one of itemsOf(value, false)) {
      target.add(whenToken(one));
    }
  } else if ((NAMED as readonly string[]).includes(name)) {
    for (const one of itemsOf(value, false)) {
      target.add(placeToken(name, one));
    }
  } else {
    says.push(`${name}=${itemsOf(value, false).map(plain).join(",")}`);
  }
}

/** What a line of `definition` is done to and says, each in canonical form; undefined when the line cannot be read. `words` come after `sylo <namespace> <action>`. */
function readLine(definition: ActionDefinition, words: readonly string[]): { readonly target: string[]; readonly says: string[] } | undefined {
  const read = readFlags(definition, words);
  if (!read.ok) {
    return undefined;
  }
  const target = new Set<string>();
  const says: string[] = [];
  const tool = read.values.tool;
  if (definition.namespace === "app" && typeof tool === "string") {
    target.add(`app|id|${plain(tool.split(".")[0])}`);
  }
  // A task started is done to nothing but its ask: even the page it is pointed at (`--url`) is words of it, not another thing it is done to.
  const asked = `${definition.namespace} ${definition.action}` === STARTS_WORK;
  for (const [name, value] of Object.entries(read.values)) {
    // A flag not given, a switch left off or an empty list says nothing.
    if (value !== undefined && value !== false && value !== "" && !(Array.isArray(value) && value.length === 0)) {
      if (asked) {
        says.push(`${name}=${itemsOf(value, false).map(plain).join(",")}`);
      } else {
        place(target, says, name, value);
      }
    }
  }
  return { target: [...target].sort(), says };
}

/**
 * Presses and typing in a page or on the person's screen, and code run on their Mac: no act to bar (a job goes on by doing them again, `REDOABLE`), but each may send,
 * book or buy, as a press of a page's own Send or Book button does. Named by action alone (`pressOf`), for the record of what a task ran (`ActsMade.pressed`). A browser
 * or Mac action that changes something and is neither an act nor a press is listed with why beside the test that holds this list to the catalogue (`act.test.ts`).
 */
const PRESSES: ReadonlySet<string> = new Set([
  "browser click",
  "browser drag",
  "browser type",
  "browser fill",
  "browser select",
  "browser press",
  "browser act",
  "browser upload",
  // fills and sends a site's sign-in form
  "browser signin",
  // with --resend it sends the page's form again
  "browser reload",
  "mac click",
  "mac type",
  "mac key",
  "mac menu",
  "mac do",
  "mac code-exec",
]);

/** The action of a line of `definition` when it presses or types in a page or on the person's screen, or runs code on their Mac (`PRESSES`), as `<namespace> <action>`; undefined for any other. */
export function pressOf(definition: ActionDefinition): string | undefined {
  const action = `${definition.namespace} ${definition.action}`;
  return PRESSES.has(action) ? action : undefined;
}

/**
 * Starting a task is an act though it only writes: it sends a worker off on an ask, and a second start of the same ask is a second job doing it again (a flight
 * search run twice, a mail sent by each). A turn that earns a follow-up hands it on like a send, so the follow-up never starts the same ask again.
 */
const STARTS_WORK = "task start";

/**
 * The act a line of `definition` makes, in canonical form; undefined when the line cannot be read, when the action does not go out or change anything (a start of
 * a task is one that does: `STARTS_WORK`),
 * or when it drives the person's screen or runs code (`REDOABLE`). `words` come after `sylo <namespace> <action>`.
 */
export function actOf(definition: ActionDefinition, words: readonly string[]): Act | undefined {
  const action = `${definition.namespace} ${definition.action}`;
  if ((definition.gate !== "consequential" && action !== STARTS_WORK) || REDOABLE.has(action)) {
    return undefined;
  }
  const read = readLine(definition, words);
  return read === undefined ? undefined : { action, target: read.target, says: read.says.sort().join("\n").slice(0, SAYS_MAX) };
}

/**
 * What a line says its action is done to, in canonical form (`mail send --to ana@example.com` and `--to "Ana <ANA@example.com>" --cc me@example.com` are done
 * to the same), or undefined when the arguments say none or cannot be read. An app's action is done to the app, `slack` of `slack.post`. It is the one notion
 * of "the same thing" that the bar (`actOf`) and the repeat guard of a command still running share.
 */
export function targetOf(definition: ActionDefinition, words: readonly string[]): string | undefined {
  const read = readLine(definition, words);
  return read === undefined || read.target.length === 0 ? undefined : read.target.join(" ");
}

interface Token {
  readonly group: string;
  readonly kind: string;
  readonly value: string;
}

function tokenOf(token: string): Token {
  const [group = "", kind = "", ...rest] = token.split("|");
  return { group, kind, value: rest.join("|") };
}

/** Whether two names share a word, or one holds the other: "Ana" and "Ana Smith" may be one chat. */
function namesOverlap(first: string, second: string): boolean {
  const words = new Set(first.split(" "));
  return second.includes(first) || first.includes(second) || second.split(" ").some((word) => words.has(word));
}

/** How alike two things of one group are. */
function tokenLikeness(first: Token, second: Token): Likeness {
  if (first.kind !== second.kind) {
    // A chat by name and by number, a time in words and a time on the clock: the same thing, or two. Not for the forms to say.
    return "unsure";
  }
  if (first.value === second.value) {
    return "same";
  }
  if (first.kind === "phone") {
    // A number with a country code and the same without (a national form) may be one.
    const [short, long] = first.value.length <= second.value.length ? [first.value, second.value] : [second.value, first.value];
    // A national form writes the trunk 0 the international one leaves out (`07700900123` and `+447700900123`, `010-1234-5678` and `+82 10 1234 5678`).
    const tail = short.replace(/^\+/u, "").replace(/^0/u, "");
    return tail.length >= 7 && long.endsWith(tail) ? "unsure" : "different";
  }
  if (first.kind === "name") {
    return namesOverlap(first.value, second.value) ? "unsure" : "different";
  }
  return first.kind === "text" || SOFT.has(first.group) ? "unsure" : "different";
}

/** How alike the things two acts are done to are, group by group: two different things in any one group are two acts. */
function targetLikeness(first: readonly string[], second: readonly string[]): Likeness {
  const groups = new Set([...first, ...second].map((token) => tokenOf(token).group));
  let result: Likeness = "same";
  for (const group of groups) {
    const left = first.map(tokenOf).filter((token) => token.group === group);
    const right = second.map(tokenOf).filter((token) => token.group === group);
    if (left.length === 0 && right.length === 0) {
      continue;
    }
    if (left.length === 0 || right.length === 0) {
      // One names a place and the other none: the one that names none may be to the same place by default.
      result = "unsure";
      continue;
    }
    const pairs = left.flatMap((one) => right.map((other) => tokenLikeness(one, other)));
    if (pairs.every((pair) => pair === "different")) {
      return "different";
    }
    const matched =
      left.every((one) => right.some((other) => tokenLikeness(one, other) === "same")) &&
      right.every((other) => left.some((one) => tokenLikeness(one, other) === "same"));
    if (!matched) {
      result = "unsure";
    }
  }
  return result;
}

/**
 * Whether two acts are the same. Another action, or something else done it to, is another act. The same thing done to the same words is the same act. Anything
 * between (the same recipient and other words, a chat said by name and by number) is `unsure`: for a model to judge, not for a rule to guess.
 */
export function likeness(first: Act, second: Act): Likeness {
  if (familyOf(first.action) !== familyOf(second.action)) {
    return "different";
  }
  const to = targetLikeness(first.target, second.target);
  if (to === "different") {
    return "different";
  }
  return to === "same" && first.says === second.says ? "same" : "unsure";
}

/** An act as the run saves it. */
export function encodeAct(act: Act): string {
  return JSON.stringify([act.action, act.target, act.says]);
}

/** An act as `encodeAct` wrote it; undefined for anything else. */
export function decodeAct(text: string): Act | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.length !== 3) {
      return undefined;
    }
    const [action, target, says] = parsed as unknown[];
    if (typeof action !== "string" || typeof says !== "string" || !Array.isArray(target) || !target.every((each) => typeof each === "string")) {
      return undefined;
    }
    return { action, target: target as string[], says };
  } catch {
    return undefined;
  }
}
