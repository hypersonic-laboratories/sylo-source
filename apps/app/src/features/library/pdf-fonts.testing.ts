/** The fallback fonts as a test loads them: the app's own files, read from disk, registered the way ./pdf-fallback.ts registers them. */

import { filePathOf } from "../../../test-support/file-path";
import { setFallbackFonts } from "./pdf-fonts";
import { readTtf } from "./pdf-ttf";

// the app's tests have no Node types: the one call this makes, typed here (as ui/font-scale.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string): Uint8Array };
const dir = filePathOf(new URL("../../../assets/fonts/", import.meta.url));

export const fontBytes = (name: "pdf-lat" | "pdf-ko" | "pdf-sc"): Uint8Array => new Uint8Array(fs.readFileSync(`${dir}${name}.ttf`));

export function useFallbackFonts(): void {
  setFallbackFonts([readTtf(fontBytes("pdf-lat")), readTtf(fontBytes("pdf-ko")), readTtf(fontBytes("pdf-sc"))]);
}

export const noFallbackFonts = (): void => setFallbackFonts([]);
