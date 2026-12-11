/**
 * The clay pictures at the head of an answer's card, from the app's own sets: a plane over a list of flights, a bed over places to stay, a map over a
 * place, a calendar over a day's plan, a checklist over a list to tick, and a rising chart over numbers. Kept apart from the cards so the tests that
 * read them in node never load an image.
 */
import type { ImageSource } from "expo-image";

export const ANSWER_ART: Readonly<Record<"fares" | "stays" | "place" | "plan" | "list" | "chart", ImageSource>> = {
  fares: require("@/assets/topics/plane.webp"),
  stays: require("@/assets/clay/hotel.webp"),
  place: require("@/assets/topics/map.webp"),
  plan: require("@/assets/topics/calendar.webp"),
  list: require("@/assets/clay/step-log.webp"),
  chart: require("@/assets/topics/chart-up.webp"),
};
