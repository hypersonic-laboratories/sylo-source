/**
 * Open a message of the conversation in context: what a fact's source, an import or a link to an older message does. Chat comes forward and
 * its transcript scrolls to the message and marks it (and the quote it rests on, when it has one); a message older than the ones this device holds
 * is read in place around it (client protocol, rules 387 to 395).
 *
 *   openMessage({ seq: 41, thread: "side-1", quote: "my favourite beer is Guinness" })
 *
 * The target is held here, in memory, for Chat to take when it draws: the quote is the person's words and never goes in a route.
 */
import { router } from "expo-router";

import { useShell } from "@/nav/accessory/store";
import { type MessageTarget, useOpenMessage } from "./open-message-store";

export type { MessageTarget };

export function openMessage(target: MessageTarget): void {
  const tab = useShell.getState().tab;
  useOpenMessage.getState().open(target, tab === "chat" ? null : tab);
  router.navigate("/chat");
}
