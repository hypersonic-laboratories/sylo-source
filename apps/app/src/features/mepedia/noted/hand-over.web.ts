/**
 * Hands an exported file to the person (web): a phone that can share files gets its share sheet with the file; everywhere else the
 * file downloads. The same shape as ./hand-over.ts. The browser is given the file and nothing is kept: the link made for a download is
 * let go a moment after it is used.
 */
import type { ExportFile } from "./export";

export type HandOver = "shared" | "offered" | "downloaded" | "dismissed";

/** Nothing is written anywhere on the web until the person saves the file themselves. */
export function clearHandOvers(): void {}

export async function handOver(file: ExportFile): Promise<HandOver> {
  const doc = new File([file.text], file.name, { type: `${file.mime};charset=utf-8` });
  // a desktop browser may have navigator.share too, but there a download is what "export" means
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && typeof navigator.canShare === "function" && navigator.canShare({ files: [doc] })) {
    try {
      await navigator.share({ files: [doc], title: file.name });
      return "shared";
    } catch (e) {
      // the person closed the sheet: nothing to do. Anything else falls through to a download
      if (e instanceof DOMException && e.name === "AbortError") return "dismissed";
    }
  }
  const url = URL.createObjectURL(doc);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "downloaded";
}
