/**
 * The Emergency Kit, after sign-in and before your Sylo's name: the designed Kit on the account's real recovery words (features/onboarding/kit).
 * Required on a first device: no Not now. An account that has words already goes straight on; a device that can't make words is told so
 * truly and goes on. Either way the answer is kept on this device, and the walk goes on to the next step not done yet
 * (state/onboarding.ts `answerRecovery`). Leaving drops the words.
 *
 * Sample-data build, dev only: the same screen on sample words (?state=, features/onboarding/kit/sample.ts).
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
import { answerRecovery, ONBOARDING_STEPS, STEP_ROUTE, sentenceCase, useOnboarding } from "@/state/onboarding";

/** One flow for the page's life, on the session's latest Recovery. */
function useKitFlow(recovery: Recovery | undefined, onAnswered: () => void): KitFlow {
  const latest = useRef(recovery);
  latest.current = recovery;
  const [flow] = useState(() => new KitFlow(() => latest.current, onAnswered));
  return flow;
}

/** Before the Name step, it's "your Sylo": nobody has named it yet. */
function useKitName(): string {
  const named = useOnboarding((s) => ONBOARDING_STEPS.indexOf(s.step) > ONBOARDING_STEPS.indexOf("name"));
  const agentName = useOnboarding((s) => s.agentName);
  useLanguageUpdates();
  return named ? agentName : sentenceCase(unnamedSylo());
}

function LiveKit() {
  const recovery = useSession((s) => s.recovery);
  const name = useKitName();
  // only a device on the account shows words: signed out, or joining, the page goes where the walk says
  useOnward(["meet", "ready"]);
  // why replace: there is no way back to words that can't be shown again; one answer, one move
  const left = useRef(false);
  const flow = useKitFlow(recovery, () => {
    if (left.current) return;
    left.current = true;
    router.replace(STEP_ROUTE[answerRecovery()] as Href);
  });
  // read the device and the account, and again when the session's Recovery changes (never from under words on screen)
  useEffect(() => {
    void flow.start();
  }, [flow, recovery]);
  // leaving drops the words, whatever is still on its way
  useEffect(() => () => flow.leave(), [flow]);
  return <EmergencyKit flow={flow} name={name} />;
}

function SampleKit() {
  const params = useLocalSearchParams<{ state?: string; cover?: string }>();
  const state = __DEV__ && isKitDevState(params.state) ? params.state : "sealed";
  const name = useKitName();
  const [recovery] = useState(() => sampleRecovery(state));
  const flow = useKitFlow(recovery, () => {});
  useEffect(() => {
    void playKitState(flow, state);
    return () => flow.leave();
  }, [flow, state]);
  return <EmergencyKit flow={flow} name={name} showAllAtStart={state === "shown" || state === "saving"} devKeepOnHide={__DEV__ && params.cover === "0"} />;
}

export default MOCK ? SampleKit : LiveKit;
