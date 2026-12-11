/**
 * The globe being born over Mepedia's globe, from an import made in Mepedia (./import-birth decides when): onboarding's moment
 * (features/onboarding/born/GlobeBorn), the same model, renderer, timing, words and Reduce Motion, in a modal over the tab, so its
 * Continue is never under the tab bar. Then the globe, as it is.
 *
 * Nothing draws until a moment is owed ("See them in Mepedia" on an import's result). While owed, it watches the pages (the filing's
 * subjects reach them as they come) and the import as the source holds it, and plays once the globe is born, with Mepedia in front; or
 * drops it, playing nothing, once the filing has ended without it. Either way the import's outcome is let go then, and the import is
 * never owed again.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Modal } from "react-native";

import { useReducedMotion, useScreenFocused } from "@/design";
import { GlobeBorn } from "@/features/onboarding/born/GlobeBorn";
import { sentenceCase, useAgentName } from "@/state/onboarding";

import { markGlobeRevealed } from "./globe/revealed";
import { birthGate, doneBirth, type OwedBirth, owedBirth, subjectCount, subscribeBirth } from "./import-birth";
import type { BringsSource } from "./noted/source";
import type { PageEntry, PagesSource } from "./pages/source";
import { usePages } from "./pages/use-pages";

/** How often an owed moment looks again while nothing it watches changes (ms): for the beat a filing has to start. */
const LOOK_AGAIN_MS = 1_000;

export function ImportBirth({ brings, pages }: { brings: BringsSource | undefined; pages: PagesSource }) {
  const owed = useSyncExternalStore(subscribeBirth, owedBirth, owedBirth);
  const [moment, setMoment] = useState<{ batch: string; pages: readonly PageEntry[] } | null>(null);
  const reduced = useReducedMotion();
  const name = sentenceCase(useAgentName());
  return (
    <>
      {owed !== undefined && brings !== undefined && moment === null ? (
        <BirthWatch
          owed={owed}
          brings={brings}
          pages={pages}
          onPlay={(drawn) => {
            markGlobeRevealed();
            setMoment({ batch: owed.batch, pages: drawn });
          }}
        />
      ) : null}
      {moment !== null ? (
        <Modal transparent visible animationType="none" statusBarTranslucent onRequestClose={() => undefined}>
          <GlobeBorn
            pages={moment.pages}
            reduced={reduced}
            name={name}
            onDone={() => {
              doneBirth(moment.batch);
              setMoment(null);
            }}
          />
        </Modal>
      ) : null}
    </>
  );
}

/** Watches the pages and the import while a moment is owed; plays it with Mepedia in front, or drops it. */
function BirthWatch({
  owed,
  brings,
  pages: source,
  onPlay,
}: {
  owed: OwedBirth;
  brings: BringsSource;
  pages: PagesSource;
  onPlay: (pages: readonly PageEntry[]) => void;
}) {
  const focused = useScreenFocused();
  const { pages, loading } = usePages(source);
  const run = useSyncExternalStore(brings.subscribe, () => brings.getState().importing);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, []);
  const gate = birthGate(owed, run, { loading, subjects: subjectCount(pages) }, now);
  useEffect(() => {
    if (gate === "drop") doneBirth(owed.batch);
    else if (gate === "play" && focused) onPlay(pages);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, focused]);
  return null;
}
