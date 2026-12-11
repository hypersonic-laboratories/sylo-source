/**
 * The app's one holder of to-do and reminder cards (./todo-receipts), and its link to the session's chat: linked beside the details' receipts
 * (session/SessionBridge.tsx), let go of at a sign-out (auth/endSession.ts), placed by the chat's mirror (../link.ts).
 */
import { LiveTodoReceipts, type TodoReceiptsLink } from "./todo-receipts";

export const liveTodoReceipts = new LiveTodoReceipts();

/** Hears `chat`'s to-do and reminder cards for as long as it is the session's. Returns the unlink. */
export function linkTodoReceipts(chat: TodoReceiptsLink): () => void {
  liveTodoReceipts.link(chat);
  return () => liveTodoReceipts.unlink(chat);
}
