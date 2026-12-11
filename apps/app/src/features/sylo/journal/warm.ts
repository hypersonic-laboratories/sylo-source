/**
 * The Journal read before Your Sylo is opened (session/SessionBridge.tsx links it beside `linkJournal`): once the connection is open and takes the
 * journal, the first page is read a moment later, so the sheet that rises on a tap on the avatar has its days. The read the sheet starts on its own
 * stays: it finds the list held and only refreshes it. A read that fails (the journal is locked until a key comes) leaves nothing wrong behind: the
 * sheet reads again when it opens.
 */
import type { JournalLink } from "./live";

/** How long after the connection opens the read waits: the chat's first draw comes first. */
export const WARM_MS = 1_500;

export type WarmDeps = {
  load: () => void;
  after: (ms: number, run: () => void) => () => void;
};

/** Reads the journal each time the connection opens, until stopped. */
export function warmJournal(chat: JournalLink, { load, after }: WarmDeps): () => void {
  let was = false;
  let wait: (() => void) | undefined;
  const check = () => {
    const now = chat.getSnapshot().isOpen && chat.takesJournal;
    if (now && !was) {
      wait?.();
      wait = after(WARM_MS, () => {
        wait = undefined;
        load();
      });
    }
    was = now;
  };
  const stop = chat.subscribe(check);
  check();
  return () => {
    stop();
    wait?.();
  };
}
