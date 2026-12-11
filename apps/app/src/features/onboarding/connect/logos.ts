/**
 * The logos the connect screens draw: each connector's own mark, bundled (assets/connectors, drawn by scripts/connector-icons.mjs from the
 * SVGs beside them), so a list never waits on a network and works offline. Kept apart from ./look, which the tests read in node.
 *
 * - `glyph`: the mark sits on a tile whose colour follows the theme (white in light, the card's muted grey in dark).
 * - `bleed`: the mark is its own tile (Dropbox's blue square, Todoist's red one), so it fills the plate.
 * - `dark`: the one mark that is dark ink (GitHub) comes in white for the dark theme; every other mark holds on both tiles.
 *
 * A provider this build has no logo for (`logoOf` is undefined) is drawn as its letter by the plate.
 */
import type { ImageSource } from "expo-image";

export type Logo = { source: ImageSource; dark?: ImageSource; bleed?: boolean };

const LOGOS: Readonly<Record<string, Logo>> = {
  gmail: { source: require("@/assets/connectors/gmail.webp") },
  outlook: { source: require("@/assets/connectors/outlook.webp") },
  "google-calendar": { source: require("@/assets/connectors/google-calendar.webp") },
  "google-drive": { source: require("@/assets/connectors/google-drive.webp") },
  "google-docs": { source: require("@/assets/connectors/google-docs.webp") },
  "google-sheets": { source: require("@/assets/connectors/google-sheets.webp") },
  "google-tasks": { source: require("@/assets/connectors/google-tasks.webp"), bleed: true },
  onedrive: { source: require("@/assets/connectors/onedrive.webp") },
  notion: { source: require("@/assets/connectors/notion.webp") },
  github: { source: require("@/assets/connectors/github.webp"), dark: require("@/assets/connectors/github.dark.webp") },
  slack: { source: require("@/assets/connectors/slack.webp") },
  obsidian: { source: require("@/assets/connectors/obsidian.webp") },
  dropbox: { source: require("@/assets/connectors/dropbox.webp"), bleed: true },
  todoist: { source: require("@/assets/connectors/todoist.webp"), bleed: true },
};

export function logoOf(provider: string): Logo | undefined {
  return LOGOS[provider];
}

/** Composio's mark, for the screen that says Sylo connects through it. */
export const COMPOSIO_LOGO: Logo = { source: require("@/assets/connectors/composio.webp"), bleed: true };
