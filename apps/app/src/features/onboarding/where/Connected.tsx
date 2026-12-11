/**
 * The computer joined: this page waits for it to say your Sylo lives there (host.ts `movedIn`), then says so, with Online, and goes on to
 * the egg. It says nothing it wasn't told: a computer that is off, or whose move didn't go, gets Try again and the cloud instead. A head that
 * names a different device than the one approved is said as it is, never as "lives on" the computer approved, and a device this one can't
 * tell apart is asked for again by its code.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { forgetApproved } from "@/core/pairing/joined";
import { useLanguageUpdates } from "@/i18n/Provider";
import { setWhere, useOnboarding } from "@/state/onboarding";
import { Button } from "@/ui";

import { computerRecord, settle, toCloud } from "./go";
import { computerHome, type HomeAnswer } from "./host";
import { StatusPill, WherePage } from "./parts";
import { shortName } from "./route";
import { useRun } from "./use-run";
import { CONNECTED } from "./words";

/** The computer never finished joining (the app was quit as it did): approve it again, with a new code. */
function approveAgain() {
  forgetApproved();
  setWhere({ ...computerRecord(), joined: null });
  router.replace("/where/approve" as Href);
}

/** The sample-data build's answers by a dev state (`?answer=elsewhere`, `?answer=unknown`, `?answer=offline`), so each can be seen. */
const SAMPLE_ANSWERS = ["elsewhere", "unknown", "offline", "failed"] as const;
type SampleAnswer = (typeof SAMPLE_ANSWERS)[number];

function useSampleAnswer(): SampleAnswer | undefined {
  const asked = useLocalSearchParams<{ answer?: string }>().answer;
  if (!MOCK || !__DEV__) return undefined;
  return SAMPLE_ANSWERS.find((each) => each === asked);
}

export function Connected() {
  useLanguageUpdates();
  const joined = useOnboarding((s) => (s.where?.where === "computer" ? s.where.joined : null)) ?? t`your computer`;
  const setUpAt = useOnboarding((s) => (s.where?.where === "computer" ? s.where.setUpAt : null));
  const name = shortName(joined);
  const sample = useSampleAnswer();
  const [answer, setAnswer] = useState<HomeAnswer | null>(null);
  // asked as the page opens and on Try again: a retry stops the ask before it, and leaving stops the last (use-run.ts)
  const ask = useRun(
    useCallback(() => {
      setAnswer(null);
      let gone = false;
      const answered: Promise<HomeAnswer> = sample === undefined ? computerHome.movedIn(joined, setUpAt) : Promise.resolve({ ok: false, code: sample });
      void answered.then((a) => {
        if (!gone) setAnswer(a);
      });
      return () => {
        gone = true;
      };
    }, [joined, setUpAt, sample]),
  );

  if (answer === null) {
    return (
      <WherePage art="home-computer" title={CONNECTED.moving} lede={CONNECTED.movingLine}>
        <View style={styles.wait}>
          <ActivityIndicator />
        </View>
      </WherePage>
    );
  }
  if (!answer.ok && answer.code === "elsewhere") {
    // another device holds your Sylo now: said as it is, and the walk goes on without saying it lives on the computer approved
    return (
      <WherePage
        art="home-computer"
        title={CONNECTED.elsewhere(name)}
        lede={CONNECTED.elsewhereLine}
        footer={
          <>
            <Button label={CONNECTED.retry} onPress={ask} />
            <Button label={CONNECTED.go} variant="ghost" onPress={settle} />
          </>
        }
      />
    );
  }
  if (!answer.ok && answer.code === "unknown") {
    return (
      <WherePage
        art="home-computer"
        title={CONNECTED.unknown}
        footer={
          <>
            <Button label={CONNECTED.again} onPress={approveAgain} />
            <Button label={CONNECTED.retry} variant="secondary" onPress={ask} />
            <Button label={CONNECTED.cloud} variant="ghost" onPress={toCloud} />
          </>
        }
      />
    );
  }
  if (!answer.ok) {
    return (
      <WherePage
        art="home-computer"
        title={answer.code === "offline" ? CONNECTED.offline(name) : CONNECTED.failed(name)}
        footer={
          <>
            <Button label={CONNECTED.retry} onPress={ask} />
            <Button label={CONNECTED.again} variant="secondary" onPress={approveAgain} />
            <Button label={CONNECTED.cloud} variant="ghost" onPress={toCloud} />
          </>
        }
      />
    );
  }
  return (
    <WherePage art="home-computer" title={CONNECTED.title(name)} lede={CONNECTED.line} footer={<Button label={CONNECTED.go} onPress={settle} />}>
      <StatusPill line={CONNECTED.online} />
    </WherePage>
  );
}

const styles = StyleSheet.create({
  wait: { alignItems: "center", paddingVertical: 16 },
});
