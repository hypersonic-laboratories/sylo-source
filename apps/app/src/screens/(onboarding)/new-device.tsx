/**
 * The new-device page, first in the Emergency Kit's place when sign-in finds the account started on another device (features/onboarding/join):
 * this device's own code at once, for a device on the account to approve; "Use my recovery words instead" opens Join over it, and Back from
 * Join comes here again. The code is made only while the page is in view, so one shown under Join isn't renewed for nobody, and coming back
 * (or opening the app again) shows a fresh one. Joined, the offer of words counts as answered and the page goes on by itself, as Join does.
 *
 * Sample-data build, dev only: the same page on the pairing's stand-ins (?state=, features/pairing/samples.ts `sampleJoin`), plus `qr` (the
 * QR shown), `promoted` (the words offered after the minute), `told` (the other devices were sent the join notice) and `ended-wrong_account`
 * (approved from another account).
 */
import { type Href, router, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { MOCK } from "@/api/config";
import { endSession } from "@/auth/endSession";
import { useJoinPairing } from "@/core/pairing/use-pairing";
import { NewDevice } from "@/features/onboarding/join/NewDevice";
import { type OfferClock, WordsOffer } from "@/features/onboarding/join/new-device";
import { computerNoun } from "@/features/pairing/pair-words";
import { sampleJoin } from "@/features/pairing/samples";
import { DESKTOP } from "@/nav/desktop";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";

/** What this device is called on its page. */
const NOUN =
  Platform.OS === "ios"
    ? Platform.isPad
      ? "iPad"
      : "phone"
    : Platform.OS === "android"
      ? "phone"
      : DESKTOP
        ? computerNoun(typeof navigator === "undefined" ? "" : navigator.userAgent)
        : "device";

const toWords = () => router.push("/join" as Href);
const otherEmail = () => void endSession();

type ShownView = ReturnType<typeof useJoinPairing>;

/** The code, shown while the page is in view: a new pairing each time it comes into view, dropped as it leaves. */
function ShownCode({ offer, onView }: { offer: WordsOffer; onView: (view: ShownView) => void }) {
  const pairing = useSession((s) => s.pairing);
  const state = useJoinPairing(pairing, "show");
  // a code a link handed over is typed by the pairing; this page only shows its own, so one that reads nothing shows instead
  const { step, show } = state;
  useEffect(() => {
    if (step === "typing") show();
  }, [step, show]);
  // kept for the page to draw while it is out of view: taken as the pairing moves on a step (the view is a new object every draw, so not on each)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onView(state), [step]);
  return <NewDevice view={state} noun={NOUN} offer={offer} onOtherEmail={otherEmail} />;
}

function LiveNewDevice() {
  const focused = useIsFocused();
  // only the page in front goes on: Join, pushed over this one, waits on the same phase
  useOnward(["join"], { enabled: focused });
  const [offer] = useState(() => new WordsOffer(toWords));
  // what the page showed last stays drawn while Join is over it (its pairing is dropped): the page slides away and comes back whole, never blank
  const [last, setLast] = useState<ShownView | null>(null);
  if (focused) return <ShownCode offer={offer} onView={setLast} />;
  return last ? <NewDevice view={last} noun={NOUN} offer={offer} onOtherEmail={otherEmail} /> : null;
}

/** A clock whose minute is already up: the words promoted from the first frame. */
const UP: OfferClock = {
  setTimeout: (run) => {
    run();
    return undefined;
  },
  clearTimeout: () => {},
};

function SampleNewDevice() {
  const params = useLocalSearchParams<{ state?: string }>();
  const state = __DEV__ ? params.state : undefined;
  const [offer] = useState(() => new WordsOffer(toWords, state === "promoted" ? UP : undefined));
  const shown = sampleJoin(state === "qr" || state === "promoted" || state === "told" || state === undefined ? "showing" : state);
  const view = state === "told" ? { ...shown, asked: "sent" as const } : shown;
  return <NewDevice view={view} noun={NOUN === "device" ? "phone" : NOUN} offer={offer} onOtherEmail={() => {}} qrFirst={state === "qr"} />;
}

export default MOCK ? SampleNewDevice : LiveNewDevice;
