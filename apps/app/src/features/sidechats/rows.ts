/**
 * The chats list as the sidebar draws it, one model for every platform (the phone's sidebar, the desktop window's, the web's chats panel): the
 * main chat is always the first row, then the side chats (pinned first, then the newest), or, while the archive is open, the archived ones in their place. Nothing here
 * knows a platform, so none can leave the main chat out or put it elsewhere: SidebarBody draws exactly these rows, in this order.
 */
import type { AppId } from "@/nav/apps";
import type { SideChat } from "./store";

/** The side chats as the list shows them: pinned first, then the newest; archived only when asked. */
export function listed(threads: readonly SideChat[], archived: boolean): SideChat[] {
  return threads.filter((t) => (archived ? t.archived : !t.archived)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}

export type ChatListRow =
  | { kind: "main"; id: null; selected: boolean; unread: boolean }
  | { kind: "side"; id: string; selected: boolean; thread: SideChat; archived: boolean };

export type ChatListInput = {
  threads: readonly SideChat[];
  /** The side chat on screen; null is the main chat. */
  current: string | null;
  /** The app in front: a chat is the selected row only while Chat is. */
  tab: AppId | null;
  mainUnread: boolean;
  showArchived: boolean;
  /** A temporary chat stands on the side chat on screen (features/chat/ghost): its words are no thread, so that new side chat, never written in, is no row. */
  ghost?: boolean;
};

export function chatListRows({ threads, current, tab, mainUnread, showArchived, ghost = false }: ChatListInput): ChatListRow[] {
  const onChat = tab === "chat";
  const shown = ghost ? threads.filter((t) => t.id !== current || t.named || t.kept) : threads;
  const side = (archived: boolean) =>
    listed(shown, archived).map((thread): ChatListRow => ({ kind: "side", id: thread.id, selected: onChat && thread.id === current, thread, archived }));
  return [{ kind: "main", id: null, selected: onChat && current === null, unread: mainUnread }, ...side(showArchived)];
}
