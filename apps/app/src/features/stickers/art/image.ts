/**
 * The filmed sticker images (assets/stickers/<species>/<id>.webp, listed in ./images.ts): the creature in the sticker's pose with its prop,
 * a white die-cut border baked in, on transparency. StickerArt draws one for an earned sticker when the creatures are filmed, and a locked
 * one as that image's silhouette (in the person's current look).
 */
import type { CreatureArt } from "../../../presence/media/art";
import type { Species } from "../../../presence/store";
import { STICKER_IMAGE_IDS, STICKER_IMAGES } from "./images";

const loaded = new Map<Species, Readonly<Record<string, number>>>();

/** The bundled image for a species' sticker, or null when there is none (a newer catalog's id, a species without a set). */
export function stickerImageOf(species: Species, id: string): number | null {
  if (!STICKER_IMAGE_IDS[species]?.includes(id)) return null;
  let sources = loaded.get(species);
  if (!sources) {
    sources = STICKER_IMAGES[species]?.() ?? {};
    loaded.set(species, sources);
  }
  return sources[id] ?? null;
}

/**
 * The image an earned sticker is drawn as: its filmed image when the creatures are filmed and the set has one, else null (drawn in code).
 * StickerArt draws it, and the celebration's peel cuts its flap to the same outline (the image's own die-cut, not the drawn shape's).
 */
export function earnedStickerImage(art: CreatureArt, species: Species, id: string): number | null {
  return art === "filmed" ? stickerImageOf(species, id) : null;
}

/**
 * The image a locked sticker's silhouette is cut from: the person's current look's filmed image when the creatures are filmed and the set
 * has one, else null (the drawn locked state: the shape and the prop's outline).
 */
export function lockedStickerImage(art: CreatureArt, currentSpecies: Species, id: string): number | null {
  return art === "filmed" ? stickerImageOf(currentSpecies, id) : null;
}
