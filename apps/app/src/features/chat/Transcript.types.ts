import type { ReactElement, ReactNode, Ref } from "react";
import type { ChatListHandle } from "./follow-pin";

import type { StartAt } from "./retain-place";
import type { ChatItem } from "./store";

export type TranscriptProps = {
  items: ChatItem[];
  renderItem: (item: ChatItem, index: number) => ReactElement;
  /** Anything renderItem reads besides the row itself (e.g. whether the greeting still shows its starters):
   *  Legend List only re-renders recycled rows when the data or this value changes. */
  extraData?: unknown;
  /** Height of the floating header: content starts below it. */
  topInset: number;
  /** Rows read from further back, laid out off screen until each is measured (./held-rows.ts): the list then gets them with their heights known. */
  held?: HeldRows;
  /** A row's height when it was measured ahead (Legend List's `getFixedItemSize`), else undefined. */
  knownSize?: (item: ChatItem, index: number) => number | undefined;
  /**
   * Called once the list is shown (at rest where it opens). A `knownSize` that is only a hint for the first frame (./apps/code/task-sizes.ts) is let go then:
   * Legend List trusts a fixed size and neither measures its row nor reads its layout again, so a row that grows or was never that tall would keep the hint.
   * When `knownSize` changes after the first render, the list measures every drawn row again.
   */
  onShown?: () => void;
  /** Rows are being added above the first one (the chat's history is read further back): the rows on screen stay where they are while they are. */
  keepPlace?: boolean;
  /** The chat was left part way up and comes back there (./retain-place.ts): its list starts at this row, and the jump-to-latest circle shows, with its dot when newer rows came. */
  startAt?: StartAt;
  /** A finger began to move the list (native): the first one after an opening lets the rows after a window be read (./scroll-history.ts). */
  onTouched?: () => void;
  /** The list was scrolled by you, or came to its end (native; the web, any scroll): the chat keeps where it is. */
  onScrolled?: () => void;
  /** The list shows a window around an older message, not the end of the conversation: the jump-to-latest circle stays, and `onLatest` closes the window. */
  windowed?: boolean;
  onLatest?: () => void;
  /**
   * Sylo's turn is streaming or working at the end: its growth is followed while you're pinned to the end (./follow.ts), and the
   * jump-to-latest circle doesn't flicker on as each line arrives.
   */
  live?: boolean;
  /**
   * A line in the content, from the first row's top (pt): `onPastTopCut` is told, once per crossing, when the list
   * scrolls past it and back (Sylo's first-run hero: while it's on screen, it is Sylo, and the header
   * keeps its own bust away).
   */
  topCut?: number;
  onPastTopCut?: (past: boolean) => void;
  /**
   * What waits on you at the conversation's end (./asks/ChatAsks.tsx): drawn after the last row, in the rows' column, scrolling with them. Mounted once for
   * the list's life, so a card keeps its state while rows arrive above it.
   */
  footer?: ReactNode;
  /** Rows too few to fill the page rest on its foot, over the composer, as in a chat between people; without it they begin at the top. */
  restsAtFoot?: boolean;
  /** Something at the end waits on you (an ask in `footer`): the jump-to-latest circle carries its dot while the end is out of view. */
  waitsBelow?: boolean;
  /** The composer: rides the keyboard (frame-exact, UI thread) and its height insets the list. */
  composer: ReactNode;
  /** Bottom safe-area inset (the composer sits above it when the keyboard is closed). */
  bottomInset: number;
  /** Within PIN_SLOP (80 pt) of the end (./follow.ts); fires only when it flips. */
  onNearEndChange?: (near: boolean) => void;
  /**
   * You scrolled away from the end yourself (a drag that ended more than 80 pt from it); false again
   * once the list is back near the end by any means. The list's own scrolls (a reveal, a follow) never
   * count: a follow asks this, not the position.
   */
  onAwayChange?: (away: boolean) => void;
  /** Ids of rows at least partly on screen (the ambient priority asks whether the ledger is visible). */
  onVisibleIdsChange?: (ids: string[]) => void;
  listRef?: Ref<ChatListHandle>;
  /** Changes when the screen shows another thread: the list mounts afresh, at its end. */
  listKey?: string;
  /** Shown instead of the list when there are no items (centred between header and composer). */
  empty?: ReactNode;
  /**
   * The list's rows are on screen, painted, with nothing drawn over them: called once per `listKey`, in the commit it happens in, before the frame is painted. Remote's layout holds its wait
   * layer (apps/code/threadWait.ts) until this, so the rows, the pill and the composer come in one frame.
   */
  onDrawn?: () => void;
  /**
   * The list's rows are drawn in its first frame at its end (a task's page, which the sheet holds until it is). On a phone with the app's own scroll view the list is given its room as it
   * mounts and finishes its first pass without scrolling (the view applies the opening offset itself). False for every other list: its place, kept or restored after it opens, is found as it always was.
   */
  landsInFirstFrame?: boolean;
  /** A still wash drawn under the composer while the chat is empty (the empty state's Sky and nav aura); it fades out with the empty state. */
  backdrop?: ReactNode;
};

/** Rows held back from the list while they are laid out off screen, drawn as the list draws them, each height handed to `onSize`. */
export type HeldRows = {
  readonly rows: readonly { readonly row: ChatItem; readonly prev: ChatItem | undefined }[];
  readonly render: (item: ChatItem, prev: ChatItem | undefined) => ReactElement;
  readonly onSize: (index: number, height: number, width: number) => void;
};
