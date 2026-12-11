/**
 * withSyloSymbols: puts the Sylo tab glyphs (custom SF Symbol sets, and the selected images) into the
 * iOS asset catalog on every prebuild.
 *
 * Source: assets/ios-symbols/*.symbolset, generated and committed by scripts/brand/make-nav-symbols.mjs
 * (prebuild and EAS never run the generator). NativeTabs loads them by name through `xcasset`
 * (`[UIImage imageNamed:]`); UIKit sizes and weights them exactly like SF Symbols.
 *
 * - Images.xcassets is a folder reference, so new sets compile with no pbxproj edit.
 * - Stale `sylo*.symbolset` copies are removed first (prebuild without --clean keeps old folders).
 * - assets/ios-symbols/review/ (the pod and plush directions, for the dev `?iconset=` switch) is
 *   opt-in: copied only when SYLO_REVIEW_ICONS=1 (the `prebuild:ios` script sets it) or
 *   EAS_BUILD_PROFILE=development. Any other build (Release, TestFlight, any EAS profile) ships
 *   without them; JS can't reach them in release anyway (src/nav/glyphSet.ts).
 * - A missing name would show an empty tab slot, so a set without its Regular-M drawing or the
 *   `template-version` note (actool drops or mis-sizes those) fails the prebuild instead.
 * - The selected images (`sylo.<tab>.selected.imageset`: vector PDFs in the selected ink, Any, Dark and
 *   both under Increase Contrast; src/nav/selectedInk.ts) go in too, and must say
 *   `"template-rendering-intent": "original"`: a template image would be tinted one colour, the
 *   gradient lost. NativeTabs shows them once SELECTED_GRADIENT_IN_BINARY is true.
 */
const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withDangerousMod } = require("expo/config-plugins");

const SRC = "assets/ios-symbols";
const OURS = /^sylo[.-].+\.(symbolset|imageset)$/;

function copySets(from, catalog) {
  let n = 0;
  for (const e of fs.readdirSync(from)) {
    if (!OURS.test(e)) continue;
    const dir = path.join(from, e);
    if (e.endsWith(".imageset")) {
      const contents = JSON.parse(fs.readFileSync(path.join(dir, "Contents.json"), "utf8"));
      const files = (contents.images ?? []).map((i) => i.filename);
      if (contents.properties?.["template-rendering-intent"] !== "original" || !files.length || files.some((f) => !fs.existsSync(path.join(dir, f)))) {
        throw new Error(`[withSyloSymbols] ${e}: needs its PDFs and "template-rendering-intent": "original" (regenerate with make-nav-symbols.mjs)`);
      }
      fs.cpSync(dir, path.join(catalog, e), { recursive: true });
      n++;
      continue;
    }
    const svg = fs.readdirSync(dir).find((f) => f.endsWith(".svg"));
    const text = svg ? fs.readFileSync(path.join(dir, svg), "utf8") : "";
    if (!text.includes('id="Regular-M"') || !text.includes('id="template-version"')) {
      throw new Error(`[withSyloSymbols] ${e}: needs a Regular-M glyph and the template-version note (regenerate with make-nav-symbols.mjs)`);
    }
    fs.cpSync(dir, path.join(catalog, e), { recursive: true });
    n++;
  }
  return n;
}

module.exports = function withSyloSymbols(config) {
  return withDangerousMod(config, [
    "ios",
    async (c) => {
      const root = c.modRequest.projectRoot;
      const catalog = path.join(IOSConfig.Paths.getSourceRoot(root), "Images.xcassets");
      if (!fs.existsSync(catalog)) throw new Error(`[withSyloSymbols] no asset catalog at ${catalog}`);
      for (const e of fs.readdirSync(catalog)) if (OURS.test(e)) fs.rmSync(path.join(catalog, e), { recursive: true });
      const from = path.join(root, SRC);
      const shipped = copySets(from, catalog);
      if (shipped === 0) throw new Error(`[withSyloSymbols] no symbol sets in ${SRC} (run node scripts/brand/make-nav-symbols.mjs)`);
      const wantReview = process.env.SYLO_REVIEW_ICONS === "1" || process.env.EAS_BUILD_PROFILE === "development";
      const review = path.join(from, "review");
      if (wantReview && fs.existsSync(review)) copySets(review, catalog);
      return c;
    },
  ]);
};
