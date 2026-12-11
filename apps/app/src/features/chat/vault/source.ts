/**
 * Where the vault request dock's cards come from: the chat with your Sylo (session/session.ts), whose session holds the open requests to
 * change the Vault or the autonomy level (client protocol, rules 819 to 824). The Add a login and Add a card screens answer through the
 * same chat. A dev state can stand a pretend chat in its place (../dev/vault-requests.ts); a real chat always wins over it.
 */
import { create } from "zustand";

import type { ChatStore } from "@/core/chat/store";
import { useSession } from "@/session/session";

/** What the dock and the forms need of the chat: src/core's chat store has it. */
export type VaultRequestChat = Pick<
  ChatStore,
  "takesVaultRequests" | "vaultRequests" | "answerVaultRequest" | "grantLogins" | "onVaultRequests" | "subscribe" | "autonomy"
>;

/** Dev: the pretend chat a dev state put up, if any. */
export const useStandInVaultRequestChat = create<{ chat: VaultRequestChat | undefined }>()(() => ({ chat: undefined }));

/** The chat whose requests the app shows: the signed-in one, else a dev state's stand-in, else none. */
export function useVaultRequestChat(): VaultRequestChat | undefined {
  const live = useSession((s) => s.chat);
  const standIn = useStandInVaultRequestChat((s) => s.chat);
  return live ?? standIn;
}
