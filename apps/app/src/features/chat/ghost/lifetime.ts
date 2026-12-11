/**
 * How long a temporary chat lives: it is the state of the chat it was made in, so it stays while the person moves between tabs and comes back, and ends when they
 * switch to another chat (the main chat or a side chat), sign out or quit. `thread` is the chat on screen (null for the main chat); a tab switch never changes it.
 */
import { useEffect, useRef } from "react";
import { useGhost } from "@/core/chat/ghost-store";

/** Remembers the chat last seen; telling it the chat now wipes the temporary chat when that is another one. */
export function ghostLifetime(first: string | null): (thread: string | null) => void {
  let seen = first;
  return (thread) => {
    if (seen !== thread && useGhost.getState().id !== null) useGhost.getState().close();
    seen = thread;
  };
}

export function useGhostLifetime(thread: string | null): void {
  const follow = useRef<((thread: string | null) => void) | null>(null);
  useEffect(() => {
    follow.current ??= ghostLifetime(thread);
    follow.current(thread);
  }, [thread]);
}

/** A temporary chat stands on the chat on screen: the sidebar lists no row for the new side chat it stands on. Only whether one is open, never its words. */
export function useGhostOpen(): boolean {
  return useGhost((state) => state.id !== null);
}
