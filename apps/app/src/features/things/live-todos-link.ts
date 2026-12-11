/**
 * The app's one live to-do list (./live-todos.ts), and its link to the session's chat.
 *
 *   const unlink = linkTodos(chat);   // session/SessionBridge.tsx, beside the sticker book's link
 *   liveTodos                         // ./todo-store.ts reads it wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does: a to-do ticked in one place shows in the other, and a tick made while the
 * connection is down is sent when it comes back.
 */
import { newId } from "@/core/platform/random";

import { liveTodoReceipts } from "@/features/chat/noted/todo-receipts-link";

import { LiveTodos, type TodosLink } from "./live-todos";
import { clockNow } from "./time";

export const liveTodos = new LiveTodos({ newId, now: clockNow, removed: (id) => liveTodoReceipts.gone(id) });

/** Reads `chat`'s to-do list for as long as it is the session's. Returns the unlink. */
export function linkTodos(chat: TodosLink): () => void {
  liveTodos.link(chat);
  return () => liveTodos.unlink(chat);
}
