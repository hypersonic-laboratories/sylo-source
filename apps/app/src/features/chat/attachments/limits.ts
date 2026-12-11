/** What a message may carry, how a refusal reads, and the words for a file's kind and size: the plain rules the chips and the sheet share. */
import { t } from "@lingui/core/macro";
import { ATTACH_LIMITS, type AttachCode, attachMax } from "@sylo/protocol/client/attachments";
import type { Speech } from "@sylo/protocol/client/caps";
import { storageShort, storageWords } from "@/core/files/storage-words";

/** The most one message holds, in the chat and in Remote (capability `attach_eight`): the ceiling every composer is held to. */
export const MAX_ATTACHMENTS = ATTACH_LIMITS.perMessage;

/** The most one message holds over a connection: `MAX_ATTACHMENTS` where its `welcome` named `attach_eight`, else 6, which an older edge takes (4 in Remote, `remoteAttachMax`). */
export function chatAttachMax(speech: Speech | number): number {
  return attachMax(speech);
}
export const MAX_FILE_BYTES = ATTACH_LIMITS.perFileBytes;
/** The long edge a photo is shrunk to on the device, and the JPEG quality it is saved at. */
export const PHOTO_EDGE = ATTACH_LIMITS.deviceLongEdge;
export const PHOTO_QUALITY = 0.82;

/** Why an attachment failed here: your Sylo's refusal code, or what the device itself found. */
export type Failure = AttachCode | "offline" | "unsupported" | "stalled" | "unreadable_here" | "too_big_here";

/** How many more can be added to a message that holds `held`. */
export function roomLeft(held: number, max: number = MAX_ATTACHMENTS): number {
  return Math.max(0, max - held);
}

/** Whether a file this big can be sent at all: the same ceiling your Sylo holds it to. */
export function overLimit(bytes: number): boolean {
  return bytes > MAX_FILE_BYTES;
}

/** Why an attachment failed, in words a person can act on. */
export function failureWords(failure: Failure): string {
  switch (failure) {
    case "too_big":
    case "too_big_here":
      return storageWords("too_large", { limit: `${Math.round(MAX_FILE_BYTES / 1_048_576)} MB` }) ?? "";
    case "not_allowed_type":
      return t`Your Sylo can’t read this kind of file.`;
    case "unreadable":
    case "unreadable_here":
      return t`Couldn’t read this file.`;
    case "quota":
      return storageWords("drive_full") ?? "";
    case "day_limit":
      // No count of files or bytes is held to a day any more. This is only a picture that needs more paid work than is left, by the day or by the week's Sparks, so no time is promised.
      return t`Your Sylo has used up its work for now, so it can’t take this picture.`;
    case "no_keys":
      return t`Your Sylo is locked right now. Try again in a moment.`;
    case "busy":
      return t`Your Sylo is busy. Try again in a moment.`;
    case "offline":
      return t`You’re offline. Try again when you’re back.`;
    case "unsupported":
      return t`Your Sylo can’t take files yet.`;
    case "stalled":
      return t`This is taking too long. Try again.`;
    default:
      return t`Couldn’t add this file.`;
  }
}

/** Why an attachment failed, in a few words for its own chip. */
export function shortFailureWords(failure: Failure): string {
  switch (failure) {
    case "too_big":
    case "too_big_here":
      return storageShort("too_large") ?? "";
    case "not_allowed_type":
      return t`Can’t read this kind`;
    case "unreadable":
    case "unreadable_here":
      return t`Can’t read this file`;
    case "quota":
      return storageShort("drive_full") ?? "";
    case "day_limit":
      return t`Used up for now`;
    case "no_keys":
      return t`Locked for now`;
    case "busy":
      return t`Busy, try again`;
    case "offline":
      return t`You’re offline`;
    case "unsupported":
      return t`Not supported yet`;
    case "stalled":
      return t`Took too long`;
    default:
      return t`Couldn’t add`;
  }
}

/** What is said when a pick had more than a message holds: how many went in, or that it is full. Nothing when nothing was left out. */
export function leftOutWords(added: number, dropped: number, max: number = MAX_ATTACHMENTS): string | undefined {
  if (dropped <= 0) return undefined;
  // fewer than the build's ceiling: the connection, or the computer it goes to, has not been updated to take eight, and the person is told why it stops there
  const early = max < MAX_ATTACHMENTS;
  if (added === 0)
    return early
      ? t`A message holds up to ${max} until Sylo is updated. Remove one to add another.`
      : t`A message holds up to ${max}. Remove one to add another.`;
  return early ? t`A message holds up to ${max} until Sylo is updated. Added the first ${added}.` : t`A message holds up to ${max}. Added the first ${added}.`;
}

/** A failure Retry can't help: the file itself is the problem, so the chip offers only the x. */
export function retryable(failure: Failure): boolean {
  // a day of paid work used up is the same on the next try: offering Retry there is a button that does nothing, which reads as stuck. A full space is not: free some and Retry works
  return (
    failure !== "too_big" &&
    failure !== "too_big_here" &&
    failure !== "not_allowed_type" &&
    failure !== "unreadable" &&
    failure !== "unreadable_here" &&
    failure !== "day_limit"
  );
}

/** The word a file's card shows for its kind. */
export type KindWord = "PDF" | "Doc" | "Sheet" | "Slides" | "Text" | "File";

const BY_EXTENSION: Readonly<Record<string, KindWord>> = {
  pdf: "PDF",
  doc: "Doc",
  docx: "Doc",
  odt: "Doc",
  rtf: "Doc",
  pages: "Doc",
  xls: "Sheet",
  xlsx: "Sheet",
  ods: "Sheet",
  csv: "Sheet",
  numbers: "Sheet",
  ppt: "Slides",
  pptx: "Slides",
  odp: "Slides",
  key: "Slides",
  txt: "Text",
  md: "Text",
  json: "Text",
  log: "Text",
};

/** The kind word for a file, by its type where it has one, else by its name's ending. */
export function kindWord(name: string, mime: string): KindWord {
  const type = mime.toLowerCase();
  if (type === "application/pdf") return "PDF";
  if (type.includes("wordprocessingml") || type === "application/msword" || type === "application/rtf" || type.includes("opendocument.text")) return "Doc";
  if (type.includes("spreadsheetml") || type === "application/vnd.ms-excel" || type === "text/csv" || type.includes("opendocument.spreadsheet")) return "Sheet";
  if (type.includes("presentationml") || type === "application/vnd.ms-powerpoint" || type.includes("opendocument.presentation")) return "Slides";
  if (type.startsWith("text/")) return "Text";
  const dot = name.lastIndexOf(".");
  const ending = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  return BY_EXTENSION[ending] ?? "File";
}

/** `word` as the person reads it; the code compares the English `KindWord`. */
export function kindName(word: KindWord): string {
  switch (word) {
    case "PDF":
      return t`PDF`;
    case "Doc":
      return t`Doc`;
    case "Sheet":
      return t`Sheet`;
    case "Slides":
      return t`Slides`;
    case "Text":
      return t`Text`;
    case "File":
      return t`File`;
  }
}

/** The glyph a file's tile draws for its kind, by platform (the app's own symbol set, no words in a grey square). */
export type KindGlyph = { ios: string; android: string; web: string };
export function kindGlyph(kind: KindWord): KindGlyph {
  switch (kind) {
    case "PDF":
      return { ios: "doc.richtext", android: "picture_as_pdf", web: "picture_as_pdf" };
    case "Sheet":
      return { ios: "tablecells", android: "table_chart", web: "table_chart" };
    case "Slides":
      return { ios: "play.rectangle", android: "slideshow", web: "slideshow" };
    default:
      return { ios: "doc.text", android: "description", web: "description" };
  }
}

/** A size in plain words: "812 KB", "3.4 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

const NAME_MAX = 120;
// what a name may not hold (the protocol's own rule): control and hidden characters
const HIDDEN = /\p{Cc}|(?![\u200C\u200D])\p{Cf}|\p{Zl}|\p{Zp}/gu;

/** A name the protocol takes: one line, 1 to 120 code points, nothing at either end; the ending kept when it has to be cut. */
export function cleanName(raw: string | undefined, fallback: string, ending?: string): string {
  let name = (raw ?? "").replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  if (ending !== undefined && name !== "") {
    const dot = name.lastIndexOf(".");
    name = `${dot > 0 ? name.slice(0, dot) : name}.${ending}`;
  }
  if (name === "") return fallback;
  const points = [...name];
  if (points.length <= NAME_MAX) return name;
  const dot = name.lastIndexOf(".");
  const tail = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : "";
  const head = [...name.slice(0, dot > 0 && tail !== "" ? dot : name.length)].slice(0, NAME_MAX - [...tail].length).join("");
  return `${head.trimEnd()}${tail}`;
}

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;
/** A media type the protocol takes, or the plain "some bytes" type. */
export function cleanMime(raw: string | undefined): string {
  const mime = (raw ?? "").trim();
  return mime.length <= 130 && MEDIA_TYPE.test(mime) ? mime : "application/octet-stream";
}

/** Whether a name or a media type says an SVG: XML text that draws a picture, which a chat reads as the words it is, never as a photo. */
export function isSvg(name: string | undefined, mime: string | undefined): boolean {
  return /\.svg$/iu.test(name ?? "") || (mime ?? "").trim().toLowerCase().startsWith("image/svg");
}

/**
 * The media type a file goes up under. An SVG is a text file of XML (your Sylo reads it as text, like an .xml or .html), so it goes as `text/xml` whatever
 * the device called it (`image/svg+xml`, or nothing): the same type path as any other text. It is drawn only as an image after it is kept (core/files/kind.ts).
 */
export function uploadMime(name: string | undefined, mime: string | undefined): string {
  return isSvg(name, mime) ? "text/xml" : cleanMime(mime);
}

/** The size a picture is shrunk to so its long edge is `edge`; null when it is that small already. */
export function fitTo(width: number, height: number, edge: number): { width: number; height: number } | null {
  const long = Math.max(width, height);
  if (!(long > edge) || width <= 0 || height <= 0) return null;
  const scale = edge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
