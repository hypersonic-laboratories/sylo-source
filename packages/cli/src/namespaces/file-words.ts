// What a document read as text is headed with, and why one gave no words: shared by the commands that read a file's words through the host's reader
// (`sylo web read` for a file at an address, `sylo mail read --attachment` for one in a mail). Every word here is ours; the file's own are outside content.
import type { FileWordsRead } from "../context.ts";

const FORMATS: Readonly<Record<string, string>> = Object.freeze({
  pdf: "A PDF",
  docx: "A Word document",
  xlsx: "An Excel workbook",
  pptx: "A PowerPoint file",
  odt: "An OpenDocument text",
  ods: "An OpenDocument spreadsheet",
  odp: "An OpenDocument presentation",
  epub: "An EPUB book",
  rtf: "An RTF document",
  text: "A text file",
});

/** The formats a file's words are read from, as a manual or an error lists them. */
export const READ_FORMATS = "PDF, Word, Excel, PowerPoint, OpenDocument, EPUB and RTF files";

/** The line that says what a read file is: `A PDF of 3 pages, read as text.` */
export function fileHead(read: Extract<FileWordsRead, { readonly ok: true }>): string {
  const pages = read.pages === undefined ? "" : ` of ${read.pages} ${read.pages === 1 ? "page" : "pages"}`;
  return `${FORMATS[read.format] ?? "A file"}${pages}, read as text.`;
}

/** What a declared media type is in a word or two of ours, never the type as it was written: `a picture`, `a video`, `another kind of file`. */
export function kindWords(type: string): string {
  if (type.startsWith("image/")) {
    return "a picture";
  }
  if (type.startsWith("audio/")) {
    return "a sound file";
  }
  return type.startsWith("video/") ? "a video" : "another kind of file";
}
