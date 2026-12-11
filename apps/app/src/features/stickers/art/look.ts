/**
 * The creature every sticker is drawn in: the person's current one, so a switch from the hedgehog to the fox redraws the whole book (and a
 * celebration) as the fox, stickers earned under a previous look included. The species the book stores with each earned sticker is only
 * history; nothing draws it.
 *
 *   stickerLook({ species: "fox", bot: null })       // "fox"
 *   stickerLook({ species: "fox", bot: "star" })     // "hedgehog": a shape bot has no sticker art
 *   stickerLook({ species: "dragon" })               // "hedgehog": no sticker art for it either
 */
import type { Species } from "../../../presence/store";
import { STICKER_IMAGE_IDS } from "./images";

/** The main mascot, which every look without sticker art falls back to. */
const MASCOT: Species = "hedgehog";

/** The look a person has, as far as stickers care: the creature, and whether a bot or a newer app's look stands in for it. */
export type StickerLookInput = { readonly species: string; readonly bot?: string | null; readonly newerLook?: string | null };

/** The species whose art draws the stickers: the current creature when it has sticker art, else the hedgehog. */
export function stickerLook(current: StickerLookInput): Species {
  if (current.bot || current.newerLook) return MASCOT;
  return Object.hasOwn(STICKER_IMAGE_IDS, current.species) ? (current.species as Species) : MASCOT;
}
