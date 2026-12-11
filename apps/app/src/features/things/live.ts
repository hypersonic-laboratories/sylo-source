/**
 * A signed-in build's Tasks, for the designed screens: your Sylo's background runs as the run book keeps them (./run-link.ts), shaped by ./live-model.ts. Stopping goes through the chat's own stop, and a reply through the chat's own aim
 * (features/chat/live-chat.ts); nothing here reaches past them, and nothing here is a sample.
 *
 *   const source = useLiveThings();   // ./source.ts picks it wherever the build isn't the sample-data one
 */
import { useLingui } from "@lingui/react";
import { useEffect, useMemo, useState } from "react";

import { haptic } from "@/design";
import { openChat } from "@/features/sidechats/parts";
import { useSideChats } from "@/features/sidechats/store";
import { useAgentName } from "@/state/onboarding";
import { focusComposerOnChat } from "./focus-composer";
import { type ChatNames, listRead, liveSource } from "./live-model";
import { liveDoes, useRuns } from "./run-link";
import type { ThingsSource } from "./shape";

/** How long the first read may take before the list says it can't reach your Sylo, in place of its bones. */
const READ_GRACE_MS = 10_000;

export const DOES = liveDoes({
  // Chat comes forward as a tab switch, as every hand-off to it does: the way back to the thing is the Things tab
  openChat,
  // the composer focuses once Chat is on screen (the same request the accessory's Ask makes)
  focusComposer: focusComposerOnChat,
  taken: () => haptic("commit"),
  refused: () => haptic("warning"),
});

export function useLiveThings(): ThingsSource {
  const linked = useRuns((s) => s.linked);
  const book = useRuns((s) => s.book);
  const written = useRuns((s) => s.written);
  const hasSynced = useRuns((s) => s.hasSynced);
  const isOffline = useRuns((s) => s.isOffline);
  const isSealed = useRuns((s) => s.isSealed);
  const threads = useSideChats((s) => s.threads);
  const name = useAgentName();
  // why the language: the words are made in liveSource, so a language change builds them again
  const { i18n } = useLingui();
  // the first read still on its way: its bones for a while, then words (a read that never lands is never a spinner that never ends)
  const reading = !linked || !hasSynced;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!reading) {
      setWaited(false);
      return;
    }
    const t = setTimeout(() => setWaited(true), READ_GRACE_MS);
    return () => clearTimeout(t);
  }, [reading]);
  // on its way, or why it can't be read (./live-model.ts `listRead`)
  const read = listRead({ linked, hasSynced, isOffline, isSealed }, waited);
  // a book restored from the last launch (./kept-runs.ts) already holds tasks before the first sync: they are the list, with no bones over them,
  // and the real list replaces them when it lands; words say so under them if it can't be reached
  const held = book.going.length > 0 || book.ended.length > 0;
  const loading = read.loading && !held;
  const { unavailable } = read;
  const chats: ChatNames = useMemo(() => new Map(threads.map((t) => [t.id, t.title])), [threads]);
  return useMemo(() => liveSource({ book, written, chats, name, loading, unavailable }, DOES), [book, written, chats, name, loading, unavailable, i18n.locale]);
}
