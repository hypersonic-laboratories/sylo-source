/**
 * Where tapping a result goes. Each kind opens its own place, and the sidebar and the search are put away first, so what was asked for is
 * what is on screen:
 *
 *   conversation   that chat, on Chat (the main chat or a side chat)
 *   message        that chat, scrolled to the message and marked (../chat/open-message.ts)
 *   page / fact    Mepedia's page; a fact opens on the page with its receipt open
 *   task           the task's page
 */
import { type Href, router } from "expo-router";

import { openMessage } from "../chat/open-message";
import { type Hit, targetOf } from "../chat/search/model";
import { useSearchOpen } from "../chat/search/open-search";
import { openChat } from "../sidechats/parts";
import { useSideChats } from "../sidechats/store";
import { pageHref } from "./href";
import type { ConversationHit, FactHit, PageHit, PageSource, TaskHit, TaskSource } from "./local";

export type MessageResult = { readonly kind: "message"; readonly key: string; readonly hit: Hit };
export type Result = ConversationHit | MessageResult | PageHit<PageSource> | FactHit<PageSource> | TaskHit<TaskSource>;

/** Opens a result and puts the search (and the sidebar under it) away. False when it could not be opened (a chat switch that waits). */
export function openResult(result: Result): boolean {
  const away = () => {
    useSearchOpen.getState().close();
    useSideChats.getState().setDrawer(false);
  };
  switch (result.kind) {
    case "conversation": {
      const opened = openChat(result.id);
      if (opened) useSearchOpen.getState().close();
      return opened;
    }
    case "message":
      away();
      openMessage(targetOf(result.hit));
      return true;
    case "page":
      away();
      router.navigate(pageHref(result.page.id));
      return true;
    case "fact":
      away();
      router.navigate(pageHref(result.page.id, result.line.id));
      return true;
    case "task":
      away();
      router.navigate(`/things/${encodeURIComponent(result.task.id)}` as Href);
      return true;
  }
}
