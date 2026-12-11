// biome-ignore-all lint/style/noProcessEnv: a developer tool run by hand.
/**
 * Draws the connector logos the app bundles (assets/connectors/*.webp) from their SVG sources (assets/connectors/src). Run by hand when a
 * source changes; nothing runs it in CI or at build time:
 *
 *   node scripts/connector-icons.mjs
 *
 * Needs `npx` (the resvg-js CLI is fetched on first use) and `magick` (ImageMagick, with WebP). A glyph logo is drawn at 70% of its tile and
 * centred; a "bleed" logo (its own square: Dropbox, Todoist, Composio) fills the tile. The app draws the tile itself (its colour follows
 * the theme), so a logo is a transparent picture, 256 px square: sharp to 4x at a 40 pt tile.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../assets/connectors/", import.meta.url));
const SIZE = 256;
const GLYPH = 0.7;

/** [file, how]: `glyph` sits on the app's tile, `bleed` is the tile. `.dark` is the same logo for the dark theme. */
const LOGOS = [
  ["gmail", "glyph"],
  ["google-calendar", "glyph"],
  ["google-drive", "glyph"],
  ["google-docs", "glyph"],
  ["google-sheets", "glyph"],
  ["google-tasks", "bleed"],
  ["outlook", "glyph"],
  ["onedrive", "glyph"],
  ["notion", "glyph"],
  ["github", "glyph"],
  ["github.dark", "glyph"],
  ["slack", "glyph"],
  ["obsidian", "glyph"],
  ["dropbox", "bleed"],
  ["todoist", "bleed"],
  ["composio", "bleed"],
];

const scratch = mkdtempSync(join(tmpdir(), "connector-icons-"));
try {
  for (const [name, how] of LOGOS) {
    const size = how === "glyph" ? Math.round(SIZE * GLYPH) : SIZE;
    const png = join(scratch, `${name}.png`);
    execFileSync("npx", ["--yes", "@resvg/resvg-js-cli", "--fit-width", String(size), join(root, "src", `${name}.svg`), png], { stdio: "ignore" });
    execFileSync("magick", [
      png,
      "-background",
      "none",
      "-gravity",
      "center",
      "-extent",
      `${SIZE}x${SIZE}`,
      "-quality",
      "92",
      "-define",
      "webp:alpha-quality=100",
      join(root, `${name}.webp`),
    ]);
    process.stdout.write(`${name}.webp\n`);
  }
} finally {
  mkdirSync(scratch, { recursive: true });
  rmSync(scratch, { recursive: true, force: true });
}
