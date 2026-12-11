/**
 * The clay picture at the head of a confirm card (./ConfirmCard, ./ConfirmList), by what your Sylo asks to do, from the app's own sets: a fact the brain
 * notebook, a page the books, a task the wand, a reminder the appointment, a routine the calendar, an email draft the inbox, a to-do the checklist, and a
 * reaction or an action this app has no words for the thumbs up. Kept apart from ./words so the tests that read the words in node never load an image.
 */
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import type { ImageSource } from "expo-image";

export type ConfirmArtName = "fact" | "page" | "task" | "reminder" | "routine" | "draft" | "todo" | "other";

export const CONFIRM_ART: Readonly<Record<ConfirmArtName, ImageSource>> = {
  fact: require("@/assets/clay/memory.webp"),
  page: require("@/assets/topics/books.webp"),
  task: require("@/assets/clay/acts.webp"),
  reminder: require("@/assets/clay/brief/appointment.webp"),
  routine: require("@/assets/topics/calendar.webp"),
  draft: require("@/assets/clay/brief/inbox.webp"),
  todo: require("@/assets/clay/step-log.webp"),
  other: require("@/assets/clay/ask-first.webp"),
};

/** The picture by the command's first word ("note add" is a fact); a routine's occurrence is a routine. */
const BY_COMMAND: Readonly<Record<string, ConfirmArtName>> = {
  note: "fact",
  details: "fact",
  page: "page",
  task: "task",
  remind: "reminder",
  schedule: "routine",
  mail: "draft",
  todo: "todo",
};

/** The picture's name, for what is kept of the card once it is answered (../asks/kept.ts). */
export function confirmArtName(card: ConfirmCardFrame): ConfirmArtName {
  if (card.what === "routine") return "routine";
  const head = (card.command ?? "").split(" ")[0] ?? "";
  return BY_COMMAND[head] ?? "other";
}

export function confirmArt(card: ConfirmCardFrame): ImageSource {
  return CONFIRM_ART[confirmArtName(card)];
}
