import { useEffect } from "react";
import { BackHandler, Platform } from "react-native";

import { useSideChats } from "@/features/sidechats/store";

import { forgetChats, takeChatBefore } from "./back";

/**
 * Android's Back inside Chat, when the person moved between chats there (main chat, side chats): back to the chat they were on. With nothing before,
 * it is not handled here and the tabs' Back (nav/back) takes it. `onChat`: Chat is the screen in front; the trail goes as it leaves.
 */
export function useChatBack(onChat: boolean): void {
  useEffect(() => {
    if (!onChat || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const before = takeChatBefore();
      if (before === undefined) return false;
      // a chat that is gone since (archived, deleted) cannot be opened: the tabs' Back takes it
      return useSideChats.getState().open(before.chat);
    });
    return () => {
      sub.remove();
      forgetChats();
    };
  }, [onChat]);
}
