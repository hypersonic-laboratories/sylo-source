/**
 * The clay picture at the head of a written piece (./UiQuote), one per kind, from the app's own sets at 192 px or more, so each stays crisp at 40 pt on a 3x
 * phone: the inbox (the Brief's), the speech bubble (the text card's), the pencil and ruler and the laid-out page (topic pictures), and the scroll for a
 * document (the Hub's master of `clay/tool-log`, scaled down). See assets/README.md, "The written pieces' pictures".
 */
import type { UiQuoteKind } from "@sylo/protocol/client/ui";
import type { ImageSource } from "expo-image";

export const QUOTE_ART: Readonly<Record<UiQuoteKind, ImageSource>> = {
  email: require("@/assets/clay/brief/inbox.webp"),
  message: require("@/assets/clay/text.webp"),
  note: require("@/assets/topics/design.webp"),
  post: require("@/assets/topics/newspaper.webp"),
  doc: require("@/assets/clay/doc.webp"),
};
