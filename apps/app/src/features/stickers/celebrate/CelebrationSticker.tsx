/**
 * The sticker on a celebration card, at any size: the real art (../art, `StickerArt`), always earned, in the creature the caller names (the current look, ../art/look.ts).
 *
 *   <CelebrationSticker id="link-gmail" size={200} species="fox" sweep={peak} />
 *   <CelebrationSticker id="link-gmail" size={200} species="fox" render={(p) => <Something {...p} />} />
 *
 * - The finish's light sweep is the art's own (foil and holo): it plays once when `sweep` turns on, at the card's visual peak, never as the
 *   sticker first mounts (it would cross a sticker still rising at a quarter of its size). Never under Reduce Motion (the art's rule).
 * - The art's holo sheen follows the same seeded tilt the card turns the sticker to (../art/model `stickerTilt`).
 * - A caller may pass `render` to draw anything else in its place (a lab, a test).
 * - Decorative to screen readers (the art hides itself): the card's title and line say the sticker.
 */
import { type StickerFinish, type StickerPack, stickerFor } from "@sylo/protocol/client/stickers";
import type { ReactNode } from "react";
import { View } from "react-native";

import type { Species } from "@/presence/store";

import { StickerArt } from "../art/StickerArt";

/** What the art is given: the same as `StickerArt`'s, less the state (a celebrated sticker is always earned). */
export type CelebrationArtProps = { id: string; size: number; species: Species; finish: StickerFinish; pack: StickerPack; shine: boolean };

/** The art the celebration draws: the sticker as earned, its sweep only when asked. */
const Art = ({ id, size, species, finish, shine }: CelebrationArtProps): ReactNode => (
  <StickerArt id={id} size={size} species={species} state="earned" finish={finish} shine={shine} />
);

export type CelebrationStickerProps = {
  id: string;
  size: number;
  species: Species;
  /** Play the finish's shine sweep (foil, holo) now. */
  sweep?: boolean;
  /** Draw something else in the art's place. */
  render?: (p: CelebrationArtProps) => ReactNode;
};

export function CelebrationSticker({ id, size, species, sweep = false, render }: CelebrationStickerProps) {
  // a sticker this build doesn't know (a newer catalog's) is drawn as a plain paper one in the Hello shape (the art's own fallback)
  const known = stickerFor(id);
  const p: CelebrationArtProps = { id, size, species, finish: known?.finish ?? "paper", pack: known?.pack ?? "hello", shine: sweep };
  return (
    <View style={{ width: size, height: size }} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {render ? render(p) : <Art {...p} />}
    </View>
  );
}
