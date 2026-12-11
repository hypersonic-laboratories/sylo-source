/**
 * A document out of the app, made on this device from the words it already holds: Copy, a Markdown file (a web page: its HTML file), a PDF that is the
 * reader's own page on paper, Share (the PDF, in the system share sheet, or on the web the browser's own where it takes files, else a download) and
 * Save (native: the Files folder picker; the web: a download). Nothing leaves the device but what the person shares.
 *
 *   await copyDocument(body)                       // true when it is on the pasteboard
 *   await shareDocument(title, body, scheme)      // Share, up front: the PDF
 *   await sendDocument(title, body, "pdf", scheme) // the share sheet (native) or a download (web): the outcome says which
 *   await saveDocument(title, body, "pdf", scheme) // Save to Files (native) or Download (web): the outcome says where
 *   shareLabel(page?)                              // "Share" where the platform shares, "Download PDF" (a page: "Download HTML") where it can only save
 *   await sharePicture(file, title)                // a picture's .webp, shared or downloaded likewise
 *
 * `scheme` is the reader's theme: the PDF is the page as it looks, a dark page on a dark sheet.
 */
import { t } from "@lingui/core/macro";
import { Platform } from "react-native";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import type { Scheme } from "@/design";
import { documentPdf } from "@/features/library/document-pdf";
import { ensurePdfFonts } from "@/features/library/pdf-fallback-device";
import { downloadFile, type SaveOutcome, saveFile } from "@/ui/saveFile";
import { shareFile, utf8Bytes } from "@/ui/shareFile";

import { fileName } from "./names";

export type ExportKind = "markdown" | "pdf" | "html" | "svg";
export type Outcome = "shared" | "saved" | "dismissed" | "failed";

const WEB = Platform.OS === "web";

export function documentFile(title: string, body: string, kind: ExportKind, scheme: Scheme): { name: string; mime: string; bytes: Uint8Array } {
  if (kind === "markdown") return { name: fileName(title, "md"), mime: "text/markdown", bytes: utf8Bytes(body) };
  // a web page is its own file: `name.html`, as written
  if (kind === "html") return { name: fileName(title, "html"), mime: "text/html", bytes: utf8Bytes(body) };
  // a drawing is its own file: `name.svg`, as written
  if (kind === "svg") return { name: fileName(title.replace(/\.svg$/iu, ""), "svg"), mime: "image/svg+xml", bytes: utf8Bytes(body) };
  return { name: fileName(title, "pdf"), mime: "application/pdf", bytes: documentPdf({ title, body, scheme }) };
}

/** True only when the text landed on the clipboard; a web page refused it unless this runs inside the person's tap. */
export function copyDocument(body: string): Promise<boolean> {
  return writeDeviceClipboard(body);
}

export const download = downloadFile;

/** A PDF is made from what the fonts it needs have loaded: for text no standard font sets (Chinese, Japanese, Korean, Cyrillic) they load first. */
const prepare = (title: string, body: string, kind: ExportKind) => (kind === "pdf" ? ensurePdfFonts(`${title}\n${body}`) : Promise.resolve());

/** The file, to the share sheet on a phone and a download on the web. */
export async function sendDocument(title: string, body: string, kind: ExportKind, scheme: Scheme): Promise<Outcome> {
  try {
    await prepare(title, body, kind);
    const file = documentFile(title, body, kind, scheme);
    if (WEB) {
      downloadFile(file);
      return "saved";
    }
    return (await shareFile(file, title)) === "shared" ? "shared" : "dismissed";
  } catch {
    return "failed";
  }
}

/** Save to Files (native: the folder picker) or Download (the web): the file where the person keeps it. */
export async function saveDocument(title: string, body: string, kind: ExportKind, scheme: Scheme): Promise<SaveOutcome> {
  try {
    await prepare(title, body, kind);
    return await saveFile(documentFile(title, body, kind, scheme));
  } catch {
    return { kind: "failed" };
  }
}

/** Where the web can hand words to a share sheet (phones); elsewhere Share downloads. Native always shares. */
export function canShare(): boolean {
  if (!WEB) return true;
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return touch && typeof navigator !== "undefined" && typeof navigator.share === "function";
}

export const shareLabel = (page: boolean | "svg" = false) =>
  canShare() ? t`Share` : page === "svg" ? t`Download SVG` : page ? t`Download HTML` : t`Download PDF`;

/**
 * Share, up front: the PDF in the system share sheet; a phone's browser shares the PDF file too (never the raw Markdown); a desktop's downloads it. A web
 * page (`page`) is shared as the `.html` file it is, on every platform.
 */
export async function shareDocument(title: string, body: string, scheme: Scheme, page: boolean | "svg" = false): Promise<Outcome> {
  if (page === "svg") return sendDocument(title, body, "svg", scheme);
  if (page) return sendDocument(title, body, "html", scheme);
  if (WEB && canShare()) {
    try {
      await prepare(title, body, "pdf");
      const file = documentFile(title, body, "pdf", scheme);
      const asFile = new globalThis.File([file.bytes as BlobPart], file.name, { type: file.mime });
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [asFile] })) {
        await navigator.share({ title, files: [asFile] });
        return "shared";
      }
    } catch (e) {
      // the person closed the sheet (the web says so with an AbortError): nothing went wrong
      return e instanceof DOMException && e.name === "AbortError" ? "dismissed" : "failed";
    }
  }
  return sendDocument(title, body, "pdf", scheme);
}

/** Share, up front, for a picture: the WebP in the share sheet, or on the web the browser's own where it takes files, else a download. */
export async function sharePicture(file: { name: string; mime: string; bytes: Uint8Array }, title: string): Promise<Outcome> {
  try {
    if (WEB) {
      const asFile = new globalThis.File([file.bytes as BlobPart], file.name, { type: file.mime });
      if (canShare() && typeof navigator.canShare === "function" && navigator.canShare({ files: [asFile] })) {
        await navigator.share({ title, files: [asFile] });
        return "shared";
      }
      download(file);
      return "saved";
    }
    return (await shareFile(file, title)) === "shared" ? "shared" : "dismissed";
  } catch (e) {
    // the person closed the sheet (the web says so with an AbortError): nothing went wrong
    return WEB && e instanceof DOMException && e.name === "AbortError" ? "dismissed" : "failed";
  }
}
