/**
 * Keys, after sign-in on a first device and after Join on a second: the designed forge on the device src/core really made
 * (features/onboarding/keys). It watches src/core's report of the device being made (core/device/making.ts) and the custody the app last saw,
 * and asks the core for nothing but its own retry of a failed enrolment. Shown only where the device was made for the account here
 * (state/onboarding.ts `heardDeviceMaking`); going on from it is kept on this device, and the walk goes on (the Kit, or past it once joined).
 *
 * Sample-data build: the prototype's Keys on the mock key maker; in a dev build, the signed-in one's states on a stand-in (?state=real-…).
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";

import { MOCK } from "@/api/config";
import { deviceCustodyState } from "@/core/device/custody-state";
import { deviceMaking, watchDeviceMaking } from "@/core/device/making";
import { PrototypeKeys } from "@/features/keys/PrototypeKeys";
import { KeysFlow, type KeysSource } from "@/features/onboarding/keys/flow";
import { Keys } from "@/features/onboarding/keys/Keys";
import { useKeysPlace } from "@/features/onboarding/keys/place";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";
import { leftKeys, STEP_ROUTE, useOnboarding } from "@/state/onboarding";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ ? (require("@/features/onboarding/keys/sample") as typeof import("@/features/onboarding/keys/sample")) : undefined;

/**
 * What the live step reads: src/core's report, the custody the app last saw, what this device kept of the step, whether the session found the
 * device on the account, and the chat's own retry (what the core does on a return to the foreground), offered only while there is a chat.
 */
const LIVE_SOURCE: KeysSource = {
  making: deviceMaking,
  custody: () => deviceCustodyState()?.custody,
  watch: (listener) => watchDeviceMaking(() => listener()),
  kept: () => useOnboarding.getState().keys,
  onAccount: () => useSession.getState().standing === "on",
  canRetry: () => useSession.getState().chat !== undefined,
  retry: () => {
    const chat = useSession.getState().chat;
    if (chat === undefined) return false;
    chat.retryNow();
    return true;
  },
};

function LiveKeys() {
  const place = useKeysPlace();
  const madeAt = useOnboarding((s) => s.keys?.at ?? null);
  // only a device on the account: signed out, sent back to sign in or joining, the page goes where the walk says
  useOnward(["meet", "ready"]);
  // why replace: the keys exist, so there's no way back to them; one move on
  const left = useRef(false);
  const [flow] = useState(
    () =>
      new KeysFlow(LIVE_SOURCE, () => {
        if (left.current) return;
        left.current = true;
        router.replace(STEP_ROUTE[leftKeys()] as Href);
      }),
  );
  // hear the report, and read it again as the session moves (the device read on a relaunch, the standing known, a chat to retry with)
  const standing = useSession((s) => s.standing);
  const hasChat = useSession((s) => s.chat !== undefined);
  useEffect(() => {
    flow.start();
  }, [flow, standing, hasChat]);
  useEffect(() => () => flow.leave(), [flow]);
  return <Keys flow={flow} place={place} madeAt={madeAt} />;
}

function SampleLiveKeys({ made, rm }: { made: () => ReturnType<NonNullable<typeof samples>["sampleKeysSource"]>; rm: string | undefined }) {
  useDevReduceMotion(rm);
  const [{ source, place, phase }] = useState(made);
  const [flow] = useState(() => new KeysFlow(source, () => {}, phase === undefined ? {} : { phase }));
  useEffect(() => {
    flow.start();
    return () => flow.leave();
  }, [flow]);
  return <Keys flow={flow} place={place} madeAt={null} />;
}

function SampleKeys() {
  const params = useLocalSearchParams<{ state?: string; rm?: string }>();
  const { state } = params;
  if (samples?.isKeysDevState(state)) return <SampleLiveKeys made={() => samples.sampleKeysSource(state)} rm={params.rm} />;
  return <PrototypeKeys />;
}

export default MOCK ? SampleKeys : LiveKeys;
