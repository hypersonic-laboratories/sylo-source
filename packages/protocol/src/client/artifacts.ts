// The documents your Sylo writes (the client protocol, rules 427 to 446): Markdown reports and the like, which a card in the conversation opens in a
// reader. This file is what the frames and the server share: the shape of a document's reference, its limits, the checks a title and a body pass
// before they are kept, and the excerpt a card shows.
//
// A document is the person's content: its title, its excerpt and its body travel only in frames to the person's own connections and sealed in
// their store, never in a log line, an error report, diagnostics, a push notification or analytics. Logs hold counts and codes (rule 445).
import * as z from "zod";
import { utf8Length } from "../json.ts";
import { thumbRefSchema } from "./library-thumbs.ts";

/** The kinds of library item: a document your Sylo wrote, and from minor 99 a picture it made (rule 910). A client shows a kind it doesn't know as a plain file row. */
export const artifactKinds = ["document", "picture"] as const;
/**
 * What a library item's body is: Markdown or, from minor 141, a web page (`html`, rules 985 and 986) for a document, and a WebP for a picture.
 * A client draws a document as what its format says; an older connection is sent an `html` one as `md`, its source as text, as before.
 */
export const artifactFormats = ["md", "webp", "html"] as const;
export type ArtifactFormat = (typeof artifactFormats)[number];
/** The minor from which a document may be a web page, `format` `html` (rules 985 and 986); a connection below it is sent one as `md`. */
export const HTML_DOCUMENT_MINOR = 141;
/** The minor from which a picture is a library item (rules 910 to 914); a connection below it is sent none. */
export const PICTURE_MINOR = 99;
/** The most pictures one turn or run makes (commands spec, rule 201). */
export const MAX_PICTURES_PER_WORK = 4;
/** Where a document is: being written, finished, or left unfinished because the work that wrote it failed or was stopped (rule 431). */
export const artifactStates = ["writing", "ready", "failed"] as const;
/** Why a list, a read or an op was refused, in the order the server checks (rule 441). A later minor may add to them. */
export const artifactCodes = ["no_keys", "busy", "unavailable", "not_found"] as const;
export const artifactOutcomes = ["done", "refused"] as const;
/** What an `artifact_result` may also say to a connection that said `doc_trash`: a delete that named a document not in Trash. */
export const artifactResultCodes = [...artifactCodes, "invalid"] as const;

/** The most bytes of one body, in UTF-8 (rule 429). */
export const MAX_ARTIFACT_BYTES = 1_048_576;
/** The longest title, in code points (rule 428). */
export const MAX_ARTIFACT_TITLE = 120;
/** The longest excerpt, in code points (rule 428). */
export const MAX_ARTIFACT_EXCERPT = 600;
/** The most references one `artifacts_page` lists, and the most one message carries (rules 434 and 435). */
export const MAX_ARTIFACT_PAGE = 30;
export const MAX_MESSAGE_ARTIFACTS = 4;
/**
 * The most documents and pictures a person keeps, and the most bytes of body together (rules 430 and 913). Nothing is let go to make room, so these are
 * where a Library is full: 600 items are twenty pages of `artifacts_list` (a client derives how many pages it reads from this cap, and asks a `busy` page again after a wait), and
 * 256 MiB is about 730 pictures at their usual ~350 KB, so the count is met first by pictures and the bytes by long documents.
 */
export const MAX_ARTIFACTS = 600;
export const MAX_ARTIFACTS_TOTAL_BYTES = 268_435_456;
/** The most body bytes one picture takes: its WebP of at most 512 KiB, in base64. Room for a picture is checked at this size before it is made and paid for. */
export const MAX_PICTURE_ARTIFACT_BYTES = Math.ceil((512 * 1024 * 4) / 3);
/** The most new documents one turn or run writes (rule 430). */
export const MAX_ARTIFACTS_PER_WORK = 5;
/**
 * The largest `artifact_body`, in UTF-8 bytes (rule 437): a body of the largest size with every byte a quote, a backslash or a line break, the
 * widest JSON makes one of them (two bytes each; the body holds no other control character), is 2,097,152 bytes, and the frame's other members
 * take well under the 262,144 left. Every other frame stays within the usual limit, or within the article limit.
 */
export const MAX_ARTIFACT_BODY_FRAME_BYTES = 2_359_296;
/** How many `artifacts_list` and `artifact_get` a connection may send in a minute (rule 438): no pacing. */
export const ARTIFACT_READS_PER_MINUTE = Number.POSITIVE_INFINITY;

/** A document's id (rule 427): 22 characters of the base64url alphabet, made by the server and never reused. */
export const ARTIFACT_ID = /^[A-Za-z0-9_-]{22}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// A control character other than a tab or a line feed: a body holds none (rule 429).
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them.
const BODY_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;
const BREAKS_ALL = /[\p{Cc}\u2028\u2029]/gu;

/** The UTF-8 size of `text`, in bytes. */
export function artifactBytes(text: string): number {
  return utf8Length(text);
}

/**
 * Turns any text into a title (rule 428): control characters and separators become spaces, runs of white space one space, and a title over 120 code
 * points is cut by `cutTitle`: at a word, with a closing "…", so no title ends in half a word ("cozy and frien").
 * Undefined when nothing is left, which refuses the document.
 */
export function artifactTitle(text: string): string | undefined {
  const flat = text.toWellFormed().replace(BREAKS_ALL, " ").replace(/\s+/gu, " ").trim();
  const cut = cutTitle(flat);
  return cut === "" ? undefined : cut;
}

/** The cut stays within this share of the longest title: a title with no space in its last 40% (CJK, Thai, a web address) is cut at a word or letter boundary instead. */
const WORD_CUT_FLOOR = 0.6;

/** How many code points past the limit are looked at when a title is cut where there is no space (enough to see whether the cut would split a letter's cluster). */
const LOOKAHEAD = 32;

type Segment = { readonly segment: string; readonly isWordLike?: boolean };
type SegmenterClass = new (locales: undefined, options: { granularity: "grapheme" | "word" }) => { segment(input: string): Iterable<Segment> };
/** `Intl.Segmenter` where the runtime has it (Workers, browsers; Hermes may not): the cut then follows the language's own word and letter boundaries. */
const Segmenter: SegmenterClass | undefined = typeof Intl === "undefined" ? undefined : (Reflect.get(Intl, "Segmenter") as SegmenterClass | undefined);

const EXTENDS = /^(?:\p{M}|\u200D|[\uFE00-\uFE0F]|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}])$/u;
const REGIONAL = /^\p{Regional_Indicator}$/u;

/**
 * The letters (grapheme clusters) of `text`. Without `Intl.Segmenter` a cluster is a code point plus what attaches to it: combining marks, variation
 * selectors, skin-tone modifiers, tag characters, whatever a zero width joiner joins to, and a flag's two regional indicators.
 */
function clusters(text: string): string[] {
  if (Segmenter !== undefined) {
    return [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
  }
  const out: string[] = [];
  for (const point of text) {
    const last = out.length - 1;
    const joins =
      last >= 0 &&
      (EXTENDS.test(point) || out[last]?.endsWith("\u200D") || (REGIONAL.test(point) && [...(out[last] ?? "")].length === 1 && REGIONAL.test(out[last] ?? "")));
    if (joins) {
      out[last] += point;
    } else {
      out.push(point);
    }
  }
  return out;
}

/** The code point counts at which `text` can be cut (the start of a word, or the start of a letter): the cut never falls inside a cluster. */
function cutPoints(text: string, granularity: "grapheme" | "word"): number[] {
  const parts =
    granularity === "word" && Segmenter !== undefined ? [...new Segmenter(undefined, { granularity }).segment(text)].map((s) => s.segment) : clusters(text);
  const at: number[] = [];
  let count = 0;
  for (const part of parts) {
    count += [...part].length;
    at.push(count);
  }
  return at;
}

/**
 * A title with no space to cut at (CJK, Thai, a web address): cut at the last word boundary that keeps most of it (the last 40% at most is lost), else at the
 * last whole letter that fits. Always ends in "…", so the cut is never invisible.
 */
function cutUnbroken(points: readonly string[], max: number): string {
  const head = points.slice(0, max + LOOKAHEAD).join("");
  const room = max - 1;
  const floor = Math.floor(max * WORD_CUT_FLOOR);
  const words = cutPoints(head, "word").filter((n) => n >= floor && n <= room);
  const at = words.length > 0 ? Math.max(...words) : Math.max(0, ...cutPoints(head, "grapheme").filter((n) => n <= room));
  return `${points.slice(0, at).join("").trimEnd()}\u2026`;
}

/**
 * One line of at most `MAX_ARTIFACT_TITLE` code points, as it is: a longer one is cut at the last space that leaves room for a closing "…" (the
 * words before it, with the punctuation that hung on them dropped). A title with no space in its last 40% (CJK, Thai, a web address) is cut at the
 * last word boundary there, or at the last whole letter (never inside an emoji, a flag or a letter with its accents), and also ends in "…". Pure, and the
 * same for a title that was already cut: a title within the limit is returned unchanged, so a stored title is still a title.
 */
export function cutTitle(flat: string, max: number = MAX_ARTIFACT_TITLE): string {
  const points = [...flat];
  if (points.length <= max) {
    return flat;
  }
  const room = points.slice(0, max - 1);
  // a space right after the room means the room ends on a whole word; otherwise back up to the last space inside it
  let end = points[max - 1] === " " ? room.length : room.lastIndexOf(" ");
  if (end < Math.floor(max * WORD_CUT_FLOOR)) {
    return cutUnbroken(points, max);
  }
  while (end > 0 && /[\s,;:\u2013\u2014-]/u.test(points[end - 1] ?? "")) {
    end--;
  }
  return `${points.slice(0, end).join("")}\u2026`;
}

/**
 * A stored title as the app shows it: one that is exactly at the limit was cut on a code point by an earlier Sylo (or is the rare title that fills the
 * limit), so it is shown cut at its last word with a closing "…". A shorter one is shown as it is.
 */
export function shownTitle(title: string): string {
  return [...title].length < MAX_ARTIFACT_TITLE || title.endsWith("\u2026") ? title : cutTitle(`${title} x`);
}

/**
 * A reference as the app holds it: its title through `shownTitle`, everything else as it came (the wire is untouched, and `isArtifactTitle` accepts the
 * result). THE one place a stored title is cleaned: the session applies it to every reference that reaches the app (a message's cards, `artifact`,
 * `artifacts_page`, `artifact_result`), so the library, a card, the reader, a screen reader's label, a picture's alt text and a saved file's name all read one title.
 */
export function shownRef<T extends { readonly title: string }>(ref: T): T {
  const title = shownTitle(ref.title);
  return title === ref.title ? ref : { ...ref, title };
}

/** Whether `title` is one a reference may hold: what `artifactTitle` would leave it as. */
export function isArtifactTitle(title: string): boolean {
  return artifactTitle(title) === title;
}

export type ArtifactBodyCheck =
  | { readonly ok: true; readonly text: string; readonly bytes: number }
  | { readonly ok: false; readonly code: "malformed" | "too_large" };

/**
 * Checks a body before it is kept (rule 429): well-formed text with a line feed for every line break (a carriage return and a byte order mark
 * are dropped), no control character but the tab and the line feed, and at most `MAX_ARTIFACT_BYTES` bytes. Returns the body as kept.
 */
export function checkArtifactBody(raw: string): ArtifactBodyCheck {
  if (!raw.isWellFormed()) {
    return { ok: false, code: "malformed" };
  }
  const text = raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  if (BODY_CONTROL.test(text)) {
    return { ok: false, code: "malformed" };
  }
  const bytes = artifactBytes(text);
  return bytes > MAX_ARTIFACT_BYTES ? { ok: false, code: "too_large" } : { ok: true, text, bytes };
}

/**
 * The Markdown a card shows of a body (rule 428): its first 600 code points as the person's source, cut at a block boundary (the last blank line
 * outside a code fence that leaves 600 or fewer), else at the last line break, else at the last space, else on a code point. Blank lines at the
 * start and white space at the end are dropped, and empty is a body with nothing to say. A body of 600 code points or fewer is its own excerpt.
 */
export function excerptOf(body: string): string {
  const whole = body.replace(/^(?:[ \t]*\n)+/u, "").trimEnd();
  const points = [...whole];
  if (points.length <= MAX_ARTIFACT_EXCERPT) {
    return whole;
  }
  const head = points.slice(0, MAX_ARTIFACT_EXCERPT + 1).join("");
  return (blockEnd(head) ?? markEnd(head, "\n") ?? markEnd(head, " ") ?? points.slice(0, MAX_ARTIFACT_EXCERPT).join("")).trimEnd();
}

// The text before the last blank line of `head` that is outside a fence and follows some text, if any.
function blockEnd(head: string): string | undefined {
  let fenced = false;
  let started = false;
  let offset = 0;
  let cut = 0;
  for (const line of head.split("\n")) {
    if (/^\s*(```|~~~)/u.test(line)) {
      fenced = !fenced;
    }
    if (line.trim() === "") {
      cut = started && !fenced ? offset : cut;
    } else {
      started = true;
    }
    offset += line.length + 1;
  }
  return cut > 0 ? head.slice(0, cut).trimEnd() : undefined;
}

// The text before the last `mark` of `head`, if any text is left.
function markEnd(head: string, mark: string): string | undefined {
  const text = head.slice(0, Math.max(head.lastIndexOf(mark), 0)).trimEnd();
  return text === "" ? undefined : text;
}

/** A picture's excerpt (rule 911): its size in pixels, `<width>x<height>`, which a card draws it in the proportions of before the body is read. */
export function pictureExcerpt(width: number, height: number): string {
  return `${width}x${height}`;
}

/** The size a picture's excerpt says, or undefined for any other text. */
export function readPictureSize(excerpt: string): { readonly width: number; readonly height: number } | undefined {
  if (!/^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/u.test(excerpt)) {
    return undefined;
  }
  const at = excerpt.indexOf("x");
  return { width: Number(excerpt.slice(0, at)), height: Number(excerpt.slice(at + 1)) };
}

const refId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/**
 * A document as a client holds it, in a message, an `artifact` frame and an `artifacts_page` alike (rule 427). `version` is 1 when written and one
 * more with every change of title, body or state, so a client that holds a lower one fetches again; `seq` is the message the card hangs under, once
 * a message carries it.
 */
export const artifactRefSchema = z
  .strictObject({
    id: z.string().regex(ARTIFACT_ID),
    kind: z.enum(artifactKinds),
    format: z.enum(artifactFormats),
    title: z.string().refine(isArtifactTitle, "one line, 1 to 120 code points, no white space at either end"),
    version: z.int().min(1),
    state: z.enum(artifactStates),
    excerpt: z
      .string()
      .refine(
        (excerpt) => excerpt.isWellFormed() && [...excerpt].length <= MAX_ARTIFACT_EXCERPT && !BODY_CONTROL.test(excerpt) && excerpt === excerpt.trimEnd(),
        "Markdown source of at most 600 code points, no control character but the tab and the line feed, no white space at the end",
      ),
    bytes: z.int().min(0).max(MAX_ARTIFACT_BYTES),
    at: z.string().regex(ISO_TIME),
    changedAt: z.string().regex(ISO_TIME),
    kept: z.boolean(),
    runId: refId.exactOptional(),
    thread: refId.exactOptional(),
    seq: z.int().min(1).exactOptional(),
    // From minor 162: the stored thumbnail's reference (rule 1002), left out for an older connection.
    thumb: thumbRefSchema.exactOptional(),
    // With the capability `doc_trash`: when it was moved to Trash (ms), while it is there. A connection that did not say it is told `artifact_gone` instead.
    trashed: z.int().min(0).exactOptional(),
  })
  .refine((ref) => (ref.kind === "picture") === (ref.format === "webp"), { message: "a picture is webp, a document is md or html" })
  .refine((ref) => ref.kind !== "picture" || readPictureSize(ref.excerpt) !== undefined, { message: "a picture's excerpt is its size" });
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

/** The references a message carries: 1 to 4, none twice (rule 432). */
export const messageArtifactsSchema = z
  .array(artifactRefSchema)
  .min(1)
  .max(MAX_MESSAGE_ARTIFACTS)
  .refine((refs) => new Set(refs.map((ref) => ref.id)).size === refs.length, "no document twice");

/** The ids of the references to a page of documents, newest change first and none twice (rule 434). */
export function artifactPageProblem(refs: readonly ArtifactRef[]): string | undefined {
  if (new Set(refs.map((ref) => ref.id)).size !== refs.length) {
    return "no document twice";
  }
  for (let index = 1; index < refs.length; index += 1) {
    if ((refs[index - 1] as ArtifactRef).changedAt < (refs[index] as ArtifactRef).changedAt) {
      return "newest change first";
    }
  }
  return undefined;
}

/** A cursor into the library: opaque to a client, 1 to 80 characters of the id alphabet and the dot (rule 434). */
export const artifactCursor = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9_.-]+$/);

/** The cursor that continues a list after the document changed at `changedAt` (ms since the epoch) with this `id`. */
export function artifactCursorOf(changedAt: number, id: string): string {
  return `${changedAt.toString(36)}.${id}`;
}

/** Reads a cursor; undefined for any text `artifactCursorOf` could not have made. */
export function readArtifactCursor(cursor: string): { readonly changedAt: number; readonly id: string } | undefined {
  const dot = cursor.indexOf(".");
  const at = cursor.slice(0, dot);
  const id = cursor.slice(dot + 1);
  return dot > 0 && /^[0-9a-z]{1,12}$/u.test(at) && ARTIFACT_ID.test(id) ? { changedAt: Number.parseInt(at, 36), id } : undefined;
}
