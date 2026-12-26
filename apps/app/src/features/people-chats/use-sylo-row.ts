/** Your Sylo's row over the people: its name, and the last thing said in the main chat, as this device holds it. */
import { t } from "@lingui/core/macro";
import { useMemo } from "react";

import { plainText, splitReply } from "@/features/chat/reply";
import type { ChatItem } from "@/features/chat/store";
import { useChat } from "@/features/chat/store";
import { useSideChats } from "@/features/sidechats/store";
import { useAgentName } from "@/presence";
import type { SyloRow } from "./chat-list";

/** The start of a card's or a code block's own text in a message: a line of a list is words alone. */
const BLOCK = "```";

/** The newest message that has words, on one line; none while it is still being written. */
export function lastSaid(items: readonly ChatItem[]): SyloRow["last"] {
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const item = items[at] as ChatItem;
    if (item.kind === "assistant" && !item.textDone) continue;
    const words = plainText(splitReply(item.text).body.split(BLOCK)[0] as string)
      .replace(/\s+/gu, " ")
      .trim();
    if (words === "") continue;
    return item.kind === "user" ? { words: t`You: ${words}`, at: item.at } : { words, at: item.startedAt };
  }
  return undefined;
}

export function useSyloRow(): SyloRow {
  const name = useAgentName();
  const unread = useSideChats((s) => s.mainUnread);
  // the main chat is the one on the chat's screen, or put by while a side chat is
  const isMain = useSideChats((s) => s.current === null);
  const shown = useChat((s) => s.items);
  const putBy = useSideChats((s) => s.main?.items);
  const items = isMain ? shown : putBy;
  const last = useMemo(() => (items === undefined ? undefined : lastSaid(items)), [items]);
  return useMemo(() => ({ name, unread, ...(last === undefined ? {} : { last }) }), [name, unread, last]);
}
