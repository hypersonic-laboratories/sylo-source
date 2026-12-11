/**
 * Joining with your other device, on a new phone (features/pairing): no sign-in needed, as the pairing gives the session. No choice first: a phone
 * opens the app's own scanner at once, with Show a code instead under it, and anything else shows its own code at once. A Sylo code the scanner
 * reads is handed over as a link's would be, and the screen takes it.
 * Joined, the offer of recovery words counts as answered and the page goes on by itself, as Join does after the words.
 *
 * Sample-data build, dev only: the same screen in each state (?state=, features/pairing/samples.ts), and the scanner's page in its own
 * (?state=scan|scan-stray|scan-denied|scan-asking), with a stand-in for the camera's picture.
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";

import { MOCK } from "@/api/config";
import { hasHandedCode } from "@/core/pairing/handoff";
import { useJoinPairing } from "@/core/pairing/use-pairing";
import { opening, SCANS_CODES } from "@/features/pairing/here";
import { JoinPairingScreen } from "@/features/pairing/JoinPairingScreen";
import { cameraStays } from "@/features/pairing/reach";
import { ScanCode } from "@/features/pairing/ScanCode";
import { sampleJoin, sampleScan } from "@/features/pairing/samples";
import { PictureStandIn, ScanPage } from "@/features/pairing/scan-parts";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace("/" as Href);
}

function LiveJoinPairing() {
  const how = opening(false);
  const pairing = useSession((s) => s.pairing);
  const state = useJoinPairing(pairing, how === "show" ? "show" : undefined);
  // the camera is the first page on a phone, unless a link already handed a code over
  const [isScanning, setScanning] = useState(() => how === "scan" && !hasHandedCode());
  useOnward(["signed-out", "sign-in-again", "join"]);
  if (isScanning && state.isAvailable && cameraStays(state.step)) {
    const close = () => setScanning(false);
    return (
      <ScanCode
        onScanned={() => {
          close();
          state.takeHanded();
        }}
        onType={() => {
          close();
          state.type();
        }}
        onShow={() => {
          close();
          state.show();
        }}
        onBack={() => {
          close();
          if (how === "scan" && state.step === "idle") leave();
        }}
      />
    );
  }
  return <JoinPairingScreen state={state} onLeave={leave} {...(SCANS_CODES ? { onScan: () => setScanning(true) } : {})} />;
}

function SampleJoinPairing() {
  const params = useLocalSearchParams<{ state?: string }>();
  const sample = __DEV__ ? params.state : undefined;
  const first = sample === undefined || sample === "idle";
  const scan = sampleScan(sample) ?? (first && opening(false) === "scan" ? { status: "scanning" as const, isStray: false } : undefined);
  if (scan) {
    const back = () => router.setParams({ state: "idle" });
    return (
      <ScanPage
        status={scan.status}
        isStray={scan.isStray}
        picture={<PictureStandIn />}
        onSettings={back}
        onType={() => router.setParams({ state: "typing" })}
        onShow={() => router.setParams({ state: "showing" })}
        onBack={back}
      />
    );
  }
  return (
    <JoinPairingScreen
      state={sampleJoin(first && opening(false) === "show" ? "showing" : sample)}
      onLeave={leave}
      {...(SCANS_CODES ? { onScan: () => router.setParams({ state: "scan" }) } : {})}
    />
  );
}

export default MOCK ? SampleJoinPairing : LiveJoinPairing;
