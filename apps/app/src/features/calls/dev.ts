/**
 * The calls screens' dev states: `?calls=<state>` on the Calls list, a call's detail, Phone calls, Your voice and Autonomy puts the sample in
 * the calls store (./sample.ts SAMPLE_CALLS_STATES) while no session is signed in. A dev build's alone: a release build never starts it, and a
 * signed-in session's own calls always win.
 */
import { useLayoutEffect } from "react";

import { useSession } from "@/session/session";

import { SAMPLE_CALLS_STATES, type SampleCallsState, startSampleCalls } from "./sample";

/** Starts the sample laid out at `state` before the first paint, in a dev build with no session's chat. */
export function useSampleCallsRoute(state: string | undefined): void {
  const chat = useSession((s) => s.chat);
  useLayoutEffect(() => {
    if (!__DEV__ || chat || state === undefined) return;
    if ((SAMPLE_CALLS_STATES as readonly string[]).includes(state)) startSampleCalls(state as SampleCallsState);
  }, [chat, state]);
}
