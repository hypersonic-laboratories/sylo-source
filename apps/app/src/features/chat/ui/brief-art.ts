/**
 * Each kind of brief item's picture: the app's own clay set (assets/clay/brief, 192 px copies of the Hub's 1024 px masters, apps/hub/art), as Ideas and the chat's
 * starters wear it. Kept apart from ./UiBriefParts so the tests that read the card in node never load an image.
 */
import type { BriefKind } from "@sylo/protocol/client/ui";
import type { ImageSource } from "expo-image";

export const KIND_ART: Readonly<Record<BriefKind, ImageSource>> = {
  package: require("@/assets/clay/brief/parcel.webp"),
  calendar: require("@/assets/clay/brief/appointment.webp"),
  booking: require("@/assets/clay/brief/table.webp"),
  // someone waits on the person: a card with a face
  waiting: require("@/assets/clay/brief/people.webp"),
  travel: require("@/assets/clay/brief/flight.webp"),
  bill: require("@/assets/clay/brief/price.webp"),
  // what is none of the rest is, nearly always, a mail worth a look
  other: require("@/assets/clay/brief/inbox.webp"),
};
