/**
 * The first screen of the desktop app on a computer with no Sylo on it yet: this computer's QR at once, for a phone that has Sylo to scan
 * (features/pairing/HereScreen), over the same pairing the other screens use: the phone approves, this computer joins the account and the
 * walk goes on by itself, as it does after the code and after the recovery words. "New to Sylo? Continue with email" is the one way out, to
 * the email sign-in, which signs up or signs in.
 *
 * Sample-data build, dev only: the same page in each state (?state=showing|showing-code|waiting|joining|joined|ended|unavailable).
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

import { MOCK } from "@/api/config";
import { useJoinPairing } from "@/core/pairing/use-pairing";
import { HereScreen } from "@/features/pairing/HereScreen";
import { computerNoun } from "@/features/pairing/pair-words";
import { sampleHere } from "@/features/pairing/samples";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";

const onEmail = () => router.replace("/sign-in" as Href);
const onBack = () => (router.canGoBack() ? router.back() : router.replace("/sign-in" as Href));
const NOUN = computerNoun(typeof navigator === "undefined" ? "" : navigator.userAgent);

function LiveHere() {
  const pairing = useSession((s) => s.pairing);
  const state = useJoinPairing(pairing, "show");
  useOnward(["signed-out", "sign-in-again", "join"]);
  // a code handed over earlier (a scan, a link) would be typed here; this screen only shows its own, so it shows
  const { step, show } = state;
  useEffect(() => {
    if (step === "typing") show();
  }, [step, show]);
  return <HereScreen kind="device" view={state} noun={NOUN} onRetry={state.retry} onBack={onBack} onEmail={onEmail} />;
}

function SampleHere() {
  const params = useLocalSearchParams<{ state?: string }>();
  return (
    <HereScreen
      kind="device"
      view={sampleHere(__DEV__ ? params.state : undefined)}
      noun={NOUN === "computer" ? "Mac" : NOUN}
      onRetry={() => {}}
      onEmail={() => {}}
    />
  );
}

export default MOCK ? SampleHere : LiveHere;
