/**
 * How one chat stands on the list, for the screens that need only that (the chat's own ⋯, Mute on a contact's page): whether it is listed, muted or hidden.
 * It neither keeps the list up to the second (`watch`, which is the list's own screen's) nor draws again for a change of any other chat: the same answer is the
 * very same object, so React keeps what it drew.
 */
import { useCallback, useSyncExternalStore } from "react";

import type { Chats, ChatsView } from "@/core/chats/face";

export interface ListedState {
  readonly isListed: boolean;
  readonly muted: boolean;
  readonly isHidden: boolean;
}

const state = (isListed: boolean, muted: boolean, isHidden: boolean): ListedState => ({ isListed, muted, isHidden });
const NONE = state(false, false, false);
const SHOWN = state(true, false, false);
const SHOWN_MUTED = state(true, true, false);
const HIDDEN = state(true, false, true);
const HIDDEN_MUTED = state(true, true, true);

export function listedState(view: Pick<ChatsView, "shown" | "hidden">, account: string): ListedState {
  const hidden = view.hidden.find((each) => each.account === account);
  if (hidden !== undefined) return hidden.muted ? HIDDEN_MUTED : HIDDEN;
  const shown = view.shown.find((each) => each.account === account);
  if (shown !== undefined) return shown.muted ? SHOWN_MUTED : SHOWN;
  return NONE;
}

export function useListedState(chats: Pick<Chats, "view" | "subscribe">, account: string): ListedState {
  const subscribe = useCallback((changed: () => void) => chats.subscribe(changed), [chats]);
  const read = () => listedState(chats.view, account);
  return useSyncExternalStore(subscribe, read, read);
}
