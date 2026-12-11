// Replies that quote a message (the client protocol, rule 261). The protocol carries plain text, so a reply's quote travels in it: a message
// that opens with `> ` lines, a blank line, then words of its own answers the message those lines quote. The person's replies have come this
// way since the app's Reply; your Sylo's come the same way, so every device draws both alike and an older one shows Markdown's quote.
//
// This file is how the loop reads and writes that shape: the app's `features/chat/reply.ts` writes the person's, and the two agree on it.
//
//   splitQuoted("> I found 4 flights…\n\nWhich is cheapest?")   // { quote: "I found 4 flights…", body: "Which is cheapest?" }
//   quoteOf("**Booked** for 8.")                              // "Booked for 8."
//   withQuote("Booked for 8.", "thanks")                      // "> Booked for 8.\n\nthanks"

/** How much of a message a reply quotes, in UTF-16 units: enough to know which one. The app's `QUOTE_MAX`. */
export const QUOTE_MAX = 200;

/** A message read back: the words it quotes, if it opens with a quote followed by words of its own, and those words. */
export interface Quoted {
  readonly quote: string | undefined;
  readonly body: string;
}

const QUOTED = /^((?:> ?[^\n]*\n)+)\n+([\s\S]*\S[\s\S]*)$/;

/** `text` as a reply: the quote it opens with and its own words, or no quote when it doesn't open with one followed by words. */
export function splitQuoted(text: string): Quoted {
  const match = text.match(QUOTED);
  if (!match) {
    return { quote: undefined, body: text };
  }
  const quote = (match[1] ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.replace(/^> ?/, ""))
    .join("\n")
    .trim();
  return quote === "" ? { quote: undefined, body: text } : { quote, body: (match[2] ?? "").trim() };
}

/** A message's own words, without the quote it opens with. */
export function bodyOf(text: string): string {
  return splitQuoted(text).body;
}

/** The part of a message's own words a reply quotes: on one line, without Markdown, cut at a word with "…" past `QUOTE_MAX`. */
export function quoteOf(text: string): string {
  const flat = plainWords(bodyOf(text));
  if (flat.length <= QUOTE_MAX) {
    return flat;
  }
  const cut = flat.slice(0, QUOTE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > QUOTE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?]+$/, "")}…`;
}

/** `body` as a reply quoting `quote`: the quote's lines first, each opened with `> `, a blank line, then the words. */
export function withQuote(quote: string, body: string): string {
  return `${quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\n${body}`;
}

/** Words without Markdown's marks, on one line: what a reply quotes, and what a quote is matched by. */
export function plainWords(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?!\s)([^_\n]+?)_(?![\w_])/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^(\s*)[-*+]\s+/gm, "$1• ")
    .replace(/\s+/g, " ")
    .trim();
}

/** `text` as words are compared: plain, in lower case, its quotation marks and apostrophes alike, and the "…" a cut quote ends in gone. */
function comparable(text: string): string {
  return plainWords(text)
    .toLowerCase()
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‘’`]/g, "'")
    .replace(/…$/, "")
    .trim();
}

/** Whether `quote`, as a reply quotes a message, is the start of `text`'s own words: the message the reply answers. */
export function quotes(quote: string, text: string): boolean {
  const start = comparable(quote);
  return start !== "" && comparable(bodyOf(text)).startsWith(start);
}

/**
 * Whether `quote` is how a reply to the message `text` quotes it. The apps quote a message's whole words when they fit (`QUOTE_MAX`) and cut a longer
 * one with "…", so a quote without the "…" names the message whose whole words it is, and one with it the message whose words it opens.
 */
export function quotesMessage(quote: string, text: string): boolean {
  return quote.trimEnd().endsWith("…") ? quotes(quote, text) : comparable(quote) !== "" && comparable(bodyOf(text)) === comparable(quote);
}

/**
 * Whether `quote` is the line a reference chip puts over a message (the app's `referenceQuote`: "About this task: Fix the build"), which is no
 * message's quote: what the message is about, and it names none. Read by its shape, not by the kinds of thing there are (a kind may be two words: "hub item").
 */
export function isReferenceQuote(quote: string): boolean {
  return /^About this \p{L}+(?: \p{L}+)?: \S/u.test(quote);
}

/**
 * `text` as a run reads it in its mail: without the line a reply aimed at the run opens with ("> About this task: Fix the build", the app's `aboutTask`: the run is that
 * task and needs no telling), so the title the line names, written by a model, is never taken for the person's words. Only that line: a reply's own quote, a chip about
 * a fact or a document, and any other message are left as they are.
 */
export function withoutTaskReference(text: string): string {
  const { quote, body } = splitQuoted(text);
  return quote !== undefined && /^About this task: \S/u.test(quote) && !quote.includes("\n") ? body : text;
}

/** Whether `words`, a few the model gave, are among `text`'s own words, whatever their case and marks. */
export function holdsWords(text: string, words: string): boolean {
  const wanted = comparable(words);
  return wanted !== "" && comparable(bodyOf(text)).includes(wanted);
}
