/**
 * The fonts for a made PDF, read from the app's own files: the phones read the bundled asset from disk, the web fetches it (once, and only for a document
 * that holds a character the standard fonts lack). ./pdf-fallback.ts has what they are for.
 *
 *   await ensurePdfFonts(body);   // before documentPdf: the document's characters are in the registered fonts, or the mark "?" where no font has them
 */
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { Platform } from "react-native";

import { ensureFonts, type Face } from "./pdf-fallback";

const FACES: Record<Face, () => number> = {
  lat: () => require("@/assets/fonts/pdf-lat.ttf"),
  ko: () => require("@/assets/fonts/pdf-ko.ttf"),
  sc: () => require("@/assets/fonts/pdf-sc.ttf"),
};

async function bytesOf(face: Face): Promise<Uint8Array> {
  const asset = Asset.fromModule(FACES[face]());
  if (Platform.OS === "web") return new Uint8Array(await (await fetch(asset.uri)).arrayBuffer());
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error("font file missing");
  return new File(asset.localUri).bytes();
}

export const ensurePdfFonts = (text: string): Promise<void> => ensureFonts(text, bytesOf);
