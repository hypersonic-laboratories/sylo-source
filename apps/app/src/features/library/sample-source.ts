/**
 * The Library of the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1): the samples (./mock.ts) answering the same asks a signed-in build makes of your Sylo
 * (./source.ts). A delete is "done" a moment after it is asked. Nothing here is reachable from a signed-in build.
 */
import { pdf } from "./pdf";
import { SAMPLE_DOCUMENT_TEXT, SAMPLE_FILE_TEXT, sampleFileBytes } from "./sample-pages";
import type { LibrarySource } from "./source";
import { storageSilent } from "./storage/dev";
import { sampleClear, sampleFolder, sampleUsage } from "./storage/sample";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const sampleSource: LibrarySource = {
  // the samples are already in the store: a read leaves it
  files: async () => undefined,
  documents: async () => undefined,
  usage: async () => (storageSilent() ? undefined : sampleUsage()),
  appFolder: async (app, now) => sampleFolder(app, now),
  clearApp: async (app) => {
    await wait(300);
    return sampleClear(app);
  },
  // a sample page or data file holds its own text (./sample-pages.ts); any other sample file is a one-page PDF
  bytes: async (id) => {
    const held = sampleFileBytes(id);
    if (held !== undefined) return { kind: "bytes", bytes: held };
    const text = SAMPLE_FILE_TEXT[id];
    if (text !== undefined) return { kind: "bytes", bytes: new TextEncoder().encode(text) };
    return {
      kind: "bytes",
      bytes: pdf(`Sample ${id}`, [
        { t: "title", text: "A sample file" },
        { t: "para", text: "This is a sample, so you can see how your Files work." },
      ]),
    };
  },
  thumbWire: () => undefined,
  documentBody: async (id) => {
    const text = SAMPLE_DOCUMENT_TEXT[id];
    return text === undefined ? { kind: "refused", code: "unavailable" } : { kind: "text", version: 1, text };
  },
  // the samples are always there
  onOpen: () => () => undefined,
  removeFile: async () => {
    await wait(300);
    return "done";
  },
  removeItems: async () => {
    await wait(300);
    return "done";
  },
  trashItems: async () => {
    await wait(300);
    return "done";
  },
  restoreItems: async () => {
    await wait(300);
    return "done";
  },
  emptyTrash: async () => {
    await wait(300);
    return "done";
  },
  trash: async () => ({ files: [], folders: [], docs: [] }),
  removeDocument: async () => {
    await wait(300);
    return "done";
  },
};
