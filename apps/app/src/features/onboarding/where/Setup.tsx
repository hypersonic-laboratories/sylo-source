/**
 * Another computer: which one (a window that can hold your Sylo itself only: the desktop app on a Mac or PC that can), how to set Sylo up
 * there, and the wait for it. A phone, a browser and a window that can't hold it (Linux, a Mac or PC too old) are never asked which: theirs is
 * always another computer, which must be a Mac or a PC. The wait is kept on this device, so a killed app comes back to it, saying it picked up
 * where it left off. The computer shows its code when it signs in (Use your other device), and asks the account's devices to look (the join
 * notice): the wait hears that while it is open (signed-in.ts) and says the computer is asking to join. This device scans or types its code
 * on the next page.
 */

import { type Href, router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, Share, StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { joinNoticeRoutes } from "@/core/pairing/join-notice";
import { useWideStep } from "@/features/onboarding/wide";
import { SCANS_CODES } from "@/features/pairing/here";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DESKTOP } from "@/nav/desktop";
import { useSession } from "@/session/session";
import { setWhere, useOnboarding } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { back, computerRecord, goOn, toCloud } from "./go";
import { ChoiceCard, LinkRow, StepList, WherePage } from "./parts";
import { pickedUp, type WhichComputer } from "./route";
import { watchSignIn } from "./signed-in";
import { SETUP, WAITING, WHICH } from "./words";

/** A Mac or PC that can hold your Sylo itself (host.ts `holdsHere`): this computer, or another one. Hidden everywhere else (hidden.ts). */
export function Which() {
  useLanguageUpdates();
  const wide = useWideStep();
  const [on, setOn] = useState<WhichComputer>(computerRecord().on ?? "this");
  return (
    <WherePage
      title={WHICH.title}
      lede={WHICH.lede}
      column={wide ? 640 : undefined}
      onBack={() => back()}
      footer={<Button label={WHICH.go} onPress={() => goOn({ on })} />}
    >
      <View style={[styles.cards, wide && styles.row]} accessibilityRole="radiogroup" accessibilityLabel={WHICH.title}>
        <ChoiceCard art="home-computer" {...WHICH.this} selected={on === "this"} wide={wide} onPress={() => setOn("this")} />
        <ChoiceCard art="home-other" {...WHICH.other} selected={on === "other"} wide={wide} onPress={() => setOn("other")} />
      </View>
    </WherePage>
  );
}

/** On a phone or a browser it is "your computer"; any desktop window, which isn't it, says "that computer". */
const OTHER = DESKTOP;
/** A phone scans the computer's code; the desktop app types it. */
export const SCANS = SCANS_CODES && !DESKTOP;

export function Setup() {
  useLanguageUpdates();
  // The build's own environment's download page; none only when the build's settings can't be read, which the app says elsewhere.
  const downloadPage = useSession((s) => s.endpoints?.downloadPage);
  const send = (url: string) => void Share.share({ message: `${SETUP.shareMessage} ${url}`, url });
  return (
    <WherePage
      art={OTHER ? "home-other" : "home-computer"}
      title={OTHER ? SETUP.titleOther : SETUP.title}
      lede={SETUP.lede}
      onBack={() => back()}
      footer={
        <>
          <Button label={SETUP.did} onPress={() => goOn({ setUpAt: Date.now() })} />
          <Button label={SETUP.cloud} variant="ghost" onPress={toCloud} />
        </>
      }
    >
      <StepList
        numbered
        steps={[
          { line: OTHER ? SETUP.openOther : SETUP.open, state: "next" },
          { line: SETUP.install, state: "next" },
        ]}
      />
      {downloadPage === undefined ? null : <LinkRow url={downloadPage} />}
      <Text variant="footnote" color="secondary" align="center">
        {SETUP.needs}
      </Text>
      {Platform.OS === "web" || downloadPage === undefined ? null : <Button label={SETUP.send} variant="secondary" onPress={() => send(downloadPage)} />}
    </WherePage>
  );
}

/**
 * When the computer signed in, by the join notice the backend answers while this page is open (signed-in.ts), or null until it has. The
 * sample-data build has no backend: `?asked=1` (dev only) shows the page as the computer having signed in a minute ago.
 */
function useSignedIn(setUpAt: number | null): number | null {
  const pairing = useSession((s) => s.pairing);
  const asked = useLocalSearchParams<{ asked?: string }>().asked === "1" && MOCK && __DEV__;
  const [at, setAt] = useState<number | null>(null);
  // the session's latest token, read at each ask, so a renewed one doesn't start the watch over
  const token = useRef(pairing?.backendToken);
  token.current = pairing?.backendToken;
  const apiOrigin = pairing?.apiOrigin;
  const canAsk = pairing?.backendToken !== undefined;
  useEffect(() => {
    if (asked) {
      setAt(Date.now() - 60_000);
      return;
    }
    if (MOCK || apiOrigin === undefined || !canAsk) return;
    const routes = joinNoticeRoutes({
      apiOrigin,
      backendToken: () => token.current?.() ?? Promise.reject(new Error("signed out")),
    });
    return watchSignIn({ newest: routes.newest, setUpAt, signedIn: setAt });
  }, [asked, apiOrigin, canAsk, setUpAt]);
  return at;
}

/** Taking "I did it" back: the wait is let go, so the setup opens again, never the wait (a relaunch opens what the record says). */
function forgetSetUp() {
  if (useOnboarding.getState().where?.where === "computer") setWhere({ ...computerRecord(), setUpAt: null });
}

/** The actions that take a page off the stack by going back: a swipe back, Android's Back, the page's own Back. */
const BACK_ACTIONS: ReadonlySet<string> = new Set(["GO_BACK", "POP", "POP_TO_TOP"]);

export function Waiting() {
  useLanguageUpdates();
  const setUpAt = useOnboarding((s) => (s.where?.where === "computer" ? s.where.setUpAt : null));
  // going back by a swipe or Android's Back lets the wait go, as the page's own Back does: a relaunch then opens the setup, not this page
  const navigation = useNavigation();
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (e) => {
        if (BACK_ACTIONS.has(e.data.action.type)) forgetSetUp();
      }),
    [navigation],
  );
  // read once, as the page opens: a page that came back after a while says so, and doesn't change its mind while open
  const [openedAt] = useState(() => Date.now());
  // nothing under it: the app opened on this page (a relaunch), rather than "I did it" pushing it
  const [byLaunch] = useState(() => !router.canGoBack());
  const signedIn = useSignedIn(setUpAt) !== null;
  const scans = SCANS;
  const steps = scans ? WAITING.steps : WAITING.stepsType;
  return (
    <WherePage
      badge={pickedUp(setUpAt, openedAt, byLaunch) ? WAITING.back : undefined}
      art={OTHER ? "home-other" : "home-computer"}
      title={signedIn ? (scans ? WAITING.asking : WAITING.askingType) : WAITING.title}
      lede={signedIn ? (scans ? WAITING.askingLine : WAITING.askingLineType) : WAITING.kept}
      onBack={() => {
        forgetSetUp();
        back("/where/setup");
      }}
      footer={
        <>
          <Button label={scans ? WAITING.go : WAITING.goType} onPress={() => router.push("/where/approve" as Href)} />
          <Button label={WAITING.cloud} variant="ghost" onPress={toCloud} />
        </>
      }
    >
      <StepList
        steps={[
          { line: steps[0] ?? "", state: "done" },
          signedIn ? { line: scans ? WAITING.signedIn : WAITING.signedInType, state: "done" } : { line: steps[1] ?? "", state: "now" },
          { line: steps[2] ?? "", state: signedIn ? "now" : "next" },
          { line: steps[3] ?? "", state: "next" },
        ]}
      />
    </WherePage>
  );
}

const styles = StyleSheet.create({
  cards: { gap: 12 },
  row: { flexDirection: "row", gap: 16 },
});
