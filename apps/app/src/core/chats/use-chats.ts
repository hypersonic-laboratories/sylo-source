// The hooks for the screens of the person's chats with other people (./face.ts says what each state is). `chats` is the session's (`useSession`), undefined
// where this app has none. Each is a builder over `Hooks`, so that a test runs it with no React under it (session/host.ts), and its `use` wrapper.
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { Chats, ChatsView, Groups, GroupsView, OneChat, OneChatView, OneGroup, OpenGroupView } from "./face.ts";

const NONE: ChatsView = { stand: "closed", shown: [], hidden: [], isRead: false, unread: 0, unsent: 0 };
const NO_GROUPS: GroupsView = { groups: [], invites: [], isRead: false };
const nothing = (): void => undefined;

/** What `read` gives, again each time something of the chats changes. It gives the same object while nothing did. */
function readOf<T>(h: Hooks, chats: Chats | undefined, read: (chats: Chats | undefined) => T): T {
  const subscribe = h.callback((listener: () => void) => chats?.subscribe(listener) ?? nothing, [chats]);
  return h.external(subscribe, () => read(chats));
}

export function chatList(h: Hooks, chats: Chats | undefined): ChatsView {
  h.effect(() => chats?.watch(), [chats]);
  return readOf(h, chats, (from) => from?.view ?? NONE);
}

export function unreadChats(h: Hooks, chats: Chats | undefined): number {
  return readOf(h, chats, (from) => from?.view.unread ?? 0);
}

export function unsentMessages(h: Hooks, chats: Chats | undefined): number | undefined {
  return readOf(h, chats, (from) => (from?.view ?? NONE).unsent);
}

export function reachOf(h: Hooks, chats: Chats | undefined, account: string): ReturnType<Chats["reach"]> {
  return readOf(h, chats, (from) => from?.reach(account));
}

/** A chat on the screen: how it stands, and what the person can do in it. */
export interface ChatOnScreen {
  readonly view: OneChatView;
  readonly chat: OneChat;
}

export function oneChat(h: Hooks, chats: Chats | undefined, account: string): ChatOnScreen | undefined {
  const [held, setHeld] = h.state<{ readonly from: Chats; readonly account: string; readonly chat: OneChat } | undefined>(undefined);
  h.effect(() => {
    const chat = chats?.open(account);
    setHeld(chats === undefined || chat === undefined ? undefined : { from: chats, account, chat });
    return () => chat?.close();
  }, [chats, account]);
  // what is held is of the run before when the person or the session changed: one person's chat is never drawn as another's, not for a frame
  const chat = held?.from === chats && held?.account === account ? held.chat : undefined;
  const subscribe = h.callback((listener: () => void) => chat?.subscribe(listener) ?? nothing, [chat]);
  const view = h.external(subscribe, () => chat?.view);
  return chat === undefined || view === undefined ? undefined : { view, chat };
}

/** The person's groups and the invites to show: kept up to the second while a screen shows them; none where there are no groups. */
export function groupList(h: Hooks, groups: Groups | undefined): GroupsView {
  h.effect(() => groups?.watch(), [groups]);
  const subscribe = h.callback((listener: () => void) => groups?.subscribe(listener) ?? nothing, [groups]);
  return h.external(subscribe, () => groups?.view ?? NO_GROUPS);
}

/** A group on the screen: how it stands, and what the person can do in it. */
export interface GroupOnScreen {
  readonly view: OpenGroupView;
  readonly group: OneGroup;
}

export function oneGroup(h: Hooks, groups: Groups | undefined, chat: string): GroupOnScreen | undefined {
  const [held, setHeld] = h.state<{ readonly from: Groups; readonly chat: string; readonly group: OneGroup } | undefined>(undefined);
  h.effect(() => {
    const group = groups?.open(chat);
    setHeld(groups === undefined || group === undefined ? undefined : { from: groups, chat, group });
    return () => group?.close();
  }, [groups, chat]);
  // as for a chat: one group is never drawn as another, not for a frame
  const group = held?.from === groups && held?.chat === chat ? held.group : undefined;
  const subscribe = h.callback((listener: () => void) => group?.subscribe(listener) ?? nothing, [group]);
  const view = h.external(subscribe, () => group?.view);
  return group === undefined || view === undefined ? undefined : { view, group };
}

/** The list, for the screen that shows it: it is kept up to the second for as long as that is there. */
export function useChatList(...rest: Rest<typeof chatList>): ChatsView {
  return chatList(reactHooks, ...rest);
}

/** What the app's badge counts. */
export function useUnreadChats(...rest: Rest<typeof unreadChats>): number {
  return unreadChats(reactHooks, ...rest);
}

/** How many messages signing out would lose; undefined while this phone can't say. */
export function useUnsentMessages(...rest: Rest<typeof unsentMessages>): number | undefined {
  return unsentMessages(reactHooks, ...rest);
}

/** Whether the person can write to a contact, for that contact's page; undefined while unknown. */
export function useReach(...rest: Rest<typeof reachOf>): ReturnType<Chats["reach"]> {
  return reachOf(reactHooks, ...rest);
}

/** The chat with an account while a screen shows it; undefined before it opened, for a moment, and where there is none. */
export function useOneChat(...rest: Rest<typeof oneChat>): ChatOnScreen | undefined {
  return oneChat(reactHooks, ...rest);
}

/** The person's groups, for the screen that shows them. */
export function useGroupList(...rest: Rest<typeof groupList>): GroupsView {
  return groupList(reactHooks, ...rest);
}

/** A group while a screen shows it; undefined before it opened, for a moment, and where there is none. */
export function useOneGroup(...rest: Rest<typeof oneGroup>): GroupOnScreen | undefined {
  return oneGroup(reactHooks, ...rest);
}
