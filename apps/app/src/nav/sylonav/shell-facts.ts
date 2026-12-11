/**
 * What the bar remembers of the last run (core/cache/shell-snapshot.ts), for `useBar`: the badges it draws before the sync, and the writer that keeps
 * the live ones for the next launch. The apps' order is the record's (apps/record.ts), which reads the same snapshot.
 *
 *   const shown = useShownBadges(live);        // live badges, or the last run's until the first sync has come in
 *   useShellKeeper(record, lasting);            // keeps the record and the badges that outlast a session, once they are the live ones
 *
 * Only live state is kept: a badge drawn from the snapshot is never written back as if it were new, and nothing here sends or acts on a kept value.
 */

import type { AppEntry } from "@sylo/protocol/client/apps";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { type ShellBadges, shownBadges } from "@/core/cache/shell-snapshot";
import { useChat } from "@/features/chat/store";
import { useRuns } from "@/features/things/run-link";
import { shell } from "@/state/shell";

/**
 * Whether the live badges are complete, so they may take over from the last run's: the session's first sync has come in and read something (a sealed Sylo's
 * sync that read nothing has not), the tasks it named are in the run book, and the chat has drawn it (the Chat tab's count of waiting decisions and a side
 * chat's unread come from that draw, which a first sync holds back for the finished tasks read after it: until it is drawn they read none, and a hand-over
 * earlier would take the badge away and bring it back, or count the tasks up one at a time). One swap, from the last run's to the person's Sylo's, and none
 * when they are the same. Stays true for the rest of the session.
 */
function useSyncedOnce(): boolean {
  const synced = useRuns((s) => s.hasSynced && !s.isSealed);
  const drawn = useChat((s) => s.drewSynced);
  const once = useRef(false);
  if (synced && drawn) {
    once.current = true;
  }
  return once.current;
}

/** The badges to draw: `live` once the sync has come in, and before it `live` where it has a value and the last run's where it has none. */
export function useShownBadges(live: ShellBadges): ShellBadges {
  const kept = useSyncExternalStore(shell.subscribe, shell.badges, shell.badges);
  const synced = useSyncedOnce();
  return useMemo(() => shownBadges(synced, live, kept), [synced, live.chat, live.tasks, live.dot, kept]);
}

/**
 * Keeps the live record and the live badges for the next launch, and writes what is waiting when the app leaves the screen. `lasting` is what the sync of a
 * next launch will say again: the counts of waiting decisions and tasks in flight, and whether a card waits in another chat. Not an unseen reply, which a launch forgets.
 */
export function useShellKeeper(record: { readonly entries: readonly AppEntry[]; readonly live: boolean; readonly empty: boolean }, lasting: ShellBadges): void {
  const synced = useSyncedOnce();
  useEffect(() => {
    if (record.live) {
      shell.keepApps(record.entries);
    } else if (record.empty) {
      // the sync read that the person's Sylo keeps no record of the bar: the next launch draws the build's own order, and the badges are kept all the same
      shell.keepApps(null);
    }
  }, [record.live, record.empty, record.entries]);
  useEffect(() => {
    if (synced) {
      shell.keepBadges(lasting);
    }
  }, [synced, lasting.chat, lasting.tasks, lasting.dot]);
  useEffect(() => {
    const away = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        shell.flush();
      }
    });
    // a page being closed or hidden (the web build and the desktop window) does not always say it through the app state
    const page = globalThis as {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    page.addEventListener?.("pagehide", shell.flush);
    return () => {
      away.remove();
      page.removeEventListener?.("pagehide", shell.flush);
    };
  }, []);
}
