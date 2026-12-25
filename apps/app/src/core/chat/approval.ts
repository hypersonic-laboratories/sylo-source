// What an approval card says, written on this device from the action object it carries (client protocol, rule 96; crypto objects spec,
// rule 80): never from your Sylo's words or the model's. Every member the kind has is shown, a send's whole text included, so what the
// person approves is all of what goes out.

import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { catalogueRow } from "@sylo/connectors/catalogue";
import { connectorFor } from "@sylo/connectors/providers";
import type { TapeMap, TapeValue } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { callVoices } from "@sylo/protocol/client/call";
import { isFileName } from "@sylo/protocol/client/files";
import { contactOf } from "@sylo/protocol/client/requests";

export const actionKinds = ["send", "event", "purchase", "delete", "share", "call", "app", "code"] as const;
export type ActionKind = (typeof actionKinds)[number];

/** The connection a test action names: no account's. */
export const TEST_CONNECTION = "test";

/** One line of a card: a member's name, in plain words, and its value. */
export interface ApprovalRow {
  readonly label: string;
  readonly value: string;
  /** A quiet line under the row: for an attached file, what it is in the person's Library (core/files/provenance.ts writes it). */
  readonly note?: string;
  /** An attached file's name as the email carries it, with the hash (base64url) and size the Library finds it by. */
  readonly of?: { readonly name: string; readonly sha256: string; readonly size: number };
  /** What this device found wrong with an attached file's name, which its note (the Library's word, once the list is read) keeps beside it. */
  readonly problem?: string;
}

export interface ApprovalWords {
  readonly kind: ActionKind;
  /** What your Sylo asks to do, completing "<name> wants to …": "send a message". */
  readonly ask: string;
  /** The account it acts through, by the label this device reads for it; for a test action, a line saying nothing goes out. */
  readonly account: string;
  /** Every other member the kind has, in order. */
  readonly rows: readonly ApprovalRow[];
  /** A send's whole text, or an event's note: shown in full, never cut. */
  readonly body?: string;
  /** A send's parts as an editor takes them (client protocol, rules 748 to 752): the person may change these before they approve. */
  readonly email?: EmailParts;
  /** The contact a message goes to, by the name the signed action gives them: it is no email, and nothing on it is edited. */
  readonly contact?: string;
  /** A coding program's question before a tool, as the Remote screens place it on its run (crypto objects spec, rule 225). */
  readonly code?: CodeAsk;
  /** A call's number when it is one the person allowed (crypto objects spec, rule 263), so the card can name it by the label their list holds. */
  readonly allowedNumber?: string;
}

/** The run a question before a tool is on, the host's id for the question, and what is asked, whole. */
export interface CodeAsk {
  readonly step: "allow";
  readonly target: string;
  readonly request: string;
  readonly tool: string;
  readonly input: string;
}

/** An email as the person may edit it: who it goes to, who is copied, the subject and the text. */
export interface EmailParts {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
}

/** How this device names a connected account: the label its own read of the account's record gives (connectors spec, rule 11). */
export type AccountLabel = (connection: string) => string | undefined;

/** This device's labels for the person's connected accounts, and word of when they change, as a card's words may then. */
export interface AccountLabels {
  readonly label: AccountLabel;
  subscribe(listener: () => void): () => void;
}

/**
 * How signing an approval went: the approval in base64url, or why there is none: this device can't sign one for the card (it can't read it,
 * or its time has passed), the person cancelled the check (Face ID, a fingerprint, the passcode), no such check is set up on this device, or
 * this phone's keys haven't moved into its secure hardware yet (`keys_moving`). Nothing is signed unless it's `ok`.
 */
export type ApprovalSigned =
  | { readonly ok: true; readonly approval: string }
  | { readonly ok: false; readonly reason: "not_signed" | "cancelled" | "unavailable" | "keys_moving" };

/** The device's half of an approval card: reading its action object, and signing an approval of it with a presence key. */
export interface ApprovalDevice {
  /** What the card says, or undefined when the object doesn't decode or isn't this device's account's: it signs nothing for it then. */
  read(action: string): ApprovalWords | undefined;
  /** An approval of the card's action object, signed with a presence key after the check it needs. */
  sign(card: { readonly action: string; readonly expires: number }): Promise<ApprovalSigned>;
  /** Hears when what `read` gives may have changed, such as an account's label this device just learned; returns what stops it. */
  subscribe?(listener: () => void): () => void;
  /** The connected account an action object of this device's account acts through: its `connection`, or undefined for one it can't read. */
  connectionOf?(action: string): string | undefined;
}

/** What the card says about the action object's members, or undefined for an object this device can't read (rule 96). */
export function approvalWords(object: TapeMap, accountLabel: AccountLabel = () => undefined): ApprovalWords | undefined {
  const kind = actionKinds.find((each) => each === object.kind);
  const connection = text(object.connection);
  if (kind === undefined || connection === undefined) {
    return undefined;
  }
  // a call's connection is its own id, not an account: it goes out from a number of your Sylo's (crypto objects spec, rule 162)
  if (kind === "call") {
    return callWords(object);
  }
  if (kind === "app") {
    return appWords(object, accountLabel);
  }
  // a coding program's connection is the host it runs on, which the device's own host list names (crypto objects spec, rule 225)
  if (kind === "code") {
    return codeWords(object, accountLabel(connection) ?? t`Your Mac`);
  }
  const account = connection === TEST_CONNECTION ? t`A test: nothing is sent.` : (accountLabel(connection) ?? t`Your connected account`);
  switch (kind) {
    case "send":
      return sendWords(object, account);
    case "event":
      return eventWords(object, account);
    case "purchase":
      return purchaseWords(object, account);
    case "delete":
      return {
        kind,
        ask: deleteAsk(texts(object.items).length, text(object.what)),
        account,
        rows: [{ label: t`Items`, value: texts(object.items).join("\n") }],
      };
    case "share":
      return {
        kind,
        ask: shareAsk(texts(object.items).length, text(object.what)),
        account,
        rows: [
          { label: t`With`, value: texts(object.with).join(", ") },
          { label: t`Access`, value: access(text(object.access)) },
          { label: t`Items`, value: texts(object.items).join("\n") },
        ],
      };
  }
}

/**
 * What an app action says (crypto objects spec, rule 213): the app, its tool and the toolkit version, the account it acts through, and
 * every field by its label and its value exactly as the tool gets it. `approvalWords` writes the card from these (`appWords`).
 */
export interface AppActionWords {
  readonly app: string;
  readonly tool: string;
  readonly version: string;
  readonly account: string;
  readonly rows: readonly ApprovalRow[];
}

/** An app action's members as a card shows them, or undefined for an object that isn't one or this device can't read whole. */
export function appActionWords(object: TapeMap, accountLabel: AccountLabel = () => undefined): AppActionWords | undefined {
  const app = text(object.app);
  const tool = text(object.tool);
  const version = text(object.version);
  const connection = text(object.connection);
  const fields = Array.isArray(object.fields) ? object.fields : [];
  if (object.kind !== "app" || app === undefined || tool === undefined || version === undefined || connection === undefined || fields.length === 0) {
    return undefined;
  }
  const rows: ApprovalRow[] = [];
  for (const field of fields) {
    const label = isMap(field) ? text(field.label) : undefined;
    const value = isMap(field) ? fieldText(field.value) : undefined;
    if (label === undefined || value === undefined) {
      return undefined;
    }
    rows.push({ label, value });
  }
  return { app, tool, version, account: accountLabel(connection) ?? t`Your connected account`, rows };
}

/**
 * An app action's card: your Sylo wants to use the app (its name from this build's table or catalogue, else its id), the tool as its first row in plain
 * words ("github.create-issue" is "Create issue"), then every field by its label, its value whole. Undefined when any field can't be shown.
 */
function appWords(object: TapeMap, accountLabel: AccountLabel): ApprovalWords | undefined {
  const words = appActionWords(object, accountLabel);
  if (words === undefined) {
    return undefined;
  }
  // this build's own words only (rule 94), so a connector added after it is named from its catalogue where that lists it, else by its id
  const name = connectorFor(words.app)?.name ?? catalogueRow(words.app)?.name ?? words.app;
  const own = words.tool.startsWith(`${words.app}.`) ? words.tool.slice(words.app.length + 1) : words.tool;
  const action = own.replace(/[-_]+/g, " ").trim();
  const rows: ApprovalRow[] = [{ label: t`Action`, value: action.charAt(0).toUpperCase() + action.slice(1) }, ...words.rows];
  return { kind: "app", ask: t`use ${name}`, account: words.account, rows };
}

/** The program a code action runs, by the name the card shows. */
const PROGRAMS: Readonly<Record<string, string>> = { "claude-code": "Claude Code" };
const modes = (): Readonly<Record<string, string>> => ({ default: t`Asks before it changes anything`, acceptEdits: t`Edits files without asking` });

/**
 * A coding program's step (crypto objects spec, rule 225): the program, the Mac it runs on, the folder, and what is asked whole: for an
 * answer the tool and its input as the host gave them, for words or a new run the words exactly as they go. Undefined for a step it can't read.
 */
function codeWords(object: TapeMap, host: string): ApprovalWords | undefined {
  const program = PROGRAMS[text(object.program) ?? ""];
  const folder = text(object.folder);
  if (program === undefined || folder === undefined) {
    return undefined;
  }
  const rows: ApprovalRow[] = [
    { label: t`Program`, value: program },
    { label: t`Folder`, value: folder },
  ];
  const step = text(object.step);
  if (step === "allow") {
    return codeAllow(object, host, rows);
  }
  const words = text(object.text);
  if (words === undefined) {
    return undefined;
  }
  if (step === "send") {
    return { kind: "code", ask: t`give a coding session your words`, account: host, rows, body: words };
  }
  const mode = modes()[text(object.mode) ?? ""];
  if (step !== "start" || mode === undefined) {
    return undefined;
  }
  rows.push({ label: t`Mode`, value: mode });
  optionalRow(rows, t`Model`, text(object.model));
  return { kind: "code", ask: t`start a coding session`, account: host, rows, body: words };
}

function codeAllow(object: TapeMap, host: string, rows: ApprovalRow[]): ApprovalWords | undefined {
  const tool = text(object.tool);
  const input = text(object.input);
  const target = text(object.target);
  const request = object.request instanceof Uint8Array ? encodeBase64url(object.request) : undefined;
  if (tool === undefined || input === undefined || target === undefined || request === undefined) {
    return undefined;
  }
  rows.push({ label: t`Tool`, value: tool });
  return { kind: "code", ask: t`let a coding session use ${tool}`, account: host, rows, body: input, code: { step: "allow", target, request, tool, input } };
}

function fieldText(value: TapeValue | undefined): string | undefined {
  if (typeof value === "boolean") {
    return value ? t`Yes` : t`No`;
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

function access(kind: string | undefined): string {
  switch (kind) {
    case "comment":
      return t`Can comment`;
    case "edit":
      return t`Can edit`;
    default:
      return kind === "view" ? t`Can view` : t`View`;
  }
}

function deleteAsk(n: number, what: string | undefined): string {
  const noun = what ?? t`item`;
  return plural(n, { one: `delete # ${noun}`, other: `delete # ${noun}s` });
}

function shareAsk(n: number, what: string | undefined): string {
  const noun = what ?? t`item`;
  return plural(n, { one: `share # ${noun}`, other: `share # ${noun}s` });
}

function sendWords(object: TapeMap, account: string): ApprovalWords {
  const rows: ApprovalRow[] = [{ label: t`To`, value: texts(object.to).join(", ") }];
  optionalRow(rows, t`Cc`, texts(object.cc).join(", "));
  optionalRow(rows, t`Bcc`, texts(object.bcc).join(", "));
  optionalRow(rows, t`Subject`, text(object.subject));
  const attachments = Array.isArray(object.attachments) ? object.attachments : [];
  for (const attachment of attachments) {
    if (isMap(attachment)) {
      rows.push(attachmentRow(attachment));
    }
  }
  optionalRow(rows, t`In reply to`, text(object.reply) === undefined ? undefined : t`An earlier message`);
  if (contactOf(text(object.connection)) !== undefined) {
    return { kind: "send", ask: t`send a message`, account, rows, body: text(object.text) ?? "", contact: texts(object.to).join(", ") };
  }
  const email: EmailParts = { to: texts(object.to), cc: texts(object.cc), subject: text(object.subject) ?? "", text: text(object.text) ?? "" };
  return { kind: "send", ask: t`send a message`, account, rows, body: email.text, email };
}

/** The name's own code points that make a name read other than it is written, and the invisible ones: a bidi control, a format character (zero width, soft hyphen). */
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const FORMAT_CHARACTERS = /\p{Cf}/gu;
const CONTROLS = /[\p{Cc}\u2028\u2029]/gu;
/** First strong isolate and pop directional isolate: whatever the name holds, it cannot reorder the text around it. */
const FSI = "\u2068";
const PDI = "\u2069";

const codeOf = (char: string) => `‹U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}›`;

/** A signed request's file name as the card shows it: bidi and control characters written out as codes, other invisible ones dropped, and isolated from what follows. */
export function displayName(name: string): string {
  const shown = name.toWellFormed().replace(BIDI_CONTROLS, codeOf).replace(CONTROLS, codeOf).replace(FORMAT_CHARACTERS, "");
  return `${FSI}${shown}${PDI}`;
}

const nameProblem = (): string => t`This isn’t a name a file can have.`;

/** An attached file's row: its name shown safely and its size, and what this device could not make of it (a name no file has, no hash to check it by). */
function attachmentRow(attachment: TapeMap): ApprovalRow {
  const name = text(attachment.name);
  const { hash, size } = attachment;
  const problems: string[] = [];
  if (name !== undefined && !isFileName(name)) {
    problems.push(nameProblem());
  }
  const checkable = hash instanceof Uint8Array && hash.length === 32 && typeof size === "number" && Number.isSafeInteger(size) && size >= 0;
  if (!checkable) {
    problems.push(t`This file could not be checked.`);
  }
  const file = name === undefined ? t`A file` : displayName(name);
  const bytes = bytesText(size);
  const value = t`${file} (${bytes})`;
  const base: ApprovalRow = { label: t`Attached`, value };
  // the file is found in the Library by what it is (its hash and size), never by the name a task may have changed since
  if (checkable) {
    const badName = name !== undefined && !isFileName(name);
    return { ...base, of: { name: name ?? t`A file`, sha256: encodeBase64url(hash), size }, ...(badName ? { problem: nameProblem() } : {}) };
  }
  return { ...base, note: problems.join(" ") };
}

function eventWords(object: TapeMap, account: string): ApprovalWords {
  // An all-day event's times are 00:00 UTC of its first day and of the day after its last (crypto objects spec, rule 76): shown as its first and last days.
  const { start, end } = object;
  const allDay = object.all_day === true && typeof end === "number";
  const rows: ApprovalRow[] = [
    { label: t`What`, value: text(object.title) ?? "" },
    { label: t`Starts`, value: allDay ? dayText(start) : timeText(start) },
    { label: t`Ends`, value: allDay ? dayText(end - DAY) : timeText(end) },
  ];
  optionalRow(rows, t`Where`, text(object.place));
  optionalRow(rows, t`Guests`, texts(object.attendees).join(", "));
  optionalRow(rows, t`Invitations`, object.notify === true ? t`Sent to the guests` : undefined);
  const note = text(object.note);
  return {
    kind: "event",
    ask: object.target === undefined ? t`add an event to the calendar` : t`change an event on the calendar`,
    account,
    rows,
    ...(note === undefined ? {} : { body: note }),
  };
}

function purchaseWords(object: TapeMap, account: string): ApprovalWords {
  const rows: ApprovalRow[] = [
    { label: t`From`, value: text(object.merchant) ?? "" },
    { label: t`Amount`, value: amountText(object.amount, text(object.currency) ?? "") },
    { label: t`Paid with`, value: object.payment === "vault-card" ? t`A card in your vault` : t`The card the site keeps` },
  ];
  optionalRow(rows, t`Buying`, text(object.items));
  return { kind: "purchase", ask: t`make a purchase`, account, rows };
}

/**
 * Sparks a minute of a call may draw at most: the line and the model together (the edge's full-minute rate, 0.075 USD, at 250M Sparks a
 * dollar). An estimate for the card: what a call draws is booked as it goes, and its card says it once it ends.
 */
export const CALL_SPARKS_PER_MINUTE = 18_750_000;

/** Each voice by its own name (client protocol, rule 714): your Sylo's twelve by theirs, the person's as theirs. */
const voices = (): Readonly<Record<string, string>> =>
  Object.fromEntries(callVoices.map((voice) => [voice, voice === "own" ? t`Your own voice` : voice.charAt(0).toUpperCase() + voice.slice(1)]));
/** What a call's number row says of a number the person allowed (rule 263): no lookup checked it, they did. */
const allowedNote = (): string => t`A number you allowed`;
const lines = (): Readonly<Record<string, string>> => ({ fixed: t`Landline`, toll_free: t`Toll-free`, voip: t`Internet line`, allowed: allowedNote() });

/**
 * A call's card (crypto objects spec, rule 162): who it rings and on what line, what it is about, whose name it gives, what it may share
 * beyond that, how it sounds, what a voicemail says, how long it may run and hold, whether it is kept, and the most Sparks it may draw.
 * What to get done is the detail, shown whole: it is the line your Sylo works to, and may not go past.
 */
function callWords(object: TapeMap): ApprovalWords {
  const name = text(object.name) ?? "";
  const minutes = typeof object.minutes === "number" ? object.minutes : 0;
  const hold = typeof object.hold === "number" ? object.hold : 0;
  const share = texts(object.share);
  const callback = text(object.callback);
  const sparks = sparksText(minutes * CALL_SPARKS_PER_MINUTE);
  const line = lines()[text(object.line) ?? ""];
  const lineNote = text(object.line) === "voip" ? t`Internet line, listed as ${name}` : line;
  const rows: ApprovalRow[] = [
    { label: t`Number`, value: nanpText(text(object.to) ?? ""), ...(lineNote === undefined ? {} : { note: lineNote }) },
    { label: t`About`, value: text(object.topic) ?? "" },
    { label: t`For`, value: text(object.for) ?? "" },
    { label: t`May share`, value: share.length > 0 ? share.join("\n") : t`Only your name and what it’s about` },
  ];
  optionalRow(rows, t`Callback`, callback === undefined ? undefined : phoneText(callback));
  rows.push(
    { label: t`Voice`, value: voices()[text(object.voice) ?? ""] ?? "Aster" },
    { label: t`Voicemail`, value: voicemailText(object) },
    { label: t`Limit`, value: t`Up to ${minutes} min, on hold up to ${hold} min` },
    { label: t`Recorded`, value: object.record === true ? t`Yes, kept for you` : t`No, transcribed only` },
    { label: t`Sparks`, value: t`Up to about ${sparks}` },
  );
  return { kind: "call", ask: t`call ${name}`, account: t`From a number of your Sylo’s`, rows, body: text(object.purpose) ?? "", ...allowedOf(object) };
}

/** A call's number when the person allowed it (rule 263), for the card to name by the label their list holds. */
function allowedOf(object: TapeMap): { readonly allowedNumber?: string } {
  const number = text(object.line) === "allowed" ? text(object.to) : undefined;
  return number === undefined ? {} : { allowedNumber: number };
}

/**
 * A call's words with the label the person's own list holds for its number (client protocol, rule 919), when it is one they allowed: the
 * number's note says so by name. A number no longer on the list keeps the plain note, and the call is refused before it is dialled.
 */
export function withAllowedLabel(words: ApprovalWords, labelOf: (number: string) => string | undefined): ApprovalWords {
  const label = words.allowedNumber === undefined ? undefined : labelOf(words.allowedNumber);
  const allowed = allowedNote();
  if (label === undefined) {
    return words;
  }
  return { ...words, rows: words.rows.map((row, at) => (at === 0 ? { ...row, note: t`${allowed}: ${label}` } : row)) };
}

function voicemailText(object: TapeMap): string {
  switch (text(object.voicemail)) {
    case "custom": {
      const words = text(object.vmText) ?? "";
      return t`Your words: ${words}`;
    }
    case "none":
      return t`None left`;
    default:
      return t`Says who’s calling and why`;
  }
}

/** An ApprovalRow's Sparks: "188M Sparks", whole millions past ten. */
function sparksText(sparks: number): string {
  if (sparks >= 1e9) {
    const billions = (sparks / 1e9).toFixed(2).replace(/\.?0+$/, "");
    return t`${billions}B Sparks`;
  }
  const millions = sparks >= 1e7 ? String(Math.round(sparks / 1e6)) : (sparks / 1e6).toFixed(1).replace(/\.0$/, "");
  return t`${millions}M Sparks`;
}

/** A North American number in E.164 as it is read aloud: "+14165550187" is "(416) 555-0187". Anything else as it came. */
export function nanpText(number: string): string {
  return NANP.test(number) ? `(${number.slice(2, 5)}) ${number.slice(5, 8)}-${number.slice(8)}` : number;
}

const NANP = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

/** The person's own number: a North American one read aloud, any other as E.164. */
function phoneText(number: string): string {
  return number.startsWith("+1") ? nanpText(number) : number;
}

function optionalRow(rows: ApprovalRow[], label: string, value: string | undefined): void {
  if (value !== undefined && value !== "") {
    rows.push({ label, value });
  }
}

function text(value: TapeValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function texts(value: TapeValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isMap(value: TapeValue | undefined): value is TapeMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

const DAY = 86_400_000;

/** A day as the 00:00 UTC that starts it, the same day wherever the person is. */
function dayText(value: TapeValue | undefined): string {
  return typeof value === "number" ? i18n.date(value, { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" }) : "";
}

function timeText(value: TapeValue | undefined): string {
  return typeof value === "number" ? i18n.date(value, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

function bytesText(value: TapeValue | undefined): string {
  const size = typeof value === "number" ? value : 0;
  if (size < 1024) {
    return t`${size} bytes`;
  }
  return size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** An amount in the currency's minor units, written in that currency; two decimals where the platform doesn't know it. */
function amountText(value: TapeValue | undefined, currency: string): string {
  const minor = typeof value === "number" ? value : 0;
  try {
    const format = new Intl.NumberFormat(i18n.locale, { style: "currency", currency });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(minor / 10 ** digits);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}
