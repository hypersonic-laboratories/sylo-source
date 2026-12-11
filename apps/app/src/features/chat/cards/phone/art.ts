/**
 * The phone cards' clay pictures (assets/clay, 192 px, made as the Brief's parcel was: apps/app/assets/README.md, "The phone cards' pictures"): a speech
 * bubble heads a text, a desk phone heads a call. Kept apart from the cards so a test that reads one in node never loads an image.
 */
import type { ImageSource } from "expo-image";

export const PHONE_ART: Readonly<Record<"text" | "call", ImageSource>> = {
  text: require("@/assets/clay/text.webp"),
  call: require("@/assets/clay/call.webp"),
};
