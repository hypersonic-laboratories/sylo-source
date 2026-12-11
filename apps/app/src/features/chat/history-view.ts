/** What the chat on screen knows of the history behind it (core/chat/store.ts `HistoryView`), mirrored for the screen: in memory alone. */
import { create } from "zustand";

import type { HistoryView } from "@/core/chat/store";

export type ShownHistory = {
  /** The chat shows the messages around an old one, not its live end. */
  readonly windowed: boolean;
  /** Messages are kept before the first of the window, and after its last. */
  readonly before: boolean;
  readonly after: boolean;
  /** The chats (the main chat as "") with nothing earlier than they show. */
  readonly exhausted: ReadonlySet<string>;
  /** The chats (the main chat as "") whose newest page was read on this connection: it is read again only once something new comes of the chat. */
  readonly opened: ReadonlySet<string>;
  /**
   * The chat on screen holds no message of its own (the sync's latest messages were all in other chats): whatever else it draws, its newest page is
   * still to be read. False while nothing is known (no live chat), so only a live chat that holds none asks.
   */
  readonly bare: boolean;
  /** A page is on its way. */
  readonly reading: boolean;
  /** The connection the chat is on (one more at each `welcome`): an answer that said this connection can't be asked holds until it changes. */
  readonly connection: number;
};

const NONE: ShownHistory = {
  windowed: false,
  before: false,
  after: false,
  exhausted: new Set(),
  opened: new Set(),
  bare: false,
  reading: false,
  connection: 0,
};

export const useHistoryView = create<ShownHistory>()(() => NONE);

/** Mirrors the core chat's view of its history; the store is touched only when something it holds moved. */
export function showHistory(view: HistoryView | undefined, thread: string | null): void {
  const now = useHistoryView.getState();
  // a window of another chat is not this one's: its rows are not on screen
  const windowed = view?.window !== undefined && (view.window.thread ?? null) === thread;
  const next: ShownHistory =
    view === undefined
      ? NONE
      : {
          windowed,
          before: windowed && view.more.before,
          after: windowed && view.more.after,
          exhausted: view.exhausted,
          opened: view.opened,
          bare: !view.holds(thread ?? undefined),
          reading: view.reading,
          connection: view.connection,
        };
  if (
    now.windowed === next.windowed &&
    now.before === next.before &&
    now.after === next.after &&
    now.exhausted === next.exhausted &&
    now.opened === next.opened &&
    now.bare === next.bare &&
    now.reading === next.reading &&
    now.connection === next.connection
  )
    return;
  useHistoryView.setState(next);
}
