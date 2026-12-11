/**
 * What a side chat needs of Uncensored mode: whether the header carries the toggle (the Settings switch is on, or the chat already is Uncensored), whether the chat is Uncensored now, and the
 * choice itself. The choice is kept on this device while the chat is new and empty, switching on and off as often as the person likes, and is sent to the server (rule 1140, which
 * fixes it for good) right before the first message goes.
 */
import { useCallback, useState } from "react";
import { useUncensored } from "./use-uncensored";

export function useUncensoredChat(
  thread: string | null,
  started: boolean,
): {
  /** The header draws the toggle. */
  readonly shown: boolean;
  /** This chat is Uncensored: fixed by the server, or chosen here and about to be fixed with its first message. */
  readonly on: boolean;
  /** The chat is fixed by the server: its mode no longer changes. */
  readonly fixed: boolean;
  /** Switches the choice in a new, empty chat; absent once the chat has a message. */
  readonly toggle: (() => void) | undefined;
  /** To call right before the chat's first message is sent: fixes a chosen chat on the server. */
  readonly beforeSend: () => void;
} {
  const u = useUncensored();
  const { fixChat } = u;
  const [chosen, setChosen] = useState<string | null>(null);
  const fixed = thread !== null && u.chats.includes(thread);
  const choosing = thread !== null && chosen === thread && u.offered && u.on;
  const on = fixed || choosing;
  const shown = thread !== null && ((u.offered && u.on) || fixed);
  const toggle = useCallback(() => setChosen((was) => (thread === null || was === thread ? null : thread)), [thread]);
  const beforeSend = useCallback(() => {
    if (thread === null || !choosing || fixed) return;
    // a refusal (a gate that no longer holds, the cap) leaves the chat as it was: the toggle goes plain
    void fixChat(thread).then((result) => {
      if (!result.ok) setChosen(null);
    });
  }, [choosing, fixChat, fixed, thread]);
  return { shown, on, fixed, toggle: started || fixed ? undefined : toggle, beforeSend };
}
