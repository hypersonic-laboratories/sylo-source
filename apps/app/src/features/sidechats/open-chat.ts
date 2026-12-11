/**
 * Going to a chat: what a press on a row of the chats list does (the main chat's row included), and the compose button.
 *
 *   openChat(id)       // that chat on screen (null: the main chat), the sidebar closed
 *   composeChat()      // a new side chat, the composer focused
 */
import { type Href, router } from "expo-router";

import { haptic } from "@/design";
import { livingLevel } from "@/design/motion-choice";
import { useShell } from "@/nav/accessory/store";
import { chatMoved } from "@/nav/back";
import { besideNow } from "@/nav/chat-beside";
import { GREETING } from "@/presence/media/names";
import { playCreatureOneShot } from "@/presence/media/oneshot";
import { useLook } from "@/state/look";
import { useSideChats } from "./store";

/** Put a chat on screen and close the sidebar. False while Sylo is answering (prototype only). */
export function openChat(id: string | null): boolean {
  const from = useSideChats.getState().current;
  if (!useSideChats.getState().open(id)) {
    haptic("warning");
    return false;
  }
  if (useShell.getState().tab === "chat") chatMoved(from, id);
  useSideChats.getState().setDrawer(false);
  // the website's chat beside a page shows it in its column (nav/chat-beside.ts): the page stays
  if (!besideNow()) router.navigate("/chat" as Href);
  return true;
}

/** A new side chat on screen, its composer focused, and your Sylo greeting it as Your Sylo does when opened (not when the person chose Reduced). */
export function composeChat(): boolean {
  const from = useSideChats.getState().current;
  if (!useSideChats.getState().compose()) {
    haptic("warning");
    return false;
  }
  if (useShell.getState().tab === "chat") chatMoved(from, useSideChats.getState().current);
  useSideChats.getState().setDrawer(false);
  if (!besideNow()) router.navigate("/chat" as Href);
  // Chat focuses its composer when this ticks (the same path as Ask from another tab)
  useShell.setState((s) => ({ composerFocus: s.composerFocus + 1 }));
  if (livingLevel(useLook.getState().motion) !== "calm") playCreatureOneShot(GREETING);
  return true;
}
