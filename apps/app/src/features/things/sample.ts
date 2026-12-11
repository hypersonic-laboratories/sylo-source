/**
 * Things for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1) and its dev states: the designed week of samples (./mock.ts, ./store.ts),
 * through the same interface a signed-in build's runs come through (./shape.ts). Nothing here is reachable from a signed-in build
 * (./source.ts picks by `MOCK`, which is never true in a shipped app).
 *
 * Everything the samples offer is what the design always offered: Answer in Chat and Open in Chat put a thing's draft in the composer
 * (never sent), Stop watching and Mark done move the thing at once and offer Undo, and the starters begin a sentence in Chat.
 */

import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { useMemo } from "react";
import { haptic } from "@/design";
import { useAgentName } from "@/state/onboarding";
import { openInChat } from "./handoff";
import type { ThingAct, ThingsSource } from "./shape";
import { useThings } from "./store";
import { isClosed, type Thing } from "./types";

/** Stop watching (a watch) or Mark done (anything else): at once, in place, with Undo; `commit` haptic. */
export function closeSample(thing: Thing) {
  haptic("commit");
  useThings.getState().close(thing.id, thing.state === "watching" ? "stopped" : "done");
}

function chatAct(thing: Thing): ThingAct {
  const draft = thing.draft ?? "";
  return {
    id: "chat",
    label: thing.state === "needs" ? t`Answer in Chat` : t`Open in Chat`,
    hint: t`Puts “${draft}” in the message box. Nothing is sent until you send it.`,
    run: () => openInChat(draft),
  };
}

export function useSampleThings(): ThingsSource {
  const things = useThings((s) => s.things);
  const loading = useThings((s) => s.loading);
  const undoable = useThings((s) => s.undoable);
  const name = useAgentName();
  // why the language: the words are made here, so a language change builds them again
  const { i18n } = useLingui();
  return useMemo(
    () => ({
      things,
      loading,
      unavailable: null,
      words: {
        on: t`On it`,
        doneNote: null,
        activityNote: null,
        emptyTitle: t`No tasks yet.`,
        emptyLede: t`Hand me anything that takes more than one go. It lives here while I work on it.`,
        footnote: (empty) =>
          empty
            ? t`In this preview, ${name} doesn’t check, book or buy anything on its own.`
            : t`These are samples, so you can see how Tasks works. In this preview, ${name} doesn’t check, book or buy anything on its own.`,
        pageNote: t`A sample, so you can see how Tasks works. In this preview, ${name} doesn’t check, book or buy anything on its own.`,
      },
      answer: chatAct,
      openChat: () => null,
      acts: (thing) => {
        if (isClosed(thing.state)) return [chatAct(thing)];
        const watching = thing.state === "watching";
        const close: ThingAct = {
          id: "close",
          label: watching ? t`Stop watching` : t`Mark done`,
          hint: watching ? t`${name} stops checking. You can undo it.` : t`Moves it to Done. You can undo it.`,
          run: () => closeSample(thing),
        };
        return [chatAct(thing), close];
      },
      said: () => null,
      undo: undoable
        ? { thingId: undoable.thingId, message: undoable.message, run: () => useThings.getState().undo(), dismiss: () => useThings.getState().dismissUndo() }
        : null,
    }),
    [things, loading, undoable, name, i18n.locale],
  );
}
