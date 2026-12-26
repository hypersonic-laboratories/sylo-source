/** From the Chats page to a chat with your Sylo, which is the app's own Chat and no page of this folder. */
import { type Href, router } from "expo-router";

import { haptic } from "@/design";
import { useSideChats } from "@/features/sidechats/store";

/** Your Sylo's chat (null: the main one) in the app under this page, which goes away. */
export function goToSylo(id: string | null): void {
  if (!useSideChats.getState().open(id)) {
    haptic("warning");
    return;
  }
  router.dismissTo("/chat" as Href);
}
