/**
 * Let's do it: Chat comes forward with the idea over the composer as what the message is about, and a request ready in it ("Can you draft my reply
 * to Kunwar?"). Nothing is sent: the person reads it, changes it if they like, and presses send. The idea
 * leaves the list at once, and Undo brings it back.
 */
import { START_TITLES } from "@sylo/protocol/client/ideas";
import { router } from "expo-router";

import { CONNECT_SHEET } from "@/features/chat/onboarding/actions";
import { clearReference } from "@/features/chat/reference-actions";
import { useChat } from "@/features/chat/store";
import { openInChat } from "@/features/things/handoff";

import { draftFor } from "./model";
import type { Idea, IdeasSource } from "./shape";
import { starterAsk, starterNeeds } from "./starters";

/** The getting-started idea that offers a morning brief of the inbox: its title is the one `@sylo/loop` idea-start writes (the protocol holds it for both). */
export const EMAIL_BRIEF_START = START_TITLES.email;

/**
 * A tap on the email starter opens the connect flow, since the brief needs the inbox first, and the idea stays on the list: it leaves by itself once email is
 * connected (the edge stops offering it). Hand-off: the routine that sends the brief is the email-brief work's; once it exists, this starter starts it.
 */
export function letsDoIt(idea: Idea, source: Pick<IdeasSource, "take">) {
  if (idea.origin === "start" && idea.title === EMAIL_BRIEF_START) {
    router.push(CONNECT_SHEET);
    return;
  }
  // a starter that needs something connected opens the connect flow, as the email starter above does: the list shows it only while it is not connected
  // (./starter-needs.ts), so a tap here is never from a person who has it
  if (starterNeeds(idea.id) !== undefined && starterNeeds(idea.id) !== "nothing") {
    router.push(CONNECT_SHEET);
    return;
  }
  source.take(idea.id);
  // a starter is asked for in words written for it, ending where the person's own go
  openInChat(starterAsk(idea.id) ?? draftFor(idea), { kind: "idea", label: idea.title });
}

/** Undo for Let's do it: the idea is back on the list, so Chat stops being about it, and its words leave the composer if they are untouched. */
export function takeBackLetsDo() {
  if (useChat.getState().reference?.kind === "idea") clearReference();
}
