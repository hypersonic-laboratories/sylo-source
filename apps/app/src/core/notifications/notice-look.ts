// The face a phone's notification draws for your Sylo (modules/sylo-notify): the look the person chose, told to the notification module whenever it
// changes, since a notification is drawn by a headless task that has no screen to read the choice from. The module ships a portrait for each of the
// creatures below (tools/make-notify-avatars.py); any other look (a shape bot, one a newer app gave) is told as "", and the module draws the Sylo's
// initial in a circle instead. src/session/notice-look.test.ts keeps this list the creatures of presence/rig/species.ts.
import { SyloNotify } from "../../../modules/sylo-notify/index.ts";

export const NOTICE_CREATURES: readonly string[] = ["hedgehog", "fox", "bear", "bunny", "owl", "penguin"];

/** The id the notification module is told for a look (the profile's `character`): the creature's own, or "" when the phone has no portrait of it. */
export function noticeLookOf(character: string): string {
  return NOTICE_CREATURES.includes(character) ? character : "";
}

/** Tells the notification module the look, in a build that has the function. Safe to call again. */
export function keepNoticeLook(character: string): void {
  if (SyloNotify !== null && typeof SyloNotify.setLook === "function") {
    SyloNotify.setLook(noticeLookOf(character));
  }
}
