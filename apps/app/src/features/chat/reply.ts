// Replying to a message: your words go to Sylo with the part you're answering quoted above them, as Markdown's quote lines, so Sylo reads
// what you meant and every device shows it the same way. The protocol carries plain text, so the quote travels in it: a message that
// opens with `> ` lines, a blank line, then words of its own is a reply, and the transcript draws the quote above your bubble. Your Sylo
// replies the same way (client protocol, rule 261), so its quote is drawn above its bubble; the loop's `quote.ts` writes it.
//
//   withReply("Which one is cheapest?", quoteOf(sylosWords))   // "> I found 4 flights…\n\nWhich one is cheapest?"
//   splitReply(text)                                            // { quote: "I found 4 flights…", body: "Which one is cheapest?" }

import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { MAX_REPLY_QUOTE } from "@sylo/protocol/client/frames";
import { uiMessagePlainText } from "@sylo/protocol/client/ui";

import { plainWords } from "../../fx/markdown";
import type { ReferenceInput } from "./reference-actions";

/** How much of the message a reply quotes: enough to know which one, not the whole of a long answer. */
export const QUOTE_MAX = 200;

/** The part of a message a reply quotes: its words on one line, cut at a word with "…" when longer than QUOTE_MAX. */
export function quoteOf(text: string): string {
  return cutLine(plainText(text));
}

/** Plain words as a quote shows them: on one line, cut at a word with "…" past QUOTE_MAX. */
function cutLine(words: string): string {
  const flat = words.replace(/\s+/g, " ").trim();
  if (flat.length <= QUOTE_MAX) return flat;
  const cut = flat.slice(0, QUOTE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > QUOTE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?]+$/, "")}…`;
}

/** A cut in the middle of an emoji leaves half of it, which no frame carries. */
const HALVES = /^[\uDC00-\uDFFF]|[\uD800-\uDBFF](?=…?$)/g;

/**
 * The words selected in the message `text`, as a reply carries them (client protocol, rule 640), or null when they are none or the whole of it: that is an
 * ordinary reply. More than a frame takes goes as its start and its end, which say where it runs from and to.
 */
export function selectedPart(text: string, selected: string): string | null {
  const words = selected.replace(/\r\n?/g, "\n").trim();
  const bare = (each: string) => each.replace(/\s+/g, "");
  if (words === "" || bare(words) === bare(plainText(text))) return null;
  if (words.length <= MAX_REPLY_QUOTE) return words.toWellFormed();
  const half = Math.floor((MAX_REPLY_QUOTE - 1) / 2);
  return `${words.slice(0, half).replace(HALVES, "").trimEnd()}…${words.slice(-half).replace(HALVES, "").trimStart()}`.toWellFormed();
}

/** What a reply to a message quotes: its words, or what it is when it has none ("Voice message", "Photo"). Empty: nothing to quote. */
export function quoteFor(message: { readonly text: string; readonly quoteAs?: string }): string {
  return quoteOf(message.text) || quoteOf(message.quoteAs ?? "");
}

/**
 * The id a row goes by wherever the thread names a message (a reply, a local reaction): the id the thread keeps it under (`serverId`, `s:` and your
 * Sylo's id, whatever the row is drawn as), else the row's own (yours are `p:` and your id from the start). A bubble that grew out of the typing
 * dots is drawn under `sylo:waiting:N`, which names nothing the server holds; every caller takes the message's id from here, never from the row's id.
 */
export function messageIdOf(row: { readonly id: string; readonly serverId?: string }): string {
  return row.serverId ?? row.id;
}

/**
 * The reference a reply makes over the composer (./reference-actions.ts `setReference`), or null when there is nothing to quote. The swipe and the
 * menu's Reply both make it here, so a message is named by the same id whatever row it is and however it is reached. `selected`: the words selected
 * in it, which are then what it quotes.
 */
export function replyInput(
  message: {
    readonly id: string;
    readonly serverId?: string;
    readonly who: "sylo" | "you";
    readonly text: string;
    readonly quoteAs?: string;
  },
  selected = "",
): ReferenceInput | null {
  const part = selectedPart(message.text, selected);
  const label = part === null ? quoteFor(message) : cutLine(part).replace(HALVES, "");
  return label === "" ? null : { kind: "reply", label, messageId: messageIdOf(message), who: message.who, ...(part === null ? null : { selected: part }) };
}

/** What a reply quotes of a message with no words of its own: a voice message with no transcript, pictures, files. */
export function wordlessQuote(item: { voice?: unknown; attachments?: readonly { kind: string }[] }): string {
  const refs = item.attachments ?? [];
  if (refs.length === 0) return item.voice ? t`Voice message` : "";
  const photos = refs.every((each) => each.kind === "image");
  if (refs.length === 1) return photos ? "Photo" : "File";
  return `${refs.length} ${photos ? "photos" : "files"}`;
}

/** Your words as they're sent: the quote's lines first, each opened with `> `, a blank line, then what you wrote. */
export function withReply(body: string, quote: string): string {
  const lines = quote.split("\n").map((line) => `> ${line}`);
  return `${lines.join("\n")}\n\n${body}`;
}

/** A sent message read back: the quote it answers and its own words, or no quote when it doesn't open with one followed by words. */
export function splitReply(text: string): { quote: string | null; body: string } {
  const match = /^((?:> ?[^\n]*\n)+)\n+([\s\S]*\S[\s\S]*)$/.exec(text);
  if (!match) return { quote: null, body: text };
  const quote = (match[1] ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n")
    .trim();
  return quote ? { quote, body: (match[2] ?? "").trim() } : { quote: null, body: text };
}

/** Words as a quote is matched by: plain, on one line, in lower case, without the "…" a long quote is cut with. */
function comparable(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim().toLowerCase().replace(/…$/, "");
}

/**
 * Whose message a reply's quote is from: the latest of `earlier` (oldest first) whose own words the quote opens, or null when none in
 * view is. The words carry no name, so this is how the line over the quote knows whom it answered.
 */
export function whoseQuote(quote: string, earlier: readonly { who: "you" | "sylo"; text: string }[]): "you" | "sylo" | null {
  const start = comparable(quote);
  if (!start) return null;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const each = earlier[i];
    if (each && comparable(splitReply(each.text).body).startsWith(start)) return each.who;
  }
  return null;
}

type QuotedRow = { kind: string; id: string; text?: unknown; voice?: unknown; attachments?: readonly { kind: string }[] };

/**
 * Each row's words as a quote is matched against them, by the row: a quoted row asks on every write of the chat (a streamed word included), and the rows
 * above it keep their objects from one write to the next (./thread-map `shareItems`), so each one's words are read once.
 */
const rowWords = new WeakMap<object, { readonly words: string; readonly locale: string }>();
/** A quote's own words, by its text: each quoted row asks with the same one every time. */
const quoteWords = new Map<string, string>();
const QUOTES_HELD = 200;

function wordsOfRow(item: QuotedRow & { text: string }): string {
  // a message with no words of its own is matched by its label ("Voice message"), which is in the language on screen: read again after a switch
  const known = rowWords.get(item);
  if (known !== undefined && known.locale === i18n.locale) return known.words;
  const words = comparable(splitReply(item.kind === "user" && item.text.trim() === "" ? wordlessQuote(item) : item.text).body);
  rowWords.set(item, { words, locale: i18n.locale });
  return words;
}

function wordsOfQuote(quote: string): string {
  let words = quoteWords.get(quote);
  if (words === undefined) {
    if (quoteWords.size >= QUOTES_HELD) quoteWords.clear();
    words = comparable(quote);
    quoteWords.set(quote, words);
  }
  return words;
}

/** Whose message a reply's quote is from, among the chat's rows before the row `id`: yours and your Sylo's, by their words (`whoseQuote`'s rule). */
export function whoseQuoteBefore(quote: string, items: readonly QuotedRow[], id: string): "you" | "sylo" | null {
  const start = wordsOfQuote(quote);
  if (!start) return null;
  const at = items.findIndex((item) => item.id === id);
  for (let i = (at < 0 ? items.length : at) - 1; i >= 0; i--) {
    const item = items[i] as QuotedRow;
    if (typeof item.text !== "string" || (item.kind !== "user" && item.kind !== "assistant")) continue;
    if (wordsOfRow(item as QuotedRow & { text: string }).startsWith(start)) return item.kind === "user" ? "you" : "sylo";
  }
  return null;
}

/** The line over the words a reply answers: yours answers your Sylo's, or one of your own; Sylo's answers yours, or one of its own. */
export function quotedHead(side: "you" | "sylo", name: string, whose: "you" | "sylo" | null): string {
  if (side === "you") return whose === "you" ? t`You replied to yourself` : t`You replied to ${name}`;
  return whose === "you" ? t`${name} replied to you` : t`${name} replied`;
}

/** One of your Sylo's bubbles as a screen reader says it: the words it answered, if it replied to one, then its own. */
export function syloBubbleLabel(name: string, text: string): string {
  const { quote, body } = splitReply(text);
  return quote ? t`${name}, replying to “${quote}”: ${{ body: spokenText(body) }}` : t`${name}: ${{ body: spokenText(text) }}`;
}

/**
 * A finished reply as the screen reader announces it: its words on one line, a laid-out block (in any of the forms the protocol reads, tags included) as its
 * plain text, never its statements (owner-asks-8: the announcement read "<sylo ui show> root = Stack(...)" aloud).
 */
export function announcedText(text: string): string {
  return spokenText(text).replace(/\s+/g, " ").trim();
}

/**
 * A message's words without its Markdown: what Copy, Share and Select hand over, what a screen reader says for a bubble, and what a reply
 * quotes. A laid-out block (`sylo-ui`) becomes the protocol's own plain text of it first ("Departs: 06:40 STN · 09:15 LGW", "• title:
 * detail", "You can say: A, B"), so its words read as they show and no fence or statement ever does. Then the words are read from the blocks and
 * spans the chat draws them from (fx/markdown `plainWords`), never by a second pass over the Markdown: what is drawn is what is read and copied.
 */
export function plainText(markdown: string, drawn = false): string {
  return plainWords(uiMessagePlainText(markdown), drawn);
}

/** A message's words as a screen reader says them: as the screen shows them (a table cell's shortened address as drawn), where Copy and a quote keep the address whole. */
export function spokenText(markdown: string): string {
  return plainText(markdown, true);
}
