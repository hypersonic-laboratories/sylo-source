/**
 * sylo-files (Android only): a PDF on disk drawn by the phone's own renderer. `open` answers the page count and each page's proportions;
 * `renderPage` draws one page at a width into a JPEG in the cache; `close` frees the document. Nothing is read by anything else and nothing leaves
 * the phone. null on iOS and the web, and in a binary built before this module existed (the preview then offers "Open in another app").
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

export type PdfDoc = { handle: number; pages: number[][] };

declare class SyloFilesModule extends NativeModule {
  open(path: string): Promise<PdfDoc>;
  renderPage(handle: number, index: number, width: number): Promise<string>;
  close(handle: number): void;
}

export const SyloFiles = requireOptionalNativeModule<SyloFilesModule>("SyloFiles");
