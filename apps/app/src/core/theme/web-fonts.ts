/**
 * Inter on the web: the faces core/theme/fonts.ts names, registered as one family with real weights (core/theme/inter-faces.ts). Metro hands the web the
 * subsetted woff2 for each .ttf (metro.config.js). A no-op on the phones, which register one family per weight through expo-font.
 */
import { Asset } from "expo-asset";
import { Platform } from "react-native";
import { type InterEnv, type InterKey, registerInterFaces } from "./inter-faces.ts";

/** `files`: the three Inter assets, by key (what `require` gives for each). */
export function registerWebInter(files: Readonly<Record<InterKey, number>>): Promise<void> {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof FontFace === "undefined") {
    return Promise.resolve();
  }
  const urls = {
    regular: Asset.fromModule(files.regular).uri,
    medium: Asset.fromModule(files.medium).uri,
    semibold: Asset.fromModule(files.semibold).uri,
  };
  return registerInterFaces({ makeFace: FontFace as unknown as InterEnv["makeFace"], fonts: document.fonts, urls });
}
