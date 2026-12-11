/**
 * An item as a file, and the three things you can do with it: Share, Save to Files, Download.
 *
 *   const file = await fileFor(item);   // { name, mime, bytes }: a PDF of a letter's or a receipt's words,
 *                                       // the email as .eml, a script as its own text, a photo's own bytes
 *   await shareItem(item)               // the system share sheet, with the file where the platform takes one
 *   await saveToFiles(item)             // native: you pick a folder in Files, the file is written there
 *   await download(item)                // the web: the browser saves the file
 *
 * What each platform can honestly do (no button that does nothing):
 * - iOS and Android: Share hands the share sheet the file itself (written to the cache first:
 *   ui/shareFile.ts), so Save Image, AirDrop, Mail, Files and Drive all get the real thing; a link
 *   shares its address. Save to Files opens the system folder picker and writes the file into the
 *   folder you choose (expo-file-system).
 * - The web: Download saves the file. Share is offered where the browser can share files (a phone's
 *   share sheet, and desktop browsers that have one); elsewhere it isn't shown.
 *
 * These are samples: the file is made from what the sample holds (the screen's footnote says so).
 */

import { t } from "@lingui/core/macro";
import { MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { Platform, Share } from "react-native";
import { isSvgDocument } from "@/core/files/kind";
import type { Scheme } from "@/design/tokens";
import { pictureFile } from "@/features/chat/cards/artifacts/picture-cache";
import { type SaveOutcome, saveFile } from "@/ui/saveFile";
import { shareFile } from "@/ui/shareFile";
import { documentPdf as pageDocumentPdf, pdfWords } from "./document-pdf";
import { type PdfBlock, pdf } from "./pdf";
import { ensurePdfFonts } from "./pdf-fallback-device";
import { librarySource } from "./source";
import type { LibraryItem } from "./types";
import { day, factsLine, plainText, receiptState } from "./words";

export type ItemFile = { name: string; mime: string; bytes: Uint8Array; blob?: Blob };

const WEB = Platform.OS === "web";

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

/** A sample document's words as PDF blocks: "# " a heading, a line of three dashes a new page. */
function documentBlocks(body: string): PdfBlock[] {
  const out: PdfBlock[] = [];
  for (const chunk of body.split(/\n{2,}/)) {
    const p = chunk.trim();
    if (!p) continue;
    if (p === "---") out.push({ t: "break" });
    else if (p.startsWith("# ")) out.push({ t: "heading", text: p.slice(2).trim() });
    else out.push({ t: "para", text: p });
  }
  return out;
}

/** The sample note every made file carries under its title. */
const sampleNote = (): string => t`Made in Sylo from a sample in your Drive.`;

/** A sample document's words as the PDF Save to Files and Share hand over: plain pages, as a sample file is. */
function sampleDocumentPdf(title: string, body: string): Uint8Array {
  return pdf(title, [{ t: "title", text: title }, { t: "meta", text: sampleNote() }, ...documentBlocks(body)]);
}

/**
 * A document your Sylo wrote as the PDF Save to Files and Share hand over: the reader's own page on paper (document-pdf.ts), so its size is the
 * file's when kept from Chat. It is set in the scheme the page is read in (a dark page on a dark sheet); a size is measured in the light one.
 */
export function documentPdf(title: string, body: string, scheme: Scheme = "light"): Uint8Array {
  return pageDocumentPdf({ title, body, scheme });
}

/** The words a made receipt sets besides the receipt's own, so the fonts they need are loaded first. */
function madeWords(item: LibraryItem): string {
  return [receiptState(item, Date.now()), sampleNote(), t`Amount due`, t`Total`, t`Paid with`].filter(Boolean).join("\n");
}

/**
 * The file made on the device from what the item holds, for every kind but a photo (whose file is its
 * own bytes, read from disk) and a link (an address). Sync, so the samples can state the size of the
 * file you'd really get (mock.ts).
 */
export function madeFile(item: LibraryItem, now = Date.now(), scheme: Scheme = "light"): ItemFile | null {
  switch (item.kind) {
    case "document": {
      const d = item.document;
      // an SVG written as a document is its own words as an .svg file, not a PDF of them
      if (d.format === "Code" || d.format === "HTML" || isSvgDocument(item)) return { name: item.file.name, mime: item.file.mime, bytes: utf8(d.body) };
      const bytes = d.format === "Markdown" ? documentPdf(item.title, d.body, scheme) : sampleDocumentPdf(item.title, d.body);
      return { name: pdfName(item.file.name), mime: "application/pdf", bytes };
    }
    case "receipt": {
      const r = item.receipt;
      const blocks: PdfBlock[] = [
        { t: "title", text: r.merchant },
        { t: "meta", text: [r.reference, receiptState(item, now), sampleNote()].filter(Boolean).join(" · ") },
        ...r.lines.map((l): PdfBlock => ({ t: "row", label: l.label, value: l.value })),
        { t: "rule" },
        { t: "row", label: r.status === "due" ? t`Amount due` : t`Total`, value: `${r.total.display} ${r.total.currency}`, strong: true },
      ];
      if (r.paidWith) blocks.push({ t: "row", label: t`Paid with`, value: r.paidWith });
      return { name: pdfName(item.file.name), mime: "application/pdf", bytes: pdf(item.title, blocks) };
    }
    case "email": {
      const e = item.email;
      const to = e.to.map((p) => `${p.name} <${p.address}>`).join(", ");
      const cc = e.cc?.length ? `Cc: ${e.cc.map((p) => `${p.name} <${p.address}>`).join(", ")}\r\n` : "";
      const attached = e.attachments?.map((a) => a.name).join(", ") ?? "";
      const files = e.attachments?.length ? `\r\n\r\n${t`(Attached: ${attached}. Each is kept in your Drive.)`}` : "";
      const eml =
        `From: ${e.from}\r\nTo: ${to}\r\n${cc}Subject: ${e.subject}\r\nDate: ${new Date(e.sentAt).toUTCString()}\r\n` +
        `MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${e.body.replace(/\n/g, "\r\n")}${files}\r\n`;
      return { name: item.file.name, mime: item.file.mime, bytes: utf8(eml) };
    }
    case "photo":
    case "link":
      return null;
  }
}

/** The item as a file: its name, type and bytes. A link has none (it's an address). */
export async function fileFor(item: LibraryItem, scheme: Scheme = "light"): Promise<ItemFile | null> {
  if (item.kind === "link") return null;
  // a file your Sylo keeps is its own bytes, asked for by its id; a document it wrote is made into a PDF from its whole words
  if (item.remote?.kind === "file") {
    // past what your Sylo opens whole the file comes by piece into one Blob (the web), checked before it is handed on; a phone does not hold it
    if (item.file.bytes > MAX_FILE_BYTES) {
      if (!WEB || librarySource.blob === undefined || item.file.sha256 === undefined) return null;
      const big = await librarySource.blob(item.remote.id, { size: item.file.bytes, sha256: item.file.sha256 });
      return big.kind === "blob" ? { name: item.file.name, mime: item.file.mime, bytes: new Uint8Array(0), blob: big.blob } : null;
    }
    const answer = await librarySource.bytes(item.remote.id, {
      expect: { size: item.file.bytes, ...(item.file.sha256 === undefined ? {} : { sha256: item.file.sha256 }) },
    });
    return answer.kind === "bytes" ? { name: item.file.name, mime: item.file.mime, bytes: answer.bytes } : null;
  }
  if (item.kind === "document" && item.remote?.kind === "document") {
    const answer = await librarySource.documentBody(item.remote.id);
    if (answer.kind !== "text") return null;
    await ensurePdfFonts(`${item.title}\n${answer.text}\n${pdfWords()}\n${sampleNote()}`);
    return madeFile({ ...item, document: { ...item.document, body: answer.text } }, Date.now(), scheme);
  }
  if (item.kind === "document") await ensurePdfFonts(`${item.title}\n${item.document.body}\n${pdfWords()}\n${sampleNote()}`);
  if (item.kind === "receipt") await ensurePdfFonts(`${plainText(item)}\n${madeWords(item)}`);
  if (item.kind !== "photo") return madeFile(item, Date.now(), scheme);
  // a picture your Sylo made is the WebP its document holds in base64
  if (item.remote?.kind === "document") return pictureFile({ id: item.remote.id }, item.title);
  const asset = Asset.fromModule(item.photo.image as number);
  if (WEB) {
    const res = await fetch(asset.uri);
    return { name: item.file.name, mime: item.file.mime, bytes: new Uint8Array(await res.arrayBuffer()) };
  }
  await asset.downloadAsync();
  if (!asset.localUri) return null;
  return { name: item.file.name, mime: item.file.mime, bytes: await new File(asset.localUri).bytes() };
}

/** "Letter to your landlord.pdf" stays; a name without .pdf gets it (the file is a PDF now). */
function pdfName(name: string): string {
  return /\.pdf$/i.test(name) ? name : `${name.replace(/\.[a-z0-9]+$/i, "")}.pdf`;
}

// ───────────────────────────────────────── what this platform offers

/** Whether Share hands over something real here (the web only where the browser can share files). */
export function canShare(item: LibraryItem): boolean {
  if (!WEB) return true;
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (item.kind === "link") return true;
  // a file share needs canShare({ files }) (Safari and Chrome on phones, and desktop browsers that have a sheet)
  return typeof navigator.canShare === "function" && navigator.canShare({ files: [new globalThis.File([""], "x.pdf", { type: "application/pdf" })] });
}

/** Native: Save to Files (a folder you pick); the web: Download. Never for a link (an address). */
export function canSave(item: LibraryItem): boolean {
  return item.kind !== "link";
}

export type ShareOutcome = "shared" | "dismissed" | "failed";

export async function shareItem(item: LibraryItem, scheme: Scheme = "light"): Promise<ShareOutcome> {
  try {
    if (item.kind === "link") {
      if (WEB) {
        await navigator.share({ title: item.title, url: item.link.url });
        return "shared";
      }
      const r = await Share.share(Platform.OS === "ios" ? { url: item.link.url } : { message: item.link.url, title: item.title });
      return r.action === Share.dismissedAction ? "dismissed" : "shared";
    }
    const file = await fileFor(item, scheme);
    if (!file) return "failed";
    if (WEB) {
      await navigator.share({ title: item.title, files: [new globalThis.File([file.blob ?? (file.bytes as BlobPart)], file.name, { type: file.mime })] });
      return "shared";
    }
    // iOS and Android: the file itself, written to the cache, so the sheet gets the real thing
    return await shareFile(file, item.title);
  } catch (e) {
    // the person closed the sheet (the web says so with an AbortError): nothing went wrong
    if (WEB && e instanceof DOMException && e.name === "AbortError") return "dismissed";
    return "failed";
  }
}

export { type SaveOutcome, savedLine, saveLabel } from "@/ui/saveFile";

/** Native: the folder picker, then the file written into the folder you chose; the web: the browser's download. */
export function saveToFiles(item: LibraryItem, scheme: Scheme = "light"): Promise<SaveOutcome> {
  return saveFile(() => fileFor(item, scheme));
}

export const download = saveToFiles;

/** The words a screen reader hears for the facts row, also the file's description. */
export function describe(item: LibraryItem, now: number): string {
  const facts = factsLine(item);
  const when = day(item.addedAt, now);
  return t`${facts}, added ${when}`;
}
