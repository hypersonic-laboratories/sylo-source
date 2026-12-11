/**
 * A Mac that answers Remote's reads over a transcript of the program's own records, for tests: the same numbering and the same pages as the host's reader
 * (`code_session_read`, device-host rule 63) and the edge's `remote_lines` (parseRead), so what a screen does with them is what it does for a real session.
 *
 *   - The host numbers a transcript's RAW lines, from 1, and describes only some of them: a record of the program that says nothing a reader needs (a thinking-only
 *     message, an attachment, a request record) is a number with no line, and a record that says several things (a message with text and tool calls) is ONE number
 *     with several lines. So a page's lines are not the numbers `first` to `cursor`, and the count of lines held is never a line number.
 *   - A page from the end (`last`) or above a line (`before`): the host walks back over raw lines until 60 described records are held (sessions/paging.rs `walk`),
 *     and `first` is the oldest raw line it looked at (1 at the start of the file); the edge keeps the newest records that fit 60 lines whole (apps/edge remote.ts
 *     `takeRowsFromEnd`) and says `first` and `earlier` from the host's `Earlier:` line, or from the first record kept.
 *   - A page after a line: the host looks through at most 240 raw lines after it (`forward`), gives at most 60 described records of them, and its cursor is the last raw
 *     line it looked at (or the last record given, when it cut the page), `more` while raw lines wait; the edge ends a page before a record it cannot carry whole.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { REMOTE_FILE_PART_BYTES } from "@sylo/protocol/client/remote-files";

import type { FilePart, ReadPlace, ReadResult } from "./source";

/** One record of the program's transcript, as its JSONL line parses. */
export type Record_ = Readonly<Record<string, unknown>>;

/** The one argument of a call worth saying: where it works, what it runs, or what it looks for (`harness::tool_summary`). */
function argument(input: unknown): string {
  const given = (input ?? {}) as Record<string, unknown>;
  // one string, split: a lone quoted word that is a Material icon name would count as an icon src uses (scripts/subset-fonts.test.ts)
  for (const name of "file_path path command pattern url description prompt".split(" ")) {
    if (typeof given[name] === "string") return given[name];
  }
  return "";
}

/** A picture a record carries, as the host's `pictures::list` finds it: its media type and name, and where its bytes are (`data` base64 in the line, or a `path` on the computer). */
interface Found {
  readonly media: string;
  readonly name: string;
  readonly data?: string;
  readonly path?: string;
}

const MEDIA = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** The extension of a media type: its subtype, with jpeg as jpg (no lone quoted word here: scripts/subset-fonts.test.ts reads one as an icon name). */
const extOf = (media: string): string => (media === "image/jpeg" ? "jpg" : media.slice(6));

const imageOf = (block: Record<string, unknown>): Found | undefined => {
  const source = block.source as { readonly type?: string; readonly media_type?: string; readonly data?: string } | undefined;
  return block.type === "image" && source?.type === "base64" && MEDIA.has(source.media_type ?? "") && typeof source.data === "string"
    ? { media: source.media_type as string, name: "picture", data: source.data }
    : undefined;
};

/** The note the Sylo Pod adds to a turn it relays to a session: one `Attachment i of n: <name> (<media type>) \u2014 <path>` line for each file. */
const POD_LINE = /^Attachment \d+ of \d+: (.+) \((image\/(?:png|jpeg|gif|webp))\) \u2014 (\/.*)$/;

/** The media a file's extension says (`.jpeg` too), or none: the host serves a file of a `SendUserFile` call only as the picture its name says it is. */
const mediaOfName = (name: string): string | undefined => {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const media = `image/${ext === "jpg" ? "jpeg" : ext}`;
  return MEDIA.has(media) ? media : undefined;
};

/** One `SendUserFile` call of an assistant record: its pictures (the files whose names say they are one, absolute paths only), and its caption. */
interface Sent {
  readonly found: readonly Found[];
  readonly caption: string;
}

const sentOf = (record: Record_): readonly Sent[] => {
  const content = (record.message as { readonly content?: unknown } | undefined)?.content;
  if (record.type !== "assistant" || record.isSidechain === true || !Array.isArray(content)) return [];
  const calls: Sent[] = [];
  for (const block of content as readonly Record<string, unknown>[]) {
    if (block.type !== "tool_use" || block.name !== "SendUserFile") continue;
    const input = (block.input ?? {}) as { readonly files?: unknown; readonly caption?: unknown };
    const found: Found[] = [];
    for (const file of Array.isArray(input.files) ? input.files : []) {
      const media = typeof file === "string" && file.startsWith("/") ? mediaOfName(file) : undefined;
      if (media !== undefined) found.push({ media, name: (file as string).slice((file as string).lastIndexOf("/") + 1), path: file as string });
    }
    if (found.length > 0) calls.push({ found, caption: typeof input.caption === "string" ? input.caption.trim() : "" });
  }
  return calls;
};

/** The pictures of a record, in the host's order (device-host spec, rule 45): a person's turn's own blocks or the Pod's note, then a tool result's; an assistant record's are its `SendUserFile` files. */
export function picturesOf(record: Record_): readonly Found[] {
  const message = record.message as { readonly content?: unknown } | undefined;
  const content = message?.content;
  if (record.type === "assistant")
    return sentOf(record)
      .flatMap((call) => call.found)
      .slice(0, 12);
  if (record.type !== "user" || record.isSidechain === true) return [];
  const found: Found[] = [];
  if (typeof content === "string") {
    const from = (record.origin as { readonly from?: unknown } | undefined)?.from;
    if (record.isMeta === true && typeof from === "string" && from.startsWith("uds:sylo-pod:")) {
      for (const line of content.split("\n")) {
        const pod = POD_LINE.exec(line);
        if (pod) found.push({ media: pod[2] as string, name: pod[1] as string, path: pod[3] as string });
      }
    }
    return found.slice(0, 12);
  }
  if (!Array.isArray(content)) return [];
  const blocks = content as readonly Record<string, unknown>[];
  const results = blocks.filter((block) => block.type === "tool_result");
  if (results.length === 0) {
    for (const block of blocks) {
      const image = imageOf(block);
      if (image) found.push(image);
    }
  }
  for (const result of results) {
    for (const block of Array.isArray(result.content) ? (result.content as readonly Record<string, unknown>[]) : []) {
      const image = imageOf(block);
      if (image) found.push(image);
    }
  }
  return found.slice(0, 12);
}

/** The picture blocks a record says after its own (rule 45): `picture: <line> <n> <media type> <name>`, the line being the transcript's own number. */
function pictureBlocks(record: Record_, number: number): string[] {
  return picturesOf(record).map((found, index) => {
    const name = found.name.includes(".") ? found.name : `${found.name}.${extOf(found.media)}`;
    return `picture: ${number} ${index + 1} ${found.media} ${name}`;
  });
}

/** The words of a Pod relay's turn: what stands before its note about the attachments (the note's own lines are the pictures, drawn as tiles). */
function withoutNote(words: string): string {
  const note = words.indexOf("\n\n[Sylo attached");
  return (note < 0 ? words : words.slice(0, note)).trim();
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? (content as readonly Record<string, unknown>[]).flatMap((block) => (block.type === "text" ? [String(block.text)] : [])).join(" ")
    : String(content);

/** The line the receiving program puts before the words of a message a peer sent, and the paragraph after them (host-core `code/sessions/said.rs`). */
const PREAMBLE = "Another Claude session sent a message:\n";
const TRAILER = "\n\nThis came from another Claude session";

/** A line that opens another session's envelope: `<agent-message ...>`, `<teammate-message ...>`, any tag whose name has a dash. */
function envelopeLine(line: string): boolean {
  const tag = line.trim().match(/^<([A-Za-z0-9_-]*)([ >\n]|$)/u);
  return tag !== null && (tag[1] as string).includes("-");
}

/** What the person said through a peer: a turn marked `isMeta` from a peer, framed as the receiver frames it, whose body is not another session's envelope. */
function relayed(record: Record_, content: unknown): string | undefined {
  const origin = record.origin as { readonly kind?: unknown } | undefined;
  if (origin?.kind !== "peer" || typeof content !== "string" || !content.startsWith(PREAMBLE)) return undefined;
  const body = content.slice(PREAMBLE.length);
  if (body.trimStart().startsWith("<") || body.split("\n").some(envelopeLine)) return undefined;
  const end = body.indexOf(TRAILER);
  const words = (end < 0 ? body : body.slice(0, end)).trim();
  return words === "" ? undefined : words;
}

/**
 * What a record says in the host's words, one string for each thing it says, none for a record that says nothing a reader needs. `number` is the record's raw line
 * number, which a picture block carries (the transcript's lines are not numbered for the reader otherwise).
 */
export function said(record: Record_, number = 0): readonly string[] {
  const message = record.message as { readonly content?: unknown } | undefined;
  const content = message?.content;
  if (record.type === "assistant" && Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content as readonly Record<string, unknown>[]) {
      if (block.type === "text") parts.push(`says: ${String(block.text)}`);
      else if (block.type === "tool_use") parts.push(`uses ${String(block.name)}: ${argument(block.input)}`);
    }
    // the files a SendUserFile call handed over: one `sent:` block for each call (which of the record's pictures are its, and its caption), then the picture blocks
    let at = 1;
    const sent = sentOf(record).flatMap((call) => {
      const first = at;
      at += call.found.length;
      return first > 12
        ? []
        : [`sent: ${first} ${Math.min(call.found.length, 13 - first)}${call.caption === "" ? "" : ` ${call.caption.replaceAll("\n", "\u2028")}`}`];
    });
    return [...parts, ...sent, ...pictureBlocks(record, number)];
  }
  if (record.type === "user") {
    // every turn the program wrote itself (`isMeta`) is its own, but for the words the person handed to the session through a peer
    if (record.isMeta === true) {
      const words = relayed(record, content);
      if (words === undefined) return [];
      const pictures = pictureBlocks(record, number);
      return [`you said: ${pictures.length > 0 ? withoutNote(words) : words}`, ...pictures];
    }
    if (typeof content === "string") return content.trimStart().startsWith("<") || content.startsWith(PREAMBLE) ? [] : [`you said: ${content}`];
    if (Array.isArray(content)) {
      const blocks = content as readonly Record<string, unknown>[];
      const results = blocks.filter((block) => block.type === "tool_result");
      if (results.length > 0) {
        return [...results.map((block) => `tool returned: ${textOf(block.content)}`), ...pictureBlocks(record, number)];
      }
      // a typed turn: `[picture]` for each picture, then the words
      const markers = blocks.filter((block) => block.type === "image").map(() => "[picture]");
      const words = textOf(blocks.filter((block) => block.type === "text"));
      const spoken = [...markers, words].filter((part) => part !== "").join(" ");
      return spoken === "" ? [] : [`you said: ${spoken}`, ...pictureBlocks(record, number)];
    }
  }
  return [];
}

export interface TranscriptHost {
  /** Answers a read as the Mac and the edge do. */
  readonly read: (place: ReadPlace | { readonly after: number }) => ReadResult;
  /** Every thing the transcript says, in order: what a screen must show once each. */
  readonly everything: () => readonly string[];
  /**
   * Part `part` of picture `n` of raw line `line`, as `code_session_picture` answers (device-host spec): a picture in the line's own blocks is served from them, one the
   * Pod's note names from `files` (by its path), and a path with no file there is `not_found`. The name is `picture-<n>.<ext>`, never a path.
   */
  readonly picture: (line: number, n: number, part: number) => FilePart;
}

const fromBase64 = (data: string): Uint8Array => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

/** One described record: its raw line number and the lines it says. */
interface Event {
  readonly number: number;
  readonly lines: readonly string[];
}

/** The most raw lines a read after a line looks through (the host's `MAX_LINES * 4`, sessions/paging.rs), and the most described records and lines a page holds. */
const RAW = 240;
const EVENTS = 60;

/** A host over `records`, which the caller may keep adding to (the program is still writing). */
export function transcriptHost(records: Record_[], files: Readonly<Record<string, Uint8Array>> = {}): TranscriptHost {
  const said_ = (number: number): readonly string[] => said(records[number - 1] as Record_, number);
  /** The described records of the raw lines `from` to `to` (1-based, inclusive), oldest first. */
  const events = (from: number, to: number): Event[] => {
    const found: Event[] = [];
    for (let number = Math.max(1, from); number <= to; number += 1) {
      const lines = said_(number);
      if (lines.length > 0) found.push({ number, lines });
    }
    return found;
  };
  /** The edge's fitting of events to a page of 60 lines: the newest that fit whole (a page from the end), or the oldest (a page after a line). */
  const fit = (all: readonly Event[], newest: boolean): Event[] => {
    const kept: Event[] = [];
    let count = 0;
    for (const event of newest ? [...all].reverse() : all) {
      if (count + event.lines.length > EVENTS && kept.length > 0) break;
      if (newest) kept.unshift(event);
      else kept.push(event);
      count += event.lines.length;
    }
    return kept;
  };
  return {
    picture: (line, n, part) => {
      const record = records[line - 1];
      const found = record === undefined ? undefined : picturesOf(record)[n - 1];
      if (found === undefined) return { ok: false, code: "not_found" };
      const bytes = found.data !== undefined ? fromBase64(found.data) : found.path === undefined ? undefined : files[found.path];
      if (bytes === undefined) return { ok: false, code: "not_found" };
      const parts = Math.max(1, Math.ceil(bytes.length / REMOTE_FILE_PART_BYTES));
      if (part < 1 || part > parts) return { ok: false, code: "failed", detail: "part" };
      const slice = bytes.subarray((part - 1) * REMOTE_FILE_PART_BYTES, part * REMOTE_FILE_PART_BYTES);
      return { ok: true, name: `picture-${n}.${extOf(found.media)}`, size: bytes.length, part, parts, data: encodeBase64url(slice) };
    },
    everything: () => events(1, records.length).flatMap((event) => event.lines),
    read: (place) => {
      const end = records.length;
      if ("after" in place) {
        // the host looks through at most 240 raw lines after the line, gives at most 60 described records of them, and says where it stopped looking
        const stop = Math.min(end, place.after + RAW);
        const looked = events(place.after + 1, stop);
        const given = looked.slice(0, EVENTS);
        const cutByHost = looked.length > EVENTS;
        const hostCursor = cutByHost ? (given.at(-1)?.number ?? place.after) : stop;
        const hostMore = cutByHost || stop < end;
        // the edge carries events whole, up to 60 lines, and ends the page before one it cannot carry
        const taken = fit(given, false);
        const cutByEdge = taken.length < given.length;
        const cursor = cutByEdge ? Math.max(place.after, taken.at(-1)?.number ?? place.after) : Math.max(place.after, hostCursor);
        return { lines: taken.flatMap((event) => event.lines), cursor, state: "working", more: cutByEdge || hostMore };
      }
      // a page from the end or above a line: the host walks back over raw lines until 60 described records are held; `first` is the oldest raw line it looked at
      const top = "before" in place ? place.before - 1 : end;
      const held: Event[] = [];
      let first = top + 1;
      let reachedStart = true;
      for (let number = top; number >= 1; number -= 1) {
        const lines = said_(number);
        if (lines.length > 0 && held.length >= EVENTS) {
          reachedStart = false;
          break;
        }
        if (lines.length > 0) held.unshift({ number, lines });
        first = number;
      }
      const kept = fit(held, true);
      const dropped = kept.length < held.length;
      const earlier = !reachedStart || first > 1;
      // what the edge says of where the page above ends: the host's `Earlier:` line (only when lines lie above), or the first record kept
      const above = earlier ? first : undefined;
      const shown = dropped ? (kept[0]?.number ?? above ?? 1) : Math.min(above ?? Number.MAX_SAFE_INTEGER, kept[0]?.number ?? Number.MAX_SAFE_INTEGER);
      return {
        lines: kept.flatMap((event) => event.lines),
        cursor: end,
        state: "working",
        more: false,
        first: Math.max(1, Number.isSafeInteger(shown) ? shown : 1),
        earlier: dropped || above !== undefined,
      };
    },
  };
}
