// An email as your Sylo writes one (RFC 5322, MIME and RFC 2047): plain text in UTF-8 and, when it carries files, each as its own base64 part
// (RFC 2046, RFC 2231), with headers built only from plain addresses, our own words and encoded text, so nothing a subject, a recipient, a file's
// name or another message's header holds can add a header or a recipient.

const CRLF = "\r\n";
/** The longest header line written unfolded (RFC 5322, section 2.1.1). */
const LINE = 78;
// RFC 5322's atext: what a dot-atom's local part holds. Never a space, comma, quote, angle bracket, parenthesis, colon, semicolon or backslash.
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LOCAL_PART = new RegExp(`^${ATOM}(?:\\.${ATOM})*$`);
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
// A msg-id as RFC 5322 writes one, `<left@right>`, in visible ASCII: what another message's Message-ID and References are read for.
const MESSAGE_ID = /<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>/g;
/** The most references a reply carries on: the newest, as RFC 5322 suggests trimming the oldest. */
const MAX_REFERENCES = 20;
/**
 * The bytes of UTF-8 an encoded word of RFC 2047 holds: 52 characters of base64 and 12 of framing, so the first line, `Subject: ` and a word, is
 * 73 characters, within the 76 RFC 2047 (section 2) allows a line that holds an encoded word, and each line folded after it 65.
 */
const ENCODED_WORD_BYTES = 39;
/** The characters of base64 on a line of a body (RFC 2045, section 6.8). */
const BASE64_LINE = 76;
/** The characters RFC 2231 leaves unencoded in a parameter's value: RFC 2616's token characters other than `*`, `'` and `%`. */
const ATTRIBUTE_CHAR = /^[A-Za-z0-9!#$&+.^_`|~-]$/;
/** The longest piece of an encoded parameter value, in characters, which with its name fits a 78-character line. */
const PIECE = 44;

/**
 * One plain address, `local@domain` (connectors spec, rule 30): a dot-atom local part of at most 64 characters, and a domain of at least two
 * labels of ASCII letters, digits and hyphens, at most 254 characters in all. So one handle can never hide a second recipient or a display name.
 */
export function isPlainAddress(text: string): boolean {
  const at = text.indexOf("@");
  if (text.length > 254 || at <= 0 || at !== text.lastIndexOf("@")) {
    return false;
  }
  const local = text.slice(0, at);
  const labels = text.slice(at + 1).split(".");
  return local.length <= 64 && LOCAL_PART.test(local) && labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label));
}

/** A file to send with an email: the name and media type the person approved, and its bytes. */
export interface OutgoingAttachment {
  readonly name: string;
  readonly media: string;
  readonly bytes: Uint8Array;
}

/** An email to write: who it's from, to and copied to (plain addresses), its subject and text, the files it carries, and the message it answers. */
export interface OutgoingMessage {
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly attachments?: readonly OutgoingAttachment[];
  readonly reply?: ReplyHeaders;
}

/** What answering a message adds (RFC 5322, section 3.6.4): its Message-ID, and the references it carried on, oldest first. */
export interface ReplyHeaders {
  readonly inReplyTo: string;
  readonly references: readonly string[];
}

/**
 * The message in RFC 5322's form, lines ending CRLF: `From`, `To`, `Cc`, `Subject` (RFC 2047 when it isn't plain ASCII), `In-Reply-To` and
 * `References` for a reply, and the whole text as `text/plain` in UTF-8, in base64. With attachments the message is `multipart/mixed`: that text
 * part, then each file as a base64 part under its name. Throws for an address that isn't plain: a caller's bug.
 */
export function buildMessage(message: OutgoingMessage): string {
  return pieces(message)
    .map((piece) => (typeof piece === "string" ? piece : base64Lines(piece.file)))
    .join("");
}

/**
 * The same message as bytes (`buildMessage` is all ASCII), made into one buffer of exactly its size with each file's base64 written straight
 * into it: an email of 18000000 bytes of files costs the 24.6 MB it is, not several copies of that. `before` and `after` are written around it,
 * for an upload that wraps the message.
 */
export function buildBytes(message: OutgoingMessage, around: { readonly before?: string; readonly after?: string } = {}): Uint8Array {
  const encoder = new TextEncoder();
  const written = [...(around.before === undefined ? [] : [around.before]), ...pieces(message), ...(around.after === undefined ? [] : [around.after])];
  const encoded = written.map((piece) => (typeof piece === "string" ? encoder.encode(piece) : piece));
  const size = encoded.reduce((total, piece) => total + (isFile(piece) ? base64LinesLength(piece.file.length) : piece.length), 0);
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const piece of encoded) {
    if (isFile(piece)) {
      at += base64LinesInto(piece.file, bytes.subarray(at));
    } else {
      bytes.set(piece, at);
      at += piece.length;
    }
  }
  return bytes;
}

function isFile(piece: Uint8Array | { readonly file: Uint8Array }): piece is { readonly file: Uint8Array } {
  return !(piece instanceof Uint8Array);
}

/** A message in order: its text, and the bytes of each file, which are written as base64 lines. */
type Piece = string | { readonly file: Uint8Array };

function pieces(message: OutgoingMessage): Piece[] {
  const headers = messageHeaders(message);
  const text = textPart(message.text);
  const files = message.attachments ?? [];
  if (files.length === 0) {
    headers.push("MIME-Version: 1.0", ...text.headers);
    return [`${headers.join(CRLF)}${CRLF}${CRLF}${text.body}`];
  }
  const parts = [text, ...files.map(attachmentPart)];
  const boundary = freshBoundary(parts);
  headers.push("MIME-Version: 1.0", headerWithParameters("Content-Type", "multipart/mixed", [`boundary="${boundary}"`]));
  const written: Piece[] = [`${headers.join(CRLF)}${CRLF}${CRLF}`];
  for (const part of parts) {
    written.push(`--${boundary}${CRLF}${part.headers.join(CRLF)}${CRLF}${CRLF}`, bodyPiece(part.body));
  }
  written.push(`--${boundary}--${CRLF}`);
  return written;
}

/** A part's body as a piece; a part of no bytes still has its blank line, since the CRLF before a delimiter belongs to the delimiter. */
function bodyPiece(body: string | Uint8Array): Piece {
  if (body.length === 0) {
    return CRLF;
  }
  return typeof body === "string" ? body : { file: body };
}

function messageHeaders(message: OutgoingMessage): string[] {
  for (const address of [message.from, ...message.to, ...message.cc]) {
    if (!isPlainAddress(address)) {
      throw new Error("an email's address isn't one plain address");
    }
  }
  const headers = [`From: ${message.from}`, folded("To:", message.to, ",")];
  if (message.cc.length > 0) {
    headers.push(folded("Cc:", message.cc, ","));
  }
  if (message.subject !== "") {
    headers.push(`Subject: ${headerText(message.subject)}`);
  }
  if (message.reply !== undefined) {
    headers.push(`In-Reply-To: ${message.reply.inReplyTo}`, folded("References:", [...message.reply.references, message.reply.inReplyTo], ""));
  }
  return headers;
}

// biome-ignore lint/security/noSecrets: the base64 alphabet, which the rule reads as random.
const STANDARD = new TextEncoder().encode("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");

/** The bytes `base64LinesInto` writes for `length` bytes of input. */
function base64LinesLength(length: number): number {
  const characters = Math.ceil(length / 3) * 4;
  return characters + 2 * Math.ceil(characters / BASE64_LINE);
}

/** `input` in base64 (RFC 4648, section 4) as ASCII in `output`, 76 characters and a CRLF to a line, the last line too; how many bytes it wrote. */
function base64LinesInto(input: Uint8Array, output: Uint8Array): number {
  let written = 0;
  let line = 0;
  for (let at = 0; at < input.length; at += 3) {
    const [first = 0, second = 0, third = 0] = [input[at], input[at + 1], input[at + 2]];
    const left = input.length - at;
    output[written++] = STANDARD[first >> 2] ?? 0;
    output[written++] = STANDARD[((first & 3) << 4) | (second >> 4)] ?? 0;
    output[written++] = left > 1 ? (STANDARD[((second & 15) << 2) | (third >> 6)] ?? 0) : 0x3d;
    output[written++] = left > 2 ? (STANDARD[third & 63] ?? 0) : 0x3d;
    line += 4;
    if (line === BASE64_LINE) {
      output[written++] = 0x0d;
      output[written++] = 0x0a;
      line = 0;
    }
  }
  if (line > 0) {
    output[written++] = 0x0d;
    output[written++] = 0x0a;
  }
  return written;
}

interface Part {
  readonly headers: readonly string[];
  /** The body: base64 lines each ending CRLF, or a file's bytes, written as such when the message is. */
  readonly body: string | Uint8Array;
}

function textPart(text: string): Part & { readonly body: string } {
  const body = base64Lines(new TextEncoder().encode(text.replace(/\r\n|\r|\n/g, CRLF)));
  return { headers: ['Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64"], body };
}

/** A file's part: its type and name, as an attachment, in base64. The name is the approved one with controls and path separators made `_`. */
function attachmentPart(file: OutgoingAttachment): Part {
  const name = safeFileName(file.name);
  return {
    headers: [
      headerWithParameters("Content-Type", mediaType(file.media), parameter("name", name)),
      headerWithParameters("Content-Disposition", "attachment", parameter("filename", name)),
      "Content-Transfer-Encoding: base64",
    ],
    body: file.bytes,
  };
}

/** A boundary (RFC 2046, section 5.1.1) no part holds: random, and with `_`, which base64 never writes, so no line of a body has it; the headers are checked. */
function freshBoundary(parts: readonly Part[]): string {
  for (;;) {
    const random = crypto.getRandomValues(new Uint8Array(16));
    const boundary = `=_Sylo_${Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    if (!parts.some((part) => part.headers.some((header) => header.includes(boundary)))) {
      return boundary;
    }
  }
}

/** `bytes` in base64, 76 characters to a line and every line ending CRLF; nothing for no bytes. */
function base64Lines(bytes: Uint8Array): string {
  const encoded = base64(bytes);
  const lines: string[] = [];
  for (let start = 0; start < encoded.length; start += BASE64_LINE) {
    lines.push(encoded.slice(start, start + BASE64_LINE), CRLF);
  }
  return lines.join("");
}

/** A media type as `type/subtype` in RFC 2045's tokens, its parameters dropped; anything else is `application/octet-stream`. */
export function mediaType(media: string): string {
  const [essence = ""] = media.split(";");
  const type = essence.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(type) && type.length <= 127 ? type : "application/octet-stream";
}

/** A file's name as one line of text that is no path: controls, format characters (a right-to-left override, say), line and path separators become `_`. */
export function safeFileName(name: string): string {
  const safe = name.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}/\\]/gu, "_").trim();
  return safe === "" ? "file" : safe;
}

/**
 * A header parameter written for every reader: a name that is printable ASCII as a quoted string, with `\` and `"` escaped; any other as RFC 2047
 * encoded words in a quoted string (what older readers take) and then as RFC 2231's `name*` in UTF-8, percent-encoded (and in numbered pieces
 * when it is long), as modern clients write one. So no name holds a character that ends a line, a parameter or a quote.
 */
function parameter(name: string, value: string): string[] {
  if (/^[\x20-\x7e]*$/.test(value)) {
    return [`${name}="${value.replace(/[\\"]/g, "\\$&")}"`];
  }
  const encoded = Array.from(new TextEncoder().encode(value), (byte) => {
    const character = String.fromCharCode(byte);
    return ATTRIBUTE_CHAR.test(character) ? character : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");
  const words = `${name}="${headerText(value)}"`;
  if (encoded.length <= PIECE) {
    return [words, `${name}*=UTF-8''${encoded}`];
  }
  // Never in the middle of a percent-encoded byte.
  const chunks: string[] = [];
  let current = "";
  for (const unit of encoded.match(/%[0-9A-F]{2}|./g) ?? []) {
    if (current.length + unit.length > PIECE) {
      chunks.push(current);
      current = "";
    }
    current += unit;
  }
  chunks.push(current);
  return [words, ...chunks.map((each, index) => `${name}*${index}*=${index === 0 ? "UTF-8''" : ""}${each}`)];
}

/** `name: value; parameter; ...`, folded onto a line of its own for a parameter that would pass 78 characters (RFC 5322, section 2.2.3). */
function headerWithParameters(name: string, value: string, parameters: readonly string[]): string {
  let line = `${name}: ${value}`;
  let header = "";
  for (const each of parameters) {
    if (line.length + 2 + each.length > LINE) {
      header += `${line};${CRLF}`;
      line = ` ${each}`;
    } else {
      line += `; ${each}`;
    }
  }
  return header + line;
}

/** A reply's headers from the answered message's `Message-ID` and `References`, as its provider gave them: undefined without a Message-ID. */
export function replyHeaders(messageId: string | undefined, references: string | undefined): ReplyHeaders | undefined {
  const [inReplyTo] = (messageId ?? "").match(MESSAGE_ID) ?? [];
  if (inReplyTo === undefined) {
    return undefined;
  }
  const carried = ((references ?? "").match(MESSAGE_ID) ?? []).filter((id) => id !== inReplyTo);
  return { inReplyTo, references: carried.slice(-(MAX_REFERENCES - 1)) };
}

/**
 * The plain addresses an address header (To, Cc, From, Reply-To) names, lower case: each entry of the comma-separated list is its angle-bracketed
 * address when it has one, else its whole text, and an entry that is not one plain address (a group, a malformed value) names no one. Display names are
 * dropped and quoted commas do not split an entry, so a name can never pass for an address.
 */
export function addressesIn(header: string): string[] {
  const entries: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const char of header) {
    if (char === '"' && !angle) {
      quoted = !quoted;
    } else if (!quoted && char === "<") {
      angle = true;
    } else if (!quoted && char === ">") {
      angle = false;
    }
    if (char === "," && !quoted && !angle) {
      entries.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  entries.push(current);
  const found = entries.flatMap((entry) => {
    const text = entry.trim();
    const open = text.lastIndexOf("<");
    const address = (open >= 0 && text.endsWith(">") ? text.slice(open + 1, -1) : text).trim().toLowerCase();
    return isPlainAddress(address) ? [address] : [];
  });
  return [...new Set(found)];
}

/** A header's text as written: as it is when it's visible ASCII and can't pass for an encoded word, else RFC 2047's encoded words. */
export function headerText(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text) && !text.includes("=?")) {
    return text;
  }
  const words: string[] = [];
  let chunk: number[] = [];
  const encoder = new TextEncoder();
  for (const character of text) {
    const bytes = encoder.encode(character);
    if (chunk.length + bytes.length > ENCODED_WORD_BYTES) {
      words.push(encodedWord(chunk));
      chunk = [];
    }
    chunk.push(...bytes);
  }
  if (chunk.length > 0) {
    words.push(encodedWord(chunk));
  }
  return words.join(`${CRLF} `);
}

/** `bytes` in base64 (RFC 4648, section 4). */
export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/** `bytes` in base64url without padding (RFC 4648, section 5), as Gmail takes a raw message. */
export function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The bytes of base64 or base64url text, padded or not; undefined for text that is neither. */
export function fromBase64(text: string): Uint8Array | undefined {
  const plain = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(plain) || plain.length % 4 === 1) {
    return undefined;
  }
  const binary = atob(plain.padEnd(Math.ceil(plain.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodedWord(bytes: readonly number[]): string {
  return `=?UTF-8?B?${base64(Uint8Array.from(bytes))}?=`;
}

/** A header of `items` joined by `separator` and a space, folded onto one item per line when the line would pass 78 characters. */
function folded(name: string, items: readonly string[], separator: string): string {
  const line = `${name} ${items.join(`${separator} `)}`;
  return line.length <= LINE ? line : `${name} ${items.join(`${separator}${CRLF} `)}`;
}
