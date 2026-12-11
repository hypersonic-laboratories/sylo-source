// The ops of the device-host spec (docs/specs/device-host/v1.md): what your Sylo may ask a device host to run, what each op takes, and the
// summary the person sees before one runs. Your Sylo checks a call here before sending it; the host checks it again and decides for itself.

/** What an op does: nothing, something the person can undo, something that reaches someone else, or something removed. */
export const opClasses = ["see", "change", "send", "delete"] as const;
/** The least an op's verdict can be: no floor, always Ask, or Ask when facts the host reads at the call say so (a payment, or a send or delete after outside content). */
export const floors = ["none", "ask", "dynamic"] as const;
/** Whether an op runs while the screen is locked. */
export const lockBehaviours = ["works", "refused"] as const;
/** What started the work a call belongs to, as `host_call` names it. */
export const origins = ["turn", "task", "routine", "outside", "channel"] as const;
/** The crypto objects spec's action kinds a summary maps onto, so a signed approval can later name the same object. */
export const actionKinds = ["send", "event", "delete"] as const;
/** How a `done` call that isn't `see` was allowed: the person's setting, a grant for the rest of the work, or a yes to this call. */
export const grants = ["policy", "task", "asked"] as const;
/** Every code a host answers with, in the order the spec's pipeline reports them. */
export const deviceHostCodes = [
  "unsupported",
  "invalid_args",
  "paused",
  "budget",
  "not_allowed",
  "app_missing",
  "protected_app",
  "locked",
  "outside_folders",
  "secure_field",
  "rate_limited",
  "held",
  "ask_cooldown",
  "declined",
  "ask_expired",
  "needs_permission",
  "not_found",
  "stale_ref",
  "look_first",
  "too_large",
  "exists",
  "person_active",
  "obscured",
  "failed",
  "cannot_sign",
  "not_prepared",
  "mismatch",
  "folder_access",
] as const;

export type OpClass = (typeof opClasses)[number];
export type Floor = (typeof floors)[number];
export type LockBehaviour = (typeof lockBehaviours)[number];
export type Origin = (typeof origins)[number];
export type ActionKind = (typeof actionKinds)[number];
export type Grant = (typeof grants)[number];
export type DeviceHostCode = (typeof deviceHostCodes)[number];
/** The command codes a device-host code becomes in the error the model reads (the commands spec). */
export type HostCommandCode =
  | "internal_error"
  | "not_allowed"
  | "declined"
  | "needs_permission"
  | "not_found"
  | "unavailable"
  | "limit_reached"
  | "interrupted";

/** The most code points all of a call's texts hold together, list items included: what `host_call` leaves room for. */
export const MAX_ARGS_TEXT = 24_000;
/** The longest result text, in code points. */
export const MAX_RESULT_TEXT = 20_000;
/** The time a call gets on top of its op's base budget for the person to answer an Ask, by origin; unattended work is never asked. */
export const ASK_ALLOWANCE_MS: Readonly<Record<Origin, number>> = { turn: 120_000, task: 600_000, routine: 0, outside: 0, channel: 0 };
/** The most a `host_call` frame carries as a budget (the client protocol's rule 82): a long op's base budget and an Ask allowance never sum past it. */
export const MAX_CALL_BUDGET_MS = 780_000;

/** An argument's value once checked: a text, a safe integer, `true`, or a list of texts. */
export type ArgValue = string | number | boolean | readonly string[];

export interface OpTraits {
  readonly class: OpClass;
  readonly floor: Floor;
  readonly locked: LockBehaviour;
  /** The op's base budget: how long it may run, before any Ask allowance. */
  readonly budgetMs: number;
  /**
   * The op is the person's own word and no model's, a routine's or a companion's: your Sylo makes a call to it only for work that is a frame the person
   * sent from a full device (`Work.person` in the loop's `Hosts`), and the host refuses it to any origin but `turn` (rule 114). Absent for every other op.
   */
  readonly personOnly?: true;
}

export interface SummaryField {
  readonly name: string;
  readonly value: ArgValue;
}

/** What the Ask shows for a call, built only from its arguments, with the action kind a send, an event or a delete maps onto. */
export interface Summary {
  readonly kind: ActionKind | null;
  readonly fields: readonly SummaryField[];
}

export type Refused = { readonly ok: false; readonly code: "unsupported" | "invalid_args" };
export type Checked = { readonly ok: true } | Refused;
export type Summarized = { readonly ok: true; readonly summary: Summary } | Refused;

/** Where one summary field comes from: the first of `from` the arguments hold, as a list of one when `list`, or a fixed name. */
export interface SummarySource {
  readonly name: string;
  readonly from?: readonly string[];
  readonly list?: true;
  readonly value?: string;
}

interface Arg {
  readonly required: boolean;
  readonly accepts: (value: unknown) => boolean;
}

interface OpDefinition extends OpTraits {
  readonly args: Readonly<Record<string, Arg>>;
  /** A rule across members, such as exactly one of two. */
  readonly rule?: (args: ReadonlyMap<string, unknown>) => boolean;
  readonly kind?: ActionKind;
  /** Only for ops whose summary renames or wraps an argument; any other summary is the arguments, in table order. */
  readonly summary?: readonly SummarySource[];
}

/** One op as the spec's tables give it: its traits, its arguments by name in table order, and where each summary field comes from. */
export interface OpEntry extends OpTraits {
  readonly args: readonly string[];
  readonly required: readonly string[];
  readonly kind: ActionKind | null;
  readonly summary: readonly SummarySource[];
}

// Arguments are typed text from the model: no control character but tab and line feed in a text, none at all in a line, none of the explicit
// bidirectional controls, and none of the marks that show nothing (zero-width and word-joining marks, the byte order mark, the Mongolian vowel
// separator, the tag block, the fillers and the variation selectors, except the emoji one straight after a character it can change), which
// could make the Ask read differently from what runs.
const LINE_REFUSED =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: the class lists the marks that show nothing, combining ones included, because they are refused
  /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069\u180b-\u180f\u200b\u200e\u200f\u2060-\u206f\ufeff\u00ad\u061c\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}\ufe00-\ufe0d]|\u034f|(?<![#*0-9\u00a9-\ufdff\ufe10-\u{10ffff}])[\ufe0e\ufe0f]/u;
const TEXT_REFUSED =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: as above
  /(?![\t\n])[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069\u180b-\u180f\u200b\u200e\u200f\u2060-\u206f\ufeff\u00ad\u061c\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}\ufe00-\ufe0d]|\u034f|(?<![#*0-9\u00a9-\ufdff\ufe10-\u{10ffff}])[\ufe0e\ufe0f]/u;
const TEXT_REFUSED_ALL = new RegExp(TEXT_REFUSED.source, "gu");
const ID = /^[\x21-\x7e]{1,254}$/;
const REF = /^e[1-9][0-9]{0,3}$/;
const PHONE = /^\+[1-9][0-9]{6,14}$/;
const ADDRESS = /^([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)$/;
const URL_FORM = /^https:\/\/([A-Za-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?(?:[/?#][\x21-\x7e]*)?$/;
const RUN = /^r[0-9a-f]{16}$/;
// A permission request the host named: 16 random bytes in base64url, 22 characters.
const REQUEST = /^[A-Za-z0-9_-]{22}$/;
// A model as a plain name (rule 67; the form widened in 1.35, rule 115, to what Claude Code lists): the three tokens `claude` takes are plain names too; which names a program takes is the host's to say.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._\-/:[\]]{0,63}$/;
// The key that makes a `code_run` retry safe (rule 73).
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// `code_attach` (device-host change `host-attachments`): an attachment's id as the device made it, and one part of its bytes in base64url.
const ATTACH = /^[A-Za-z0-9_-]{1,64}$/;
const BLOB = /^[A-Za-z0-9_-]{1,19000}$/;
// A part that may be wide (device-host change `host-attach-wide`): up to 87382 characters, which `attachShape` holds to the width the call names.
const WIDE_BLOB = /^[A-Za-z0-9_-]{1,87382}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BREW_NAME = /^[a-z0-9][a-z0-9@+._-]{0,63}$/;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,63}$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const TIME = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([01][0-9]|2[0-3]):[0-5][0-9]$/;
const MODIFIERS: ReadonlySet<string> = new Set(["ctrl", "opt", "shift", "cmd"]);
const NAMED_KEYS = [
  "return",
  "enter",
  "tab",
  "space",
  "escape",
  "delete",
  "forward-delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "page-up",
  "page-down",
];
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `f${index + 1}`);
const LETTERS_AND_DIGITS = Array.from({ length: 36 }, (_, index) => index.toString(36));
const PUNCTUATION = ["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/"];
const KEYS: ReadonlySet<string> = new Set([...NAMED_KEYS, ...FUNCTION_KEYS, ...LETTERS_AND_DIGITS, ...PUNCTUATION]);
const MAX_KEYS = 40;
const MAX_PATH = 1024;
const MAX_URL = 2048;
const MAX_ADDRESSES = 10;

const codePoints = (value: string): number => [...value].length;

const line =
  (max: number) =>
  (value: unknown): value is string =>
    typeof value === "string" && value.isWellFormed() && value !== "" && codePoints(value) <= max && !LINE_REFUSED.test(value);

const text =
  (max: number) =>
  (value: unknown): boolean =>
    typeof value === "string" && value.isWellFormed() && value !== "" && codePoints(value) <= max && !TEXT_REFUSED.test(value);

/**
 * Words made fit for a `text` argument of `max` code points: what the grammar above refuses is left out (a tab and a line break stay; a carriage return,
 * every other control and the marks that show nothing go), a lone surrogate becomes U+FFFD, and the rest is cut to `max`. `empty` stands in when nothing
 * is left, since an argument is never empty. The one way words that came from a page, a file or a tool reach an op's `text` (the host refuses the rest).
 */
export function fitText(words: string, max: number, empty: string): string {
  // Taking a mark out can leave a selector with no character before it, which the grammar refuses: once more, then it holds.
  const once = words.toWellFormed().replace(TEXT_REFUSED_ALL, "").replace(TEXT_REFUSED_ALL, "");
  const kept = [...once].slice(0, max).join("");
  return kept.trim() === "" ? empty : kept;
}

// The bytes a string takes as UTF-8, counted by code point (the host's tables run where no `TextEncoder` is declared).
function utf8Bytes(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    bytes += 1 + Number(point >= 0x80) + Number(point >= 0x800) + Number(point >= 0x10000);
  }
  return bytes;
}

// A bare file name for `code_file_find` (rule 125): 1 to 255 bytes, no `/` or `\`, nothing the grammar of a line refuses, and no first `.`, so never `.`, `..` or a hidden name.
const fileName = (value: unknown): boolean =>
  typeof value === "string" && value.isWellFormed() && utf8Bytes(value) <= 255 && !value.startsWith(".") && !/[/\\]/.test(value) && line(255)(value);

const integer =
  (min: number, max: number) =>
  (value: unknown): boolean =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

const token =
  (...values: readonly string[]) =>
  (value: unknown): boolean =>
    typeof value === "string" && values.includes(value);

const id = (value: unknown): boolean => typeof value === "string" && ID.test(value);
const ref = (value: unknown): boolean => typeof value === "string" && REF.test(value);
// A coding run the host named, and a session of the coding program: neither can name a path.
const run = (value: unknown): boolean => typeof value === "string" && RUN.test(value);
const session = (value: unknown): boolean => typeof value === "string" && SESSION.test(value);
const request = (value: unknown): boolean => typeof value === "string" && REQUEST.test(value);
const task = (value: unknown): boolean => typeof value === "string" && TASK.test(value);
const modelName = (value: unknown): boolean => typeof value === "string" && MODEL_NAME.test(value);
const idempotencyKey = (value: unknown): boolean => typeof value === "string" && IDEMPOTENCY_KEY.test(value);
const attach = (value: unknown): boolean => typeof value === "string" && ATTACH.test(value);
const blob = (value: unknown): boolean => typeof value === "string" && BLOB.test(value);
const wideBlob = (value: unknown): boolean => typeof value === "string" && WIDE_BLOB.test(value);
// 1 to 8 attachment ids joined by `,`, none twice.
const attached = (value: unknown): boolean => {
  if (typeof value !== "string") {
    return false;
  }
  const ids = value.split(",");
  return ids.length >= 1 && ids.length <= MAX_ATTACHED && ids.every(attach) && new Set(ids).size === ids.length;
};
// A package name for Homebrew or npm: no version, tag, URL or path can be written in either, so the Ask names a package and nothing else.
const brewName = (value: unknown): boolean => typeof value === "string" && BREW_NAME.test(value) && !value.includes("..");
// A name npm reads as a file (a tarball) is no registry package.
const npmName = (value: unknown): boolean => typeof value === "string" && NPM_NAME.test(value) && !value.includes("..") && !/\.(?:tgz|tar|gz)$/.test(value);
const packageName = (value: unknown): boolean => brewName(value) || npmName(value);
const flag = (value: unknown): boolean => value === true;
const phone = (value: unknown): boolean => typeof value === "string" && PHONE.test(value);
const address = (value: unknown): boolean => typeof value === "string" && value.length <= 254 && ADDRESS.test(value);
const recipient = (value: unknown): boolean => phone(value) || address(value);
const addresses = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 1 && value.length <= MAX_ADDRESSES && value.every(address) && new Set(value).size === value.length;

function daysIn(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isDate(value: unknown): boolean {
  const match = typeof value === "string" ? DATE.exec(value) : null;
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
}

function isTime(value: unknown): boolean {
  const match = typeof value === "string" ? TIME.exec(value) : null;
  return match !== null && isDate(match[1]);
}

// `~`, `~/a/b` or `/a/b`: no empty, `.` or `..` segment, so a path names one place before the host resolves links.
function isPath(value: unknown): boolean {
  if (!line(MAX_PATH)(value)) {
    return false;
  }
  if (value === "~") {
    return true;
  }
  const home = value.startsWith("~/");
  const segments = value.slice(home ? 2 : 1).split("/");
  return (home || value.startsWith("/")) && segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function isUrl(value: unknown): boolean {
  const match = typeof value === "string" && value.length <= MAX_URL ? URL_FORM.exec(value) : null;
  const [host, port] = [match?.[1], match?.[2]];
  return (host?.split(".").every((label) => LABEL.test(label)) ?? false) && (port === undefined || Number(port) <= 65_535);
}

// Modifiers, each at most once and in any order, then one key: `cmd+shift+z`, `return`, `f5`.
function isKeys(value: unknown): boolean {
  if (typeof value !== "string" || value.length > MAX_KEYS) {
    return false;
  }
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  return KEYS.has(key) && parts.every((part) => MODIFIERS.has(part)) && new Set(parts).size === parts.length;
}

// Two to six menu titles joined by ` > `, such as `File > New Note`.
function isMenuPath(value: unknown): boolean {
  if (!line(200)(value)) {
    return false;
  }
  const items = value.split(" > ");
  return items.length >= 2 && items.length <= 6 && items.every((item) => item !== "" && !item.startsWith(" ") && !item.endsWith(" "));
}

const required = (accepts: (value: unknown) => boolean): Arg => ({ required: true, accepts });
const optional = (accepts: (value: unknown) => boolean): Arg => ({ required: false, accepts });
const exactlyOne =
  (...names: readonly string[]) =>
  (args: ReadonlyMap<string, unknown>): boolean =>
    names.filter((name) => args.has(name)).length === 1;

/**
 * When any of `names` is present, the call holds that one and one other member (the op's required one), and nothing else but a `task`, which reads one
 * task's lines and never goes with `at`.
 */
const alone =
  (...names: readonly string[]) =>
  (args: ReadonlyMap<string, unknown>): boolean =>
    !names.some((name) => args.has(name)) || ([...args.keys()].filter((name) => name !== "task").length === 2 && !(args.has("at") && args.has("task")));

/** A `check` is a question about a `key`: it never goes without one (device-host change `host-send-once`). */
const checkNeedsKey = (args: ReadonlyMap<string, unknown>): boolean => !args.has("check") || args.has("key");
// `allow` only with `key`, `person` and `confirmed`, never with `check` or `attached`; `confirmed` only with `allow`.
const checkTypedWords = (args: ReadonlyMap<string, unknown>): boolean =>
  checkNeedsKey(args) &&
  (!args.has("allow") || (args.has("key") && args.has("person") && args.has("confirmed") && !args.has("check") && !args.has("attached"))) &&
  (!args.has("confirmed") || args.has("allow"));

/**
 * `code_session_attach` (change `host-attach-window`): a part names its folder, kind, name, part, parts, total and data; `drop` (only ever `true`) is the removal of the
 * attachment and names its folder alone (the host binds the id to it).
 */
const PART_MEMBERS = ["kind", "name", "part", "parts", "total", "data"] as const;
/** The bytes in every part but the last (change `host-attach-wide`): 14250 when `each` is absent, or the 65536 a host that lists `code_attach_wide` takes. */
export const ATTACH_PART_BYTES = 14_250;
export const ATTACH_WIDE_PART_BYTES = 65_536;
const attachShape = (args: ReadonlyMap<string, unknown>): boolean => {
  const each = args.has("each") ? args.get("each") : ATTACH_PART_BYTES;
  const chars = new Map<unknown, number>([
    [ATTACH_PART_BYTES, 19_000],
    [ATTACH_WIDE_PART_BYTES, 87_382],
  ]).get(each);
  const data = args.get("data");
  return (
    args.has("folder") &&
    chars !== undefined &&
    (typeof data !== "string" || data.length <= chars) &&
    (args.has("drop") ? !args.has("each") && PART_MEMBERS.every((name) => !args.has(name)) : PART_MEMBERS.every((name) => args.has(name)))
  );
};

// The name must be a package of the manager beside it: the two are one thing.
const packageOfManager = (args: ReadonlyMap<string, unknown>): boolean => (args.get("manager") === "npm" ? npmName : brewName)(args.get("name"));

/** `files_read_bytes` (device-host rule 97): the bytes in each part, the most a file holds, and so the most parts. */
export const FILE_PART_BYTES = 14_250;
export const MAX_FILE_BYTES = 67_108_864;
export const MAX_FILE_BYTES_PARTS = Math.ceil(MAX_FILE_BYTES / FILE_PART_BYTES);
/** `code_file_read` (device-host rule 116): the same parts, and a file at most this long, so a preview is at most this many parts. */
export const MAX_CODE_FILE_BYTES = 4_194_304;
export const MAX_CODE_FILE_PARTS = Math.ceil(MAX_CODE_FILE_BYTES / FILE_PART_BYTES);
/** `code_session_picture` (device-host change `host-transcript-pictures`): the highest raw line number of a transcript it names (as `code_events` `before`), and the most pictures of one line. */
export const MAX_CODE_PICTURE_LINE = 1_000_000;
export const MAX_CODE_PICTURES_OF_LINE = 12;
/**
 * `code_attach` (device-host change `host-attachments`): a picture or file goes to a run in parts of `FILE_PART_BYTES` bytes, held in the host's memory (never a file)
 * until the `code_send` that names it in `attached`. The most bytes of one attachment (at most `MAX_ATTACH_PARTS` parts), of each kind, and of a message.
 */
export const MAX_ATTACHED = 8;
/** What a host took before it listed `code_attach_eight` (device-host change `host-attach-eight`): the most attachments your Sylo hands to a host that does not list it. */
export const MAX_ATTACHED_BEFORE_EIGHT = 4;
export const MAX_ATTACH_BYTES = 4_194_304;
export const MAX_ATTACH_PARTS = Math.ceil(MAX_ATTACH_BYTES / FILE_PART_BYTES);
export const ATTACH_KIND_BYTES = Object.freeze({ image: 2_097_152, pdf: 4_194_304, text: 1_048_576 });
export const MAX_ATTACH_MESSAGE_BYTES = 8_388_608;

const APP = required(line(64));
const MANAGER = required(token("brew", "brew-cask", "npm"));
const QUERY = required(line(200));
const BROWSER = optional(token("safari", "chrome"));
const MAIL = { to: required(addresses), cc: optional(addresses), subject: required(line(200)), body: required(text(20_000)) };

const OPS: Readonly<Record<string, OpDefinition>> = {
  status: { class: "see", floor: "none", locked: "works", budgetMs: 10_000, args: {} },
  look: { class: "see", floor: "none", locked: "refused", budgetMs: 15_000, args: { app: APP, find: optional(line(100)), ocr: optional(flag) } },
  click: {
    class: "change",
    floor: "dynamic",
    locked: "refused",
    budgetMs: 15_000,
    args: {
      app: APP,
      ref: optional(ref),
      x: optional(integer(0, 32_767)),
      y: optional(integer(0, 32_767)),
      double: optional(flag),
      right: optional(flag),
    },
    rule: (args) => (args.has("ref") ? !args.has("x") && !args.has("y") : args.has("x") && args.has("y")),
  },
  type: { class: "change", floor: "none", locked: "refused", budgetMs: 15_000, args: { app: APP, text: required(line(4000)), ref: optional(ref) } },
  key: { class: "change", floor: "dynamic", locked: "refused", budgetMs: 10_000, args: { app: APP, keys: required(isKeys), times: optional(integer(1, 20)) } },
  scroll: {
    class: "change",
    floor: "none",
    locked: "refused",
    budgetMs: 10_000,
    args: { app: APP, direction: required(token("up", "down", "left", "right")), amount: optional(integer(1, 50)), ref: optional(ref) },
  },
  open: {
    class: "change",
    floor: "none",
    locked: "refused",
    budgetMs: 15_000,
    args: { app: optional(line(64)), url: optional(isUrl) },
    rule: exactlyOne("app", "url"),
  },
  menu: { class: "change", floor: "dynamic", locked: "refused", budgetMs: 10_000, args: { app: APP, path: required(isMenuPath) } },
  notes_search: { class: "see", floor: "none", locked: "works", budgetMs: 30_000, args: { query: QUERY, limit: required(integer(1, 50)) } },
  notes_read: { class: "see", floor: "none", locked: "works", budgetMs: 30_000, args: { id: required(id) } },
  notes_add: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { title: required(line(200)), text: required(text(20_000)), folder: optional(line(100)) },
  },
  notes_append: { class: "change", floor: "none", locked: "works", budgetMs: 30_000, args: { id: required(id), text: required(text(20_000)) } },
  notes_delete: {
    class: "delete",
    floor: "dynamic",
    locked: "works",
    budgetMs: 30_000,
    args: { id: required(id) },
    kind: "delete",
    summary: [
      { name: "what", value: "note" },
      { name: "items", from: ["id"], list: true },
    ],
  },
  calendar_list: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { from: required(isDate), days: required(integer(1, 31)), calendar: optional(line(100)) },
  },
  calendar_add: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: {
      title: required(line(200)),
      start: required((value) => isDate(value) || isTime(value)),
      minutes: optional(integer(1, 10_080)),
      "all-day": optional(flag),
      place: optional(line(200)),
      note: optional(text(4000)),
      calendar: optional(line(100)),
    },
    // An all-day event starts on a date; any other starts at a date and time.
    rule: (args) => (args.has("all-day") ? !args.has("minutes") && isDate(args.get("start")) : args.has("minutes") && isTime(args.get("start"))),
    kind: "event",
  },
  calendar_change: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: {
      id: required(id),
      title: optional(line(200)),
      start: optional(isTime),
      minutes: optional(integer(1, 10_080)),
      place: optional(line(200)),
      note: optional(text(4000)),
    },
    // The event's id and at least one change.
    rule: (args) => args.size > 1,
    kind: "event",
    summary: [{ name: "target", from: ["id"] }, ...["title", "start", "minutes", "place", "note"].map((name) => ({ name, from: [name] }))],
  },
  calendar_delete: {
    class: "delete",
    floor: "dynamic",
    locked: "works",
    budgetMs: 30_000,
    args: { id: required(id) },
    kind: "delete",
    summary: [
      { name: "what", value: "event" },
      { name: "items", from: ["id"], list: true },
    ],
  },
  mail_search: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 60_000,
    args: { query: QUERY, mailbox: required(token("inbox", "sent", "drafts", "all")), days: required(integer(1, 365)), limit: required(integer(1, 50)) },
  },
  mail_read: { class: "see", floor: "none", locked: "works", budgetMs: 30_000, args: { id: required(id) } },
  mail_draft: { class: "change", floor: "none", locked: "works", budgetMs: 30_000, args: MAIL },
  mail_send: {
    class: "send",
    floor: "dynamic",
    locked: "works",
    budgetMs: 30_000,
    args: MAIL,
    kind: "send",
    summary: [
      { name: "to", from: ["to"] },
      { name: "cc", from: ["cc"] },
      { name: "subject", from: ["subject"] },
      { name: "text", from: ["body"] },
    ],
  },
  messages_chats: { class: "see", floor: "none", locked: "works", budgetMs: 30_000, args: { limit: required(integer(1, 50)) } },
  messages_read: { class: "see", floor: "none", locked: "works", budgetMs: 30_000, args: { chat: required(id), limit: required(integer(1, 100)) } },
  messages_open: { class: "change", floor: "none", locked: "refused", budgetMs: 15_000, args: { chat: required(id) } },
  messages_send: {
    class: "send",
    floor: "dynamic",
    locked: "works",
    budgetMs: 30_000,
    args: { to: required(recipient), text: required(text(4000)) },
    kind: "send",
    summary: [
      { name: "to", from: ["to"], list: true },
      { name: "text", from: ["text"] },
    ],
  },
  contacts_find: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: { name: required(line(100)) } },
  contacts_export: { class: "see", floor: "none", locked: "works", budgetMs: 60_000, args: {} },
  whatsapp_open: {
    class: "change",
    floor: "none",
    locked: "refused",
    budgetMs: 20_000,
    args: { chat: optional(line(100)), phone: optional(phone) },
    rule: exactlyOne("chat", "phone"),
  },
  whatsapp_send: {
    class: "send",
    floor: "dynamic",
    locked: "refused",
    budgetMs: 30_000,
    args: { chat: optional(line(100)), phone: optional(phone), text: required(text(4000)) },
    rule: exactlyOne("chat", "phone"),
    kind: "send",
    summary: [
      { name: "to", from: ["chat", "phone"], list: true },
      { name: "text", from: ["text"] },
    ],
  },
  files_list: { class: "see", floor: "none", locked: "works", budgetMs: 10_000, args: { folder: optional(isPath), limit: required(integer(1, 200)) } },
  files_find: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: { query: QUERY, folder: optional(isPath) } },
  files_read: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: { path: required(isPath) } },
  files_read_bytes: {
    class: "see",
    floor: "dynamic",
    locked: "works",
    budgetMs: 20_000,
    args: { path: required(isPath), part: required(integer(1, MAX_FILE_BYTES_PARTS)), ask: optional(flag), to: optional(line(253)), folders: optional(flag) },
    // The Ask is the first part's alone: a later part asks nothing, and the host holds the file it judged at part 1 (rule 97).
    rule: (args) => !args.has("ask") || args.get("part") === 1,
  },
  files_write: {
    class: "change",
    floor: "dynamic",
    locked: "works",
    budgetMs: 15_000,
    args: { path: required(isPath), text: required(text(20_000)), replace: optional(flag) },
  },
  files_move: {
    class: "change",
    floor: "dynamic",
    locked: "works",
    budgetMs: 15_000,
    args: { from: required(isPath), to: required(isPath) },
    rule: (args) => args.get("from") !== args.get("to"),
  },
  files_folder: { class: "change", floor: "none", locked: "works", budgetMs: 10_000, args: { path: required(isPath) } },
  files_trash: {
    class: "delete",
    floor: "dynamic",
    locked: "works",
    budgetMs: 15_000,
    args: { path: required(isPath) },
    kind: "delete",
    summary: [
      { name: "what", value: "file" },
      { name: "items", from: ["path"], list: true },
    ],
  },
  obsidian_vaults: { class: "see", floor: "none", locked: "works", budgetMs: 10_000, args: {} },
  obsidian_search: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { query: QUERY, folder: required(isPath), limit: required(integer(1, 50)) },
  },
  obsidian_read: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: { path: required(isPath) } },
  obsidian_write: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    args: { path: required(isPath), text: required(text(20_000)), append: optional(flag) },
  },
  tabs_list: { class: "see", floor: "none", locked: "works", budgetMs: 15_000, args: { browser: BROWSER } },
  tabs_read: { class: "see", floor: "none", locked: "refused", budgetMs: 20_000, args: { tab: optional(id) } },
  tabs_open: { class: "change", floor: "none", locked: "works", budgetMs: 15_000, args: { url: required(isUrl), browser: BROWSER } },
  tabs_show: { class: "change", floor: "none", locked: "works", budgetMs: 10_000, args: { tab: required(id) } },
  tabs_close: { class: "change", floor: "none", locked: "works", budgetMs: 10_000, args: { tab: required(id) } },
  code_status: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: {} },
  code_start: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { folder: required(isPath), text: required(text(12_000)), mode: optional(token("default", "acceptEdits")), resume: optional(session) },
  },
  code_events: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 45_000,
    args: {
      run: required(run),
      after: optional(integer(0, 1_000_000)),
      wait: optional(integer(0, 30)),
      task: optional(task),
      before: optional(integer(1, 1_000_000)),
    },
  },
  code_stop: { class: "change", floor: "none", locked: "works", budgetMs: 10_000, args: { run: required(run) } },
  app_launch: { class: "change", floor: "none", locked: "refused", budgetMs: 15_000, args: { app: APP } },
  software_check: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { manager: MANAGER, name: required(packageName) },
    rule: packageOfManager,
  },
  software_install: {
    class: "change",
    floor: "ask",
    locked: "refused",
    budgetMs: 900_000,
    args: { manager: MANAGER, name: required(packageName) },
    rule: packageOfManager,
  },
  software_install_file: { class: "change", floor: "ask", locked: "refused", budgetMs: 600_000, args: { path: required(isPath) } },
  // Appended, not placed where the spec's table has them: a hibernated socket keeps a host's ops as their positions in this table, so the
  // position of an op already here must not move.
  code_run: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: {
      folder: required(isPath),
      text: required(text(12_000)),
      // `bypassPermissions` (rule 43): the program asks nothing. Claude Code's alone, from a device's own start; the host refuses it with `codex`.
      mode: optional(token("default", "acceptEdits", "bypassPermissions")),
      program: optional(token("claude", "codex")),
      model: optional(modelName),
      resume: optional(session),
      key: optional(idempotencyKey),
      // From change `host-session-attach`: the pictures and files `code_session_attach` held for this start's `key`, given to the program with the first words.
      attached: optional(attached),
      // From change `host-sessions-are-claudes`: the id a device made for the new session (a lowercase UUID), handed to the program as `--session-id`; refused `invalid_args`, detail
      // `session`, when a transcript or a run already names it. A host lists `code_session_first` exactly when it takes it.
      session: optional(session),
      // From change `start-words-key`: the key the person's own first words are written under (the digest of the request, as a send's key is), last and optional; the host puts the
      // words in its once-ledger under it. Only a device's own start carries it.
      "words-key": optional(idempotencyKey),
    },
    // the mode that asks nothing is Claude Code's alone: Codex with it is no call; the files of a start are held under its key, so `attached` needs the `key`
    rule: (args) => !(args.get("mode") === "bypassPermissions" && args.get("program") === "codex") && (!args.has("attached") || args.has("key")),
  },
  code_send: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    // `mode` and `model` (from 1.46, rule 117) are applied to the running program before the words; `bypassPermissions` is no mode of this op.
    args: {
      run: required(run),
      folder: required(isPath),
      text: required(text(12_000)),
      mode: optional(token("default", "acceptEdits")),
      model: optional(modelName),
      // From change `host-attachments`: the pictures and files `code_attach` held for this run, put before the words in the message.
      attached: optional(attached),
      // From change `host-send-once` (op `code_session_once`): the words are written once for the `key`, and a `check` under a key only looks, it never writes.
      key: optional(idempotencyKey),
      check: optional(flag),
    },
    rule: checkNeedsKey,
  },
  code_interrupt: { class: "change", floor: "none", locked: "works", budgetMs: 15_000, args: { run: required(run) } },
  code_answer: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 10_000,
    args: { run: required(run), request: required(request), answer: required(token("allow", "deny")) },
  },
  code_sessions: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 20_000,
    // `words` (change code-sessions-typed-words): a live session known to take only the words the person types says so in its line.
    args: { folder: optional(isPath), limit: required(integer(1, 50)), words: optional(flag) },
  },
  code_session_read: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 45_000,
    args: {
      session: required(session),
      after: optional(integer(0, 1_000_000)),
      wait: optional(integer(0, 30)),
      at: optional(integer(1, 10_000_000)),
      // Each stands alone with the session (rules 63 and 113): around a line, the newest page, and the page above a line.
      last: optional(flag),
      before: optional(integer(1, 1_000_000)),
      // From 1.53 (rules 45 and 63): one background task's own lines, read as the session's are; never with `at`.
      task: optional(task),
    },
    rule: alone("at", "last", "before"),
  },
  code_session_send: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    args: {
      session: required(session),
      folder: required(isPath),
      text: required(text(12_000)),
      // From change `host-session-attach`: the pictures and files `code_session_attach` held for this session, written inside the session's own working folder (under `.sylo-attachments`) and named after the words.
      attached: optional(attached),
      // From change `host-send-once`: as for `code_send`.
      key: optional(idempotencyKey),
      check: optional(flag),
      // From change `host-send-asked` (rule 64): your Sylo says the person's own turn asked for these words to go to this session. Last and optional.
      asked: optional(flag),
    },
    rule: checkNeedsKey,
  },
  // Appended after the coding ops for the same reason (device-host rules 100 to 105). The one op that runs a program the call wrote: with no
  // `changes` it runs under the system's sandbox, which refuses every write and the network, and no prompt stands in front of it; with
  // `changes` the program is free, and the edge holds that one when the work is not the person's own words (rule 100).
  code_exec: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 150_000,
    args: {
      language: required(token("shell", "python")),
      code: required(text(12_000)),
      folder: optional(isPath),
      seconds: optional(integer(1, 3600)),
      changes: optional(flag),
    },
  },
  // Appended last for the same reason (device-host rule 56, item 5). Your Sylo's answer to a command the model of a run wrote with the `sylo` tool:
  // the host hands the words to the helper that waits on them and runs nothing of them, so the op needs no folder and asks nothing.
  code_command_result: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 10_000,
    args: { run: optional(run), session: optional(session), call: required(request), text: required(text(20_000)) },
    rule: exactlyOne("run", "session"),
  },
  // Appended last for the same reason (device-host rule 113): a search of the person's own Claude Code sessions, in the folders they chose.
  code_search: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: { query: required(line(200)), folder: optional(isPath), from: optional(isDate), to: optional(isDate), limit: optional(integer(1, 20)) },
  },
  // Appended after the coding ops (device-host rule 116): one part of a file inside the folders a run or a session works in, for a preview on the person's device.
  code_file_read: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 20_000,
    args: { run: optional(run), session: optional(session), path: required(isPath), part: required(integer(1, MAX_CODE_FILE_PARTS)) },
    rule: exactlyOne("run", "session"),
  },
  // Appended for the same reason (device-host rule 115): the models the person's own program offers, asked of it once and kept ten minutes.
  code_models: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: {} },
  // Appended after `code_models` (device-host rule 114): Sylo in the person's own Claude Code, looked at, set up, taken out, or the program's sign-in opened.
  // It takes no folder and no setting: it works in the program's own configuration through the program's own commands (rule 106).
  code_setup: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 180_000,
    personOnly: true,
    args: { do: required(token("look", "enable", "disable", "sign_in")) },
  },
  // Appended last for the same reason (device-host rule 117): the folders a new session can start in, read from the sessions the host lists and the folders the person chose.
  code_folders: { class: "see", floor: "none", locked: "works", budgetMs: 20_000, args: {} },
  // Appended last (change `host-attachments`): one part of a picture or file for the next `code_send` of the run, held in the host's memory in the run's folder's name.
  code_attach: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    args: {
      run: required(run),
      folder: required(isPath),
      attach: required(attach),
      kind: required(token("image", "pdf", "text")),
      name: required(line(120)),
      part: required(integer(1, MAX_ATTACH_PARTS)),
      parts: required(integer(1, MAX_ATTACH_PARTS)),
      total: required(integer(1, MAX_ATTACH_BYTES)),
      data: required(blob),
    },
  },
  // Appended after `code_attach` (device-host change `host-follow`, rules 63 and 65): asks the host to tell, with `grew`, when a session's transcript grows.
  // A read in everything but its answer: a `see` in the session's folder, with no Ask.
  code_session_follow: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    args: { session: required(session) },
  },
  // Appended after `code_session_follow` (device-host change `host-person-typed-words`, rule 64): the person's own words from their own device for a
  // session, the arguments and the send of `code_session_send` except that the session need not be one that asks before it acts. Your Sylo places it for a
  // device's own frame alone (`personOnly`), so it is the person at their session and no model, routine or companion.
  code_session_type: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    personOnly: true,
    // From change `host-session-attach`: as for `code_session_send`, so the person's own typed words may carry their pictures and files.
    // From change `host-send-once`: as for `code_send`.
    args: {
      session: required(session),
      folder: required(isPath),
      text: required(text(12_000)),
      attached: optional(attached),
      key: optional(idempotencyKey),
      check: optional(flag),
      // From change `host-words-by-person`: the words are the person's own, typed on their device, so a transcript that comes back with them draws them as theirs.
      // Your Sylo sets it from the device frame alone and strips any a device sends. Last and optional.
      person: optional(flag),
      // From change `host-sessions-are-claudes`: Allow, which writes the program's `crossSessionInbound: "accept"` before delivering under the same key. Last and optional.
      allow: optional(flag),
      confirmed: optional(token("passkey")),
    },
    rule: checkTypedWords,
  },
  // Appended after `code_session_type` (device-host change `host-session-attach`): one part of a picture or file for the next `code_session_send` to a session of
  // the person's own (`session`), or for the `code_run` that starts a session (`key`, the start's own), held in the host's memory in that one's name.
  code_session_attach: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    // The person's own word like `code_session_type`, whose `attached` it feeds: `Hosts` places it for a device's own frame alone, so no other path passes files off as theirs.
    personOnly: true,
    args: {
      session: optional(session),
      key: optional(idempotencyKey),
      // From change `host-attach-window`: with `drop` true the one attachment `attach` is freed (a removed chip) and only its `folder` goes with it. Last and optional.
      folder: optional(isPath),
      attach: required(attach),
      kind: optional(token("image", "pdf", "text")),
      name: optional(line(120)),
      part: optional(integer(1, MAX_ATTACH_PARTS)),
      parts: optional(integer(1, MAX_ATTACH_PARTS)),
      total: optional(integer(1, MAX_ATTACH_BYTES)),
      data: optional(wideBlob),
      drop: optional(flag),
      // Appended after `drop` (change `host-attach-wide`): the bytes in every part but the last, 14250 (absent) or 65536.
      each: optional(integer(ATTACH_PART_BYTES, ATTACH_WIDE_PART_BYTES)),
    },
    rule: (args) => exactlyOne("session", "key")(args) && attachShape(args),
  },
  // Appended after `code_session_attach` (device-host change `host-fork-session`, rules 43 and 109): a session of the person's own, running or ended, carried on as a
  // run of its own (a fork) in the folder the session works in, on the model and in the mode the call names. A start as `code_run` is, with the session named as
  // `session`; a running session is copied only when it passes the rule a send needs. Claude Code's alone, so it names no program.
  code_session_fork: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: {
      session: required(session),
      folder: required(isPath),
      text: required(text(12_000)),
      mode: optional(token("default", "acceptEdits", "bypassPermissions")),
      model: optional(modelName),
      key: optional(idempotencyKey),
      // As `code_run`'s: the pictures and files `code_session_attach` held for this copy's `key`, given to the program with the words.
      attached: optional(attached),
    },
    rule: (args) => !args.has("attached") || args.has("key"),
  },
  // Appended after `code_session_fork` (device-host change `host-run-asks`): the run asks before every change from now on, in whatever mode it was started, which a
  // run that read outside content needs before it is let on (the commands spec, rule 175). Done only once the program itself said it took it.
  code_ask: { class: "change", floor: "none", locked: "works", budgetMs: 10_000, args: { run: required(run) } },
  // Appended last (device-host change `host-transcript-pictures`): one part of one picture of a session's transcript, named by the transcript's raw line number and the
  // picture's place in the line, for a thread on the person's device. The answer is `code_file_read`'s; the host finds the picture itself and no path is ever an argument.
  code_session_picture: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 20_000,
    args: {
      session: required(session),
      line: required(integer(1, MAX_CODE_PICTURE_LINE)),
      n: required(integer(1, MAX_CODE_PICTURES_OF_LINE)),
      part: required(integer(1, MAX_CODE_FILE_PARTS)),
    },
  },
  // Appended after `code_session_picture` (device-host change `host-attach-eight`): says the host takes 1 to 8 attachments with a send and holds 8 for a run, a session or a start.
  // A host lists it exactly when it does, and your Sylo hands more than 4 to no host that does not. Nothing is read: no argument, no folder, no Ask.
  code_attach_eight: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_attach_eight` (device-host change `host-send-once`): says the host writes the words of `code_send`, `code_session_send` and `code_session_type` once for the `key`
  // they carry, and answers a `check` under a key without writing. A host lists it exactly when it does, and your Sylo gives `key` and `check` to no host that does not.
  code_session_once: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_session_once` (device-host change `host-folder-list`, rule 123): the entries of a folder inside the folders a run or a session works in, for a listing on
  // the person's device. Judged as `code_file_read` is. The box's code host does not list it.
  code_folder_list: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 20_000,
    args: { run: optional(run), session: optional(session), path: required(isPath), limit: required(integer(1, 200)) },
    rule: exactlyOne("run", "session"),
  },
  // Appended after `code_session_once` (device-host change `host-continue-here`, rules 43 and 109): a session of the person's own whose program has ended, carried on as itself (no
  // fork: it keeps its id and its transcript, and the host holds it as a run). A start in the folder the session works in, with `code_session_fork`'s arguments; a session that runs
  // is copied with `code_session_fork` and never resumed in place.
  code_session_resume: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 30_000,
    args: {
      session: required(session),
      folder: required(isPath),
      text: required(text(12_000)),
      mode: optional(token("default", "acceptEdits", "bypassPermissions")),
      model: optional(modelName),
      key: optional(idempotencyKey),
      attached: optional(attached),
      // Appended last (change `host-session-move`): the first input is the takeover prompt a `code_session_release` of this session wrote the manifest for; `text` is not used.
      takeover: optional(flag),
    },
    rule: (args) => !args.has("attached") || args.has("key"),
  },
  // Appended after `code_session_resume` (device-host change `host-shared-sessions`, rule 124): the name of one of the person's sessions, kept in the record that Sylo RS and this host both read.
  // A change in the session's folder, as a send to it is, that starts no run and writes nothing the session's program reads.
  code_session_name: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 10_000,
    args: { session: required(session), folder: required(isPath), name: required(line(80)) },
  },
  // Appended after `code_session_name` (device-host change `host-sessions-are-claudes`): says the host takes the session id a device made for a start (`code_run`'s `session`), reaches any session
  // of the person's by its id with `code_session_type`, and lists and reads Claude's own sessions as `claude --resume` does. A host lists it exactly when it does, and your Sylo gives `session`
  // to no host that does not (capability `code_session_first`). Nothing is read: no argument, no folder, no Ask.
  code_session_first: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_session_first` (the same change): lets other Claude sessions' messages reach the person's own Claude Code on that computer, by setting
  // `crossSessionInbound` to `accept` in its settings. It widens what reaches a session, so it takes the person's passkey confirmation, which only a device's own
  // frame carries (`confirmed`, always `passkey`); a call without it is `invalid_args` and writes nothing.
  code_peer_allow: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 15_000,
    personOnly: true,
    args: { confirmed: required(token("passkey")) },
  },
  // Appended after `code_peer_allow` (device-host change `host-session-move`): the program that runs one of the person's sessions is ended for a move the person chose on their own
  // device. Your Sylo places it for a device's own frame alone (`personOnly`); a session with a turn or a background task under way is ended only with `force`.
  code_session_release: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 45_000,
    personOnly: true,
    args: { session: required(session), folder: required(isPath), force: optional(flag) },
  },
  // Appended after `code_session_release` (device-host change `host-runs-by-session`): says the host takes by its id a session that one of its own runs writes, for the person's own
  // words (`code_session_type`) and reads. A host lists it exactly when it does; one that lists `code_session_first` and not this refuses such a session by id, and your Sylo goes by the run.
  // Nothing is read: no argument, no folder, no Ask.
  code_session_runs: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_session_runs` (device-host change `host-session-title`): the name of one of the person's sessions, appended to the session's own transcript as the `custom-title`
  // line the program's `/rename` writes, so the program and every reader of the transcript see it. A host lists it exactly when it writes one; an older host has `code_session_name` alone.
  code_session_title: {
    class: "change",
    floor: "none",
    locked: "works",
    budgetMs: 10_000,
    args: { session: required(session), folder: required(isPath), name: required(line(80)) },
  },
  // Appended after `code_session_title` (device-host change `host-attach-window`): says `code_session_attach` runs beside the host's line, with the parts of one attachment arriving in any
  // order up to 8 at a time, held by their index and checked once for the attachment. A host lists it exactly when it does; your Sylo keeps one part at a time out to any that does not.
  code_attach_window: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_attach_window` (device-host change `host-attach-wide`): says `code_session_attach` takes `each`, the bytes in every part but the last, as 65536 as well as 14250.
  // A host lists it exactly when it does; your Sylo sends 14250-byte parts to any that does not.
  code_attach_wide: { class: "see", floor: "none", locked: "works", budgetMs: 5_000, args: {} },
  // Appended after `code_attach_wide` (device-host change `host-file-find`, rule 125): the files a bare name stands for inside the folders a run or a session works in, for a link on the
  // person's device. Each match is judged as `code_file_read` judges a path. The box's code host does not list it.
  code_file_find: {
    class: "see",
    floor: "none",
    locked: "works",
    budgetMs: 10_000,
    args: { run: optional(run), session: optional(session), name: required(fileName) },
    rule: exactlyOne("run", "session"),
  },
};

interface Entry extends OpEntry {
  readonly checks: ReadonlyMap<string, Arg>;
  readonly rule: ((args: ReadonlyMap<string, unknown>) => boolean) | undefined;
}

function entryOf(definition: OpDefinition): Entry {
  const names = Object.keys(definition.args);
  return {
    class: definition.class,
    floor: definition.floor,
    locked: definition.locked,
    budgetMs: definition.budgetMs,
    ...(definition.personOnly === true ? { personOnly: true as const } : {}),
    args: names,
    required: names.filter((name) => definition.args[name]?.required === true),
    kind: definition.kind ?? null,
    summary: definition.summary ?? names.map((name) => ({ name, from: [name] })),
    checks: new Map(Object.entries(definition.args)),
    rule: definition.rule,
  };
}

// A Map, not the object: an op name comes from the wire, and a plain object would answer `toString` or `__proto__`.
const ENTRIES: ReadonlyMap<string, Entry> = new Map(Object.entries(OPS).map(([name, definition]) => [name, entryOf(definition)]));

/** Every op of this version, in the spec's table order. */
export const deviceHostOps: readonly string[] = [...ENTRIES.keys()];

/** The ops the code host in the person's box lists, and no other (rule 76). */
export const CODE_HOST_OPS: readonly string[] = Object.freeze([
  "code_status",
  "code_sessions",
  "code_run",
  "code_send",
  "code_events",
  "code_interrupt",
  "code_stop",
  "code_answer",
  "code_attach",
  "code_ask",
]);
/** The box's code host's port, the path and subprotocol of your Sylo's connection to it (the browser-box spec, rule 168). */
export const CODE_HOST_PORT = 8791;
export const CODE_HOST_PATH = "/sylo/host";
export const CODE_HOST_SUBPROTOCOL = "sylo.host";
/** The environment a box's start gives its code host its secret and id in (the browser-box spec, rule 167). */
export const CODE_HOST_SECRET_ENV = "SYLO_CODE_HOST_SECRET";
export const CODE_HOST_ID_ENV = "SYLO_CODE_HOST_ID";
/** The name the box's code host goes by, which your Sylo also lists it by while the box is parked (the client protocol, rule 889). */
export const CODE_HOST_LABEL = "Your Sylo's computer";

const UNSUPPORTED: Refused = { ok: false, code: "unsupported" };
const INVALID: Refused = { ok: false, code: "invalid_args" };

/** The op as the spec's tables give it, or undefined for an op this version doesn't define. */
export function opEntry(op: string): OpEntry | undefined {
  return ENTRIES.get(op);
}

/** An op's class, floor, lock behaviour and base budget, or undefined for an op this version doesn't define (`unsupported`). */
export function classify(op: string): OpTraits | undefined {
  const entry = ENTRIES.get(op);
  return entry === undefined
    ? undefined
    : {
        class: entry.class,
        floor: entry.floor,
        locked: entry.locked,
        budgetMs: entry.budgetMs,
        ...(entry.personOnly === true ? { personOnly: true as const } : {}),
      };
}

/** Checks a call's arguments against its op's schema: `unsupported` for an op this version doesn't define, `invalid_args` for anything else. */
export function checkArgs(op: string, args: unknown): Checked {
  const entry = ENTRIES.get(op);
  if (entry === undefined) {
    return UNSUPPORTED;
  }
  const members = membersOf(args);
  return members !== undefined && fits(entry, members) ? { ok: true } : INVALID;
}

/**
 * Whether `value` alone is one the op's argument `name` takes, whatever the call's other arguments: what tells a caller which argument of a
 * call `checkArgs` would refuse is the wrong one. False for an op or an argument this version doesn't define.
 */
export function fitsArg(op: string, name: string, value: unknown): boolean {
  return ENTRIES.get(op)?.checks.get(name)?.accepts(value) === true;
}

/** The canonical summary of a call whose arguments check, taken only from those arguments. */
export function summarize(op: string, args: unknown): Summarized {
  const checked = checkArgs(op, args);
  const entry = ENTRIES.get(op);
  const members = membersOf(args);
  if (!checked.ok || entry === undefined || members === undefined) {
    return checked.ok ? INVALID : checked;
  }
  return { ok: true, summary: { kind: entry.kind, fields: entry.summary.flatMap((source) => fieldOf(source, members)) } };
}

/** The budget a call gets: its op's base budget and the Ask allowance of its origin, at most what a frame carries, which your Sylo may only lower. */
export function callBudgetMs(op: string, origin: Origin): number | undefined {
  const entry = ENTRIES.get(op);
  return entry === undefined ? undefined : Math.min(entry.budgetMs + ASK_ALLOWANCE_MS[origin], MAX_CALL_BUDGET_MS);
}

const COMMAND_CODES: ReadonlyMap<string, HostCommandCode> = new Map<DeviceHostCode, HostCommandCode>([
  ["unsupported", "unavailable"],
  ["invalid_args", "internal_error"],
  ["paused", "not_allowed"],
  ["budget", "unavailable"],
  ["not_allowed", "not_allowed"],
  ["app_missing", "not_found"],
  ["protected_app", "not_allowed"],
  ["locked", "unavailable"],
  ["outside_folders", "not_allowed"],
  ["secure_field", "not_allowed"],
  ["rate_limited", "limit_reached"],
  ["held", "not_allowed"],
  ["ask_cooldown", "declined"],
  ["declined", "declined"],
  ["ask_expired", "declined"],
  ["needs_permission", "needs_permission"],
  ["not_found", "not_found"],
  ["stale_ref", "not_found"],
  ["look_first", "not_found"],
  ["too_large", "limit_reached"],
  ["exists", "not_allowed"],
  ["person_active", "unavailable"],
  ["obscured", "unavailable"],
  ["failed", "unavailable"],
  ["cannot_sign", "unavailable"],
  ["not_prepared", "unavailable"],
  ["mismatch", "unavailable"],
  ["folder_access", "needs_permission"],
]);

/** The ops whose sends and deletes a device signs in two steps, a prepare and a commit (the device-host spec, rules 93 to 96; crypto objects rule 242). */
export const SIGNED_OPS: ReadonlySet<string> = new Set(["mail_send", "messages_send", "whatsapp_send", "notes_delete", "calendar_delete", "files_trash"]);

/**
 * The members of the action object a signed op's call is (crypto objects rule 242): its kind and its summary's fields under their names (rule 37),
 * without what every action has besides. Undefined for another op, or arguments that don't pass.
 */
export function actionMembers(op: string, args: unknown): { readonly kind: ActionKind; readonly members: Readonly<Record<string, ArgValue>> } | undefined {
  const summarized = summarize(op, args);
  if (!SIGNED_OPS.has(op) || !summarized.ok || summarized.summary.kind === null) {
    return undefined;
  }
  return { kind: summarized.summary.kind, members: Object.fromEntries(summarized.summary.fields.map((field) => [field.name, field.value])) };
}

/**
 * The command code for a `refused` or `failed` result. A call that failed after it started may have passed a commit point, so unless it only
 * sees, it is `interrupted` whatever its code. A code this version doesn't define is `unavailable`.
 */
export function commandCode(outcome: "refused" | "failed", code: string, opClass: OpClass): HostCommandCode {
  if (outcome === "failed" && opClass !== "see") {
    return "interrupted";
  }
  return COMMAND_CODES.get(code) ?? "unavailable";
}

// Arguments are a plain JSON object; an array, null or anything built from a class is refused before its members are read.
function membersOf(args: unknown): ReadonlyMap<string, unknown> | undefined {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return undefined;
  }
  const prototype: unknown = Object.getPrototypeOf(args);
  return prototype === Object.prototype || prototype === null ? new Map(Object.entries(args)) : undefined;
}

function fits(entry: Entry, members: ReadonlyMap<string, unknown>): boolean {
  for (const [name, value] of members) {
    if (entry.checks.get(name)?.accepts(value) !== true) {
      return false;
    }
  }
  // a wide part's `data` is bounded by its own type (change `host-attach-wide`), so it is not counted in the text of the rest
  const apart = entry.checks.get("data")?.accepts === wideBlob ? "data" : undefined;
  return entry.required.every((name) => members.has(name)) && (entry.rule?.(members) ?? true) && textLength(members, apart) <= MAX_ARGS_TEXT;
}

function textLength(members: ReadonlyMap<string, unknown>, apart?: string): number {
  let total = 0;
  for (const [name, value] of members) {
    if (name === apart) {
      continue;
    }
    const texts: readonly unknown[] = Array.isArray(value) ? value : [value];
    for (const item of texts) {
      total += typeof item === "string" ? codePoints(item) : 0;
    }
  }
  return total;
}

function fieldOf(source: SummarySource, members: ReadonlyMap<string, unknown>): SummaryField[] {
  if (source.value !== undefined) {
    return [{ name: source.name, value: source.value }];
  }
  const from = source.from?.find((name) => members.has(name));
  const value = argValue(from === undefined ? undefined : members.get(from));
  if (value === undefined) {
    return [];
  }
  return [{ name: source.name, value: source.list === true && typeof value === "string" ? [value] : value }];
}

function argValue(value: unknown): ArgValue | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
}
