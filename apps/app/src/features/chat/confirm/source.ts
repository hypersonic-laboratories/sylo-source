/**
 * Where the confirm dock's cards come from: the chat with your Sylo (session/session.ts), whose session holds the open confirm cards
 * (client protocol, rules 228 to 231). A dev state can stand a pretend chat in its place (../dev/confirms.ts) to show the dock without
 * signing in; a real chat always wins over it, so nothing pretend shows beside a signed-in session.
 */
import { create } from "zustand";

import type { ChatStore } from "@/core/chat/store";
import { useSession } from "@/session/session";

/** What the dock needs of the chat: src/core's chat store has it. */
export type ConfirmChat = Pick<ChatStore, "confirmCards" | "changedConfirmCards" | "confirm" | "onAutonomy" | "subscribe">;

/** Dev: the pretend chat a dev state put up, if any. */
export const useStandInConfirmChat = create<{ chat: ConfirmChat | undefined }>()(() => ({ chat: undefined }));

/** The chat whose confirm cards the app shows: the signed-in one, else a dev state's stand-in, else none. */
export function useConfirmChat(): ConfirmChat | undefined {
  const live = useSession((s) => s.chat);
  const standIn = useStandInConfirmChat((s) => s.chat);
  return live ?? standIn;
}
