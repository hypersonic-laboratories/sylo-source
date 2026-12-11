/**
 * The clay pictures at the heads of asks, and a kept preview's picture back from its name (./preview.ts). Kept apart from ./preview.ts so the tests
 * that read previews in node never load an image.
 */
import type { ImageSource } from "expo-image";
import type { AskGlyph } from "../approval/ask";
import { CONFIRM_ART, type ConfirmArtName } from "../confirm/art";

/**
 * The clay picture at the head of an ask, as the confirm cards and the phone cards carry one: an email the envelope, an event the
 * calendar, a share the people, a call the desk phone, a delete the bin, a payment the locked card, a login the keys, Locked the padlock, a level the
 * shield, and anything else the thumbs up.
 */
export const ASK_ART: Partial<Record<AskGlyph, ImageSource>> = {
  send: require("@/assets/clay/brief/inbox.webp"),
  mail: require("@/assets/clay/brief/inbox.webp"),
  calendar: require("@/assets/clay/brief/appointment.webp"),
  share: require("@/assets/clay/brief/people.webp"),
  call: require("@/assets/clay/call.webp"),
  delete: require("@/assets/clay/delete.webp"),
  pay: require("@/assets/clay/card-hidden.webp"),
  login: require("@/assets/clay/keys.webp"),
  locked: require("@/assets/clay/sealed.webp"),
  level: require("@/assets/clay/shield.webp"),
  other: require("@/assets/clay/ask-first.webp"),
};

/** A routine's picture: the calendar, as a confirm card for a routine carries it. */
export const ROUTINE_ART: ImageSource = require("@/assets/topics/calendar.webp");

/** Every kept picture by its name: an ask's glyph, "routine", and each confirm card's picture as "confirm:" and its own name. */
const BY_NAME: ReadonlyMap<string, ImageSource> = new Map<string, ImageSource>([
  ...(Object.entries(ASK_ART) as [string, ImageSource][]),
  ["routine", ROUTINE_ART],
  ...(Object.entries(CONFIRM_ART) as [ConfirmArtName, ImageSource][]).map(([name, art]): [string, ImageSource] => [`confirm:${name}`, art]),
]);

/** A kept picture's name back to the picture (nothing for a name it doesn't know). */
export function previewArt(name: string | undefined): ImageSource | undefined {
  return name === undefined ? undefined : BY_NAME.get(name);
}
