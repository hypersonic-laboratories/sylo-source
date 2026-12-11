/**
 * The filmed set, looked up: which species, clips and stills exist (manifest.ts), and the bundled source for each.
 *
 *   hasFilmed("hedgehog", "working")            // true when the set has that state's still
 *   videoOf("hedgehog", "idle-to-working", "dark") // a require()'d source, or null
 *
 * A theme missing a file falls back to the other theme's, so a half-made set still shows the right animal.
 */
import type { AvatarState } from "../rig/pose";
import type { Species } from "../store";
import { FILES, SOURCES } from "./manifest";
import { type MediaTheme, shotFor } from "./names";

/** Where to look when a look's file is missing: the other pill; a clear set missing a file shows the light pill's (never nothing). */
const fallbacks = (theme: MediaTheme): readonly MediaTheme[] =>
  theme === "clear" ? ["clear", "light", "dark"] : theme === "light" ? ["light", "dark"] : ["dark", "light"];

const listed = new Map<Species, ReadonlySet<string>>();
function filesOf(species: Species): ReadonlySet<string> {
  let set = listed.get(species);
  if (!set) {
    set = new Set(FILES[species] ?? []);
    listed.set(species, set);
  }
  return set;
}

const loaded = new Map<Species, Readonly<Record<string, number>>>();
function sourcesOf(species: Species): Readonly<Record<string, number>> {
  let sources = loaded.get(species);
  if (!sources) {
    sources = SOURCES[species]?.() ?? {};
    loaded.set(species, sources);
  }
  return sources;
}

/** The file name a clip or still has in a look, falling back as `fallbacks` says; null when none exists. */
function fileFor(species: Species, clip: string, theme: MediaTheme, ext: "mp4" | "webp"): string | null {
  const files = filesOf(species);
  for (const t of fallbacks(theme)) {
    const name = `${clip}.${t}.${ext}`;
    if (files.has(name)) return name;
  }
  return null;
}

/** True when the set has this clip in any look (clear first, then the pills: `fallbacks`). */
export function hasVideo(species: Species, clip: string): boolean {
  return fileFor(species, clip, "clear", "mp4") !== null;
}

/** True when the set has this clip in this look exactly (a clip made only cut out, like the hatch, has no pill version). */
export function hasOwnVideo(species: Species, clip: string, look: MediaTheme): boolean {
  return filesOf(species).has(`${clip}.${look}.mp4`);
}

export function hasStill(species: Species, clip: string): boolean {
  return fileFor(species, clip, "clear", "webp") !== null;
}

/** True when the set can show this species in this state (at least the state's still: the loop fades in only when it exists). */
export function hasFilmed(species: Species, state: AvatarState): boolean {
  return hasStill(species, shotFor(state).still);
}

export function videoOf(species: Species, clip: string, theme: MediaTheme): number | null {
  const name = fileFor(species, clip, theme, "mp4");
  return name ? (sourcesOf(species)[name] ?? null) : null;
}

export function stillOf(species: Species, clip: string, theme: MediaTheme): number | null {
  const name = fileFor(species, clip, theme, "webp");
  return name ? (sourcesOf(species)[name] ?? null) : null;
}
