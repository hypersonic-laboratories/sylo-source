/**
 * What floats over a screen that changes the list's notes away from the list itself (Mepedia's globe, a page, its article): what became of
 * the last thing asked, said once (a toast, or aloud), in the list's own words (./view `saidWords`). A forgotten fact is not offered back: the
 * app has no undo for it.
 *
 * Only the screen in front draws it: the screens under the tab stay mounted beneath the one shown, and a toast from each would be one thing
 * said twice.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { announce, useScreenFocused } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Toast } from "@/ui/Toast";
import type { NotedSource } from "./source";
import { useNotedState } from "./use-noted";
import { saidWords } from "./view";

/**
 * `bottom`: where a toast sits. `toastBottom`: where it sits instead (`bottom` unless given): over a tab's nav stack, `toastOver(insets.bottom)`
 * (ui/Toast), so it never rises in from under the nav.
 */
export function NotesOver({
  source,
  bottom,
  toastBottom = bottom,
  active = true,
}: {
  source: NotedSource;
  bottom: number;
  toastBottom?: number;
  active?: boolean;
  onRoom?: (room: number) => void;
}) {
  useLanguageUpdates();
  const state = useNotedState(source);
  const does = source.does;
  const shown = useScreenFocused() && active;
  const [toast, setToast] = useState<string | null>(null);
  // a fade's toast carries Undo, which brings that note back from Faded
  const [faded, setFaded] = useState<string | undefined>(undefined);
  // what became of the last thing asked, said once, and only where this screen is the one in front
  const saidSeq = useRef(state.said?.seq);
  useEffect(() => {
    const said = state.said;
    if (said === undefined || said.seq === saidSeq.current) return;
    saidSeq.current = said.seq;
    if (!shown) return;
    const { words, toast: shows } = saidWords(said);
    setFaded(said.kind === "faded" ? said.line : undefined);
    if (shows) setToast(words);
    else announce(words);
  }, [state.said, shown]);
  const undoFade = faded === undefined ? undefined : state.lines.find((line) => line.id === faded);
  return (
    <Toast
      message={shown ? toast : null}
      onDone={() => setToast(null)}
      bottom={toastBottom}
      {...(undoFade === undefined
        ? {}
        : {
            action: {
              label: t`Undo`,
              onPress: () => {
                does?.weigh(undoFade, { faded: false });
                setToast(null);
              },
            },
          })}
    />
  );
}
