// Which dot goes when you look. Apart from store.ts so it's tested without the app.
import type { AppId } from "@/nav/tab-table";
import type { SideChat } from "./store";

type Seen = { drawer: boolean; current: string | null; mainUnread: boolean; threads: readonly SideChat[] };

/**
 * What changes once Chat is in front with the sidebar shut: the chat on screen is read, so its dot goes. Null when nothing changes (the sidebar
 * open, another tab in front, or that chat has no dot).
 */
export function seenPatch(st: Seen, tab: AppId | null): { mainUnread?: boolean; threads?: SideChat[] } | null {
  if (st.drawer || tab !== "chat") return null;
  if (st.current === null) return st.mainUnread ? { mainUnread: false } : null;
  const here = st.threads.find((t) => t.id === st.current);
  return here?.unread ? { threads: st.threads.map((t) => (t === here ? { ...t, unread: false } : t)) } : null;
}

/**
 * Each thread's newest reply seen so far (null: the main chat), so a newer one marks it unread. What a launch's first sync holds counts as seen; a
 * mirror before that (the device's own kept copy, or nothing yet) does not seed it, so it says nothing is new: seeded from it, every chat the sync then
 * brought up to date was marked unread a few seconds after the first frame. Nor does a read of older history after the sync (the background reading of side
 * threads' newest pages, core/chat/store.ts `#warmSides`): a seq is the conversation's own, so everything at or below the newest the sync held is something the
 * person could have seen, and only a reply above it, heard live, is new.
 */
export class RepliesSeen {
  readonly #known = new Map<string | null, number>();
  #synced = false;
  /** The newest seq the first sync held, of any thread: a reply at or below it is history, however late a read brings it in. */
  #floor = 0;

  clear(): void {
    this.#known.clear();
    this.#synced = false;
    this.#floor = 0;
  }

  /** The mirror of the conversation as it reads now: the first one after the sync has come in seeds what is already there. */
  settle(hasSynced: boolean, summaries: readonly { id: string; lastReplySeq: number }[], mainReply: number, newest: number): void {
    if (this.#synced || !hasSynced) return;
    this.#synced = true;
    this.#floor = newest;
    for (const s of summaries) this.#known.set(s.id, s.lastReplySeq);
    this.#known.set(null, mainReply);
  }

  /** Whether a reply with `seq` in `id` is new, and the person is not looking at it (`noticed`: the chat is not on screen, or the screen is away). */
  isNew(id: string | null, seq: number, notLookingAt: boolean): boolean {
    return this.#synced && seq > Math.max(this.#known.get(id) ?? 0, this.#floor) && notLookingAt;
  }

  /** `seq` is seen now. */
  know(id: string | null, seq: number): void {
    this.#known.set(id, Math.max(this.#known.get(id) ?? 0, seq));
  }
}
