// What a notification says: the words your Sylo seals to the person's devices so a push shows the message itself, not "your Sylo has a message"
// (backend API spec, rules 108 to 111). The edge builds it and seals it under the conversation scope, or the core scope when a routine's release holds no key of the conversation; the push service carries only the
// envelope; the device opens it and draws the notification. No word of it is ever in the clear outside the two ends.
import * as z from "zod";
import { utf8Length } from "../json.ts";
import { NAME as APP_NAME, MAX_APP_ID } from "./apps.ts";
import { plainTitle } from "./plain-title.ts";
import { uiMessagePlainText } from "./ui.ts";

/**
 * The scopes a notice may be sealed under, in the order a phone tries them: the conversation, which a session's keys always hold, and `core`, which
 * every routine's release holds (key release spec, rule 46) when it holds no key of the conversation. Fixed: a phone never takes the scope from the
 * envelope, so a release of another scope (`files`, `profile`, a routine's own) cannot write a notice.
 */
export const NOTICE_SCOPES = ["conversation", "core"] as const;
export type NoticeScope = (typeof NOTICE_SCOPES)[number];

/** The record context an envelope of a notice is sealed under: its scope, a fixed kind, and a fresh id sent beside the envelope. */
export function noticeContext(
  id: string,
  scope: NoticeScope,
): {
  readonly use: "record";
  readonly scope: NoticeScope;
  readonly kind: "notice";
  readonly id: string;
  readonly version: 1;
} {
  return { use: "record", scope, kind: "notice", id, version: 1 };
}

/** The most messages one notice carries, and the most code points of one message and of a card's or task's line. */
export const NOTICE_MAX_ITEMS = 5;
export const NOTICE_ITEM_CHARS = 240;
export const NOTICE_LINE_CHARS = 160;
const NOTICE_NAME_CHARS = 40;
/** The most code points of the title and of the body an app's notice carries, and of the app's own name beside the title (`sylo.notify`, apps spec, rule 18). */
export const NOTICE_APP_TITLE_CHARS = 40;
export const NOTICE_APP_BODY_CHARS = 160;
/** A notice's plain bytes are padded with spaces to a multiple of this, so the envelope's length says only a size bucket (rule 111). */
export const NOTICE_PAD_BYTES = 256;
/** The most a notice's plain bytes hold once padded: 7 buckets, which with the envelope's header stays well inside rule 108's 2304 bytes. */
export const NOTICE_PLAINTEXT_BYTES = 7 * NOTICE_PAD_BYTES;
/**
 * How far a notice's `at` may be from the phone's clock, either way, before the phone draws only the fixed words: the push services keep a
 * notice an hour at most (rule 109), and a little more is room for clocks that differ. A notice replayed later than that shows no words.
 */
export const NOTICE_MAX_AGE_MS = 75 * 60_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const threadId = z.string().regex(ID);
/**
 * The key a Remote session is opened by (`/remote/<key>`): a run of your Sylo's (`r` and 16 hex digits) or a session a computer listed (a UUID). Nothing
 * else is a key: a notice that names another is not one, and a link that does is left out (apps/app `notice-link.ts`), never guessed.
 */
export const REMOTE_SESSION_KEY = /^(?:r[0-9a-f]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;
const sessionKey = z.string().regex(REMOTE_SESSION_KEY);
const words = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 2)
    .refine((value) => value.isWellFormed() && [...value].length <= max);
// The Sylo's name as the person gave it, which the notification's title is.
const agent = words(NOTICE_NAME_CHARS);
// When your Sylo sealed it, in ms since the epoch.
const at = z.int().min(0);

/** One of your Sylo's messages in a notice: its place in the transcript (what a tap opens), and its words, plain and short. */
export const noticeItemSchema = z.strictObject({ seq: z.int().min(1), text: words(NOTICE_ITEM_CHARS) });

/**
 * A notice: `message`, the messages your Sylo wrote in one burst, oldest first; `card`, what waits for the person's answer; `task`, what your
 * Sylo finished; `app`, a Hub tool app's one notice (`sylo.notify`, apps spec, rule 18). `thread` is a side chat's id, absent for the main chat.
 * An `app` notice has no thread, ask, link or sender of its own: `app` is the id of the app, `from` its name as the Hub's signed entry gives it (written
 * by your Sylo, never by the app), and `title` and `body` the only words the app chose. It is drawn as a task's line, so a tap opens the person's Tasks.
 */
export const noticeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    v: z.literal(1),
    kind: z.literal("message"),
    agent,
    at,
    thread: threadId.exactOptional(),
    items: z.array(noticeItemSchema).min(1).max(NOTICE_MAX_ITEMS),
  }),
  // `ask`: the id of the card, request or hand-over that waits (rule 111), which a tap opens the chat at and marks; absent on a notice sealed before it.
  z.strictObject({
    v: z.literal(1),
    kind: z.literal("card"),
    agent,
    at,
    thread: threadId.exactOptional(),
    ask: threadId.exactOptional(),
    // `session`: the key of the coding session a card is about, only for a device that says `notice_session` (client protocol, change `notice_session`).
    session: sessionKey.exactOptional(),
    text: words(NOTICE_LINE_CHARS),
  }),
  z.strictObject({ v: z.literal(1), kind: z.literal("task"), agent, at, thread: threadId.exactOptional(), text: words(NOTICE_LINE_CHARS) }),
  z.strictObject({
    v: z.literal(1),
    kind: z.literal("app"),
    agent,
    at,
    app: z.string().min(1).max(MAX_APP_ID).regex(APP_NAME),
    from: words(NOTICE_APP_TITLE_CHARS),
    title: words(NOTICE_APP_TITLE_CHARS),
    body: words(NOTICE_APP_BODY_CHARS).exactOptional(),
  }),
]);
export type Notice = z.infer<typeof noticeSchema>;
export type NoticeItem = z.infer<typeof noticeItemSchema>;

/**
 * A notice as sealed: its JSON, then spaces up to the next multiple of `NOTICE_PAD_BYTES` of UTF-8 (JSON allows trailing white space, so the
 * phone parses it as it is). Undefined when the padded bytes would pass `NOTICE_PLAINTEXT_BYTES`.
 */
export function noticePlaintext(notice: Notice): string | undefined {
  const json = JSON.stringify(notice);
  const length = utf8Length(json);
  const padded = Math.max(1, Math.ceil(length / NOTICE_PAD_BYTES)) * NOTICE_PAD_BYTES;
  return padded > NOTICE_PLAINTEXT_BYTES ? undefined : json + " ".repeat(padded - length);
}

/** Whether a notice sealed at `notice.at` may still show its words on a phone whose clock says `now` (a replay much later may not). */
export function noticeIsFresh(notice: Pick<Notice, "at">, now: number): boolean {
  return Math.abs(now - notice.at) <= NOTICE_MAX_AGE_MS;
}

/** The conversation a notice belongs to, which a device groups its notifications by: the main chat, or a side chat by its id. */
export function noticeGroup(notice: Notice | { readonly thread?: string }): string {
  return "thread" in notice ? (notice.thread ?? "main") : "main";
}

// A reply's quote (client protocol, rule 261): lines opening with "> ", a blank line, then the words of its own. The notification says the words.
const QUOTE_LEAD = /^(?:>[^\n]*\n)+\n+/;
// A footnote mark Mepedia's pages carry, and the fences, rules and table lines that read as noise in one line of words.
const FOOTNOTE = /\[\^[^\]]*\]/g;
const FENCE_BLOCK = /```[^\n]*\n[\s\S]*?```/g;
const RULE_OR_TABLE_LINE = /^\s*(?:[-*_]{3,}|\|[-:| ]+\|)\s*$/gm;

/**
 * A message's words as a notification says them: the quote it opens with, code blocks, rules and footnote marks gone, a laid-out block
 * (`sylo-ui`) as its plain text, emphasis, heading and link marks gone, and cut at a word with an ellipsis past `max` code points. Empty when
 * nothing readable is left (a message of only a code block). With `lines` the lines stay lines, a list's items each on its own with a bullet
 * (a list read as one run-on sentence says nothing); without, it is all on one line, for a card's or a task's.
 */
export function noticeText(markdown: string, max: number, lines = false): string {
  const body = markdown.replace(QUOTE_LEAD, "");
  const plain = uiMessagePlainText(body)
    .replace(FENCE_BLOCK, " ")
    .replace(RULE_OR_TABLE_LINE, " ")
    .replace(FOOTNOTE, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?!\s)([^_\n]+?)_(?![\w_])/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^(\s*)[-*+]\s+/gm, lines ? "$1\u2022 " : "$1")
    .replace(/^(\s*)(\d+[.)])\s+/gm, lines ? "$1$2 " : "$1")
    .replace(/<[^>\n]*>/g, "");
  const kept = lines
    ? plain
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter((line) => line !== "")
        .join("\n")
    : plain.replace(/\s+/g, " ");
  // Control and format characters (a right-to-left override, an invisible mark) only help a message pose as another; a joiner stays, as emoji need it.
  return cut(kept.replace(/[\p{Cc}\p{Cf}]/gu, (each) => (each === "\u200d" || each === "\n" ? each : "")).trim(), max);
}

function cut(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) {
    return text;
  }
  const head = chars.slice(0, max - 1).join("");
  const space = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n"));
  const atWord = space > max / 2 ? head.slice(0, space) : head;
  return `${atWord.replace(/[\s.,;:!?-]+$/u, "")}…`;
}

/**
 * A short label the model wrote, as a notification draws it (a task's title, what a card or a task says in one line): `noticeText`, then the words alone
 * as every list, header and sheet draws one (`plainTitle`: no emoji, no Markdown, no stray symbol). A message's own words keep their emoji; a label never has them.
 */
export function noticeLabel(markdown: string, max: number): string {
  return plainTitle(noticeText(markdown, max));
}
