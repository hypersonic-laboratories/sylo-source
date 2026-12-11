/**
 * Joining the account with the recovery words, in the Emergency Kit's place when sign-in finds the account started on another device: the
 * Kit's look with the words typed into it (features/onboarding/join), driving src/core's Recovery as its entry screen does. Joined, the
 * offer of words counts as answered (the account has them) and the page goes on by itself to your Sylo; "Use another email" signs out and
 * goes back to the start. Leaving drops the typed words.
 *
 * Sample-data build, dev only: the same screen on a stand-in (?state=entry|typed|wrong|no-words|cannot|checking|busy).
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { MOCK } from "@/api/config";
import { endSession } from "@/auth/endSession";
import type { Recovery } from "@/core/recovery/recovery";
import { JoinFlow, type JoinView } from "@/features/onboarding/join/flow";
import { Join } from "@/features/onboarding/join/Join";
import { sampleKit } from "@/features/onboarding/kit/sample";
import { useLanguageUpdates } from "@/i18n/Provider";
import { unnamedSylo } from "@/i18n/words";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";
import { joinAnswers, sentenceCase } from "@/state/onboarding";

/** One flow for the page's life, on the session's latest Recovery. */
function useJoinFlow(recovery: Recovery | undefined, seed?: Partial<JoinView>): JoinFlow {
  const latest = useRef(recovery);
  latest.current = recovery;
  const [flow] = useState(() => new JoinFlow(() => latest.current, seed));
  return flow;
}

function LiveJoin() {
  const name = useUnnamed();
  const held = useSession((s) => s.recovery);
  const recovery = useMemo(() => (held === undefined ? undefined : joinAnswers(held)), [held]);
  useOnward(["join"]);
  const flow = useJoinFlow(recovery);
  useEffect(() => {
    void flow.start();
  }, [flow, recovery]);
  useEffect(() => () => flow.leave(), [flow]);
  return <Join flow={flow} onSignOut={() => void endSession()} name={name} />;
}

const SAMPLE_TYPED = "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acq";
/** Twenty-four list words that are nobody's: the stand-in says they don't match. */
const SAMPLE_WRONG = `${SAMPLE_TYPED}uire across act action actor actress actual`;
/** The being before it has a name, as the Join page speaks of it. */
function useUnnamed(): string {
  useLanguageUpdates();
  return sentenceCase(unnamedSylo());
}
const never = <T,>() => new Promise<T>(() => {});

type JoinDevState = "entry" | "typed" | "wrong" | "no-words" | "cannot" | "checking" | "busy" | "found" | "stale";
const JOIN_DEV_STATES: readonly string[] = ["entry", "typed", "wrong", "no-words", "cannot", "checking", "busy", "found", "stale"];

function sampleJoinRecovery(state: JoinDevState): Recovery | undefined {
  if (state === "cannot") return undefined;
  return {
    status: () => (state === "checking" ? never() : Promise.resolve(state === "no-words" ? { kind: "none" } : { kind: "made", at: 1 })),
    show: async () => undefined,
    join: () => (state === "busy" ? never() : Promise.resolve({ ok: false, problem: { kind: "mismatch" } })),
    // the Kit saved for the account: offered ("found"), or too old to open it ("stale", on the tap)
    ...(state === "found" || state === "stale" ? { kit: sampleKit(SAMPLE_WRONG) } : {}),
  };
}

function SampleJoin() {
  const name = useUnnamed();
  const params = useLocalSearchParams<{ state?: string }>();
  const state = (__DEV__ && params.state && JOIN_DEV_STATES.includes(params.state) ? params.state : "entry") as JoinDevState;
  const [recovery] = useState(() => sampleJoinRecovery(state));
  const flow = useJoinFlow(recovery);
  useEffect(() => {
    void flow.start().then(() => {
      if (state === "stale") void flow.openWithFound();
      if (state === "typed" || state === "busy") flow.type(SAMPLE_TYPED);
      if (state === "busy") void flow.join();
      if (state === "wrong") {
        flow.type(SAMPLE_WRONG);
        void flow.join();
      }
    });
    return () => flow.leave();
  }, [flow, state]);
  return <Join flow={flow} onSignOut={() => {}} name={name} />;
}

export default MOCK ? SampleJoin : LiveJoin;
