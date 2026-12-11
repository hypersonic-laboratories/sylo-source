/**
 * The quiet card an answer lays out in (./UiPicks, ./UiTable, ./UiChoices, ./UiCards): the Heads-up's family. The card is the bubble's grey, glass over a
 * picture or the Sylo sky (../cards/ground); what you read closely (a ticket, a table) sits on a solid tile inside it, so a table's pinned column and soft
 * edges always meet the colour they were drawn for, and dense words never sit on a busy picture.
 *
 *   ╭──────────────────────────────────╮  the card: radius.card, its ground or glass
 *   │ (clay) SFO to JFK, Friday Nov 6  │  a head inset to line up with the tiles' words
 *   │ ╭──────────────────────────────╮ │
 *   │ │ a ticket, the table           │ │  a tile: bg.surface, the card's corner less its inset
 *   │ ╰──────────────────────────────╯ │
 *   ╰──────────────────────────────────╯
 */
import type { ViewStyle } from "react-native";
import { concentric, radius, useTheme } from "@/design";
import { useCardGround } from "../cards/ground";

/** How far in the tiles sit from the card's edge. */
export const CARD_IN = 10;
/** A tile's corner: the card's, less the inset, so the two curves run side by side. */
export const TILE_CORNER = concentric(radius.card, CARD_IN);
/** How far a tile's words sit from its edge; the card's head lines up with them. */
export const TILE_PAD = 14;

export function useAnswerCard(): { card: ViewStyle[]; tile: ViewStyle } {
  const { colors } = useTheme();
  const { ground, edge } = useCardGround("bubble");
  return {
    card: [{ backgroundColor: ground, borderRadius: radius.card, borderCurve: "continuous" }, ...(edge ? [edge] : [])],
    tile: { backgroundColor: colors.bg.surface, borderRadius: TILE_CORNER, borderCurve: "continuous" },
  };
}
