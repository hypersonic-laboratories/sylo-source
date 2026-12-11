/**
 * A temporary chat's messages as the chat's own list takes them: the person's words as a user row and Sylo's as an assistant row, built here from `useGhost`'s
 * words and handed to the transcript for this screen only. They are never put in the chat store, so no record, history, search or sync ever holds them.
 */
import type { GhostMessage } from "@/core/chat/ghost-store";
import type { AssistantItem, ChatItem, UserItem } from "../store";

/** The line over the first message: what a temporary chat keeps, drawn as the first row so it scrolls away with the conversation. */
export const GHOST_LINE_ID = "ghost-line";

export type GhostRowKind = "line" | "mine" | "theirs";

const BASE_AT = 0;

function mine(message: GhostMessage): UserItem {
  return { kind: "user", id: message.id, text: message.text, at: BASE_AT };
}

function theirs(message: GhostMessage): AssistantItem {
  return {
    kind: "assistant",
    id: message.id,
    trigger: "message",
    startedAt: BASE_AT,
    firstEventAt: BASE_AT,
    steps: [],
    text: message.text,
    textAt: BASE_AT,
    textDone: message.say !== "streaming",
    phase: message.say === "streaming" ? "writing" : "done",
    completedAt: message.say === "streaming" ? null : BASE_AT,
  };
}

/** The rows of the temporary chat on screen, oldest first; none until its first message. */
export function ghostItems(messages: readonly GhostMessage[]): ChatItem[] {
  if (messages.length === 0) return [];
  const line = theirs({ id: GHOST_LINE_ID, from: "sylo", text: "", say: "done" });
  return [line, ...messages.map((message) => (message.from === "person" ? mine(message) : theirs(message)))];
}
