/**
 * The recovery words on the computer path: the Emergency Kit on the account's real words, after your Sylo moved to a computer and
 * before the egg, with Not now. A computer that is lost or wiped takes your Sylo with it unless its backup and these words bring it back, so
 * the walk offers them here; it never blocks on them. An account that has words already goes straight on; a device that can't make them is
 * told so truly and goes on. Either way, and on Not now, the answer is kept on this device (state/onboarding.ts `answerComputerWords`) and
 * the walk goes on to the egg. Leaving drops the words.
 *
 * Only where the computer's setup is live (path.ts `computer-words`, hidden elsewhere). Sample-data build, dev only: the same screen on
 * sample words (?state=, features/onboarding/kit/sample.ts).
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";

import { MOCK } from "@/api/config";
import type { Recovery } from "@/core/recovery/recovery";
import { EmergencyKit } from "@/features/onboarding/kit/EmergencyKit";
import { KitFlow } from "@/features/onboarding/kit/flow";
import { isKitDevState, playKitState, sampleRecovery } from "@/features/onboarding/kit/sample";
import { useLanguageUpdates } from "@/i18n/Provider";
import { unnamedSylo } from "@/i18n/words";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";
import { answerComputerWords, STEP_ROUTE, sentenceCase } from "@/state/onboarding";

/** One flow for the page's life, on the session's latest Recovery. */
function useKitFlow(recovery: Recovery | undefined, onAnswered: () => void): KitFlow {
  const latest = useRef(recovery);
  latest.current = recovery;
  const [flow] = useState(() => new KitFlow(() => latest.current, onAnswered));
  return flow;
}

/** Before the egg, it's "your Sylo": nobody has named it yet. */
function useUnnamed(): string {
  useLanguageUpdates();
  return sentenceCase(unnamedSylo());
}

function LiveWords() {
  const name = useUnnamed();
  const recovery = useSession((s) => s.recovery);
  // only a device on the account shows words: signed out, or joining, the page goes where the walk says
  useOnward(["meet", "ready"]);
  // one answer, one move, and no way back to words that can't be shown again
  const left = useRef(false);
  const flow = useKitFlow(recovery, () => {
    if (left.current) return;
    left.current = true;
    router.replace(STEP_ROUTE[answerComputerWords()] as Href);
  });
  useEffect(() => {
    void flow.start();
  }, [flow, recovery]);
  useEffect(() => () => flow.leave(), [flow]);
  return <EmergencyKit flow={flow} name={name} onNotNow={() => flow.notNow()} />;
}

function SampleWords() {
  const name = useUnnamed();
  const params = useLocalSearchParams<{ state?: string }>();
  const state = __DEV__ && isKitDevState(params.state) ? params.state : "sealed";
  const [recovery] = useState(() => sampleRecovery(state));
  const flow = useKitFlow(recovery, () => router.replace(STEP_ROUTE[answerComputerWords()] as Href));
  useEffect(() => {
    void playKitState(flow, state);
    return () => flow.leave();
  }, [flow, state]);
  return <EmergencyKit flow={flow} name={name} showAllAtStart={state === "shown" || state === "saving"} onNotNow={() => flow.notNow()} />;
}

export default MOCK ? SampleWords : LiveWords;
