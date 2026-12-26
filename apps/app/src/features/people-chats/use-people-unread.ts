/** Whether someone wrote and it isn't read yet, for the marks that lead to the chats: the sidebar's button and the bar. Never, where there are no chats. */
import { useUnreadChats } from "@/core/chats/use-chats";
import { useSession } from "@/session/session";

export function usePeopleUnread(): boolean {
  return useUnreadChats(useSession((s) => s.chats)) > 0;
}
