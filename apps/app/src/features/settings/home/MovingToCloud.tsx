/**
 * Moving your Sylo to the cloud, in the window of the computer that leaves: the move in's window the other way (features/onboarding/where/
 * ThisComputer.tsx `Moving`), the hedgehog on its cloud over the steps (./to-cloud.ts). The press on Pod's Move to the cloud opens it in Settings'
 * place, as Pod's move in opens its own, while the computer's own sheet asks. It goes back to Pod at the person's no there, or at Stay after a stop
 * before the hand-over (nothing moved); and back to the app a breath after the last tick, or at Close once the hand-over is past and the cloud
 * finishes by itself.
 */
import { type Href, router } from "expo-router";
import { useEffect } from "react";
import { StyleSheet } from "react-native";

import { StepList, WherePage } from "@/features/onboarding/where/parts";
import { MOVING, TO_CLOUD } from "@/features/onboarding/where/words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { entryRoute, useOnboarding } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { settingsPageHref } from "../shell/open-page";
import { PRESSED, toCloudExit, toCloudPage } from "./to-cloud";
import { useMoveToCloud } from "./use-to-cloud";

/**
 * Back to the app, where it opens, as the move in's window settles (features/onboarding/where/go.ts `settle`): what lies under this window may be
 * Settings, which it opened in place of. The move goes on without it.
 */
function backToApp() {
  router.replace(entryRoute(useOnboarding.getState()) as Href);
}

/** Back to Pod, where the press was: nothing moved. */
function backToPod() {
  router.replace(settingsPageHref("pod") as Href);
}

export function MovingToCloud() {
  useLanguageUpdates();
  const { move, computer, busy, declined, loaded, sample, retry } = useMoveToCloud();
  const exit = sample === "static" ? undefined : toCloudExit({ move, declined, busy, loaded });
  const to = exit?.to;
  const afterMs = exit?.afterMs;
  useEffect(() => {
    if (to === undefined || afterMs === undefined) return;
    const timer = setTimeout(to === "pod" ? backToPod : backToApp, afterMs);
    return () => clearTimeout(timer);
  }, [to, afterMs]);

  const page = toCloudPage(move ?? PRESSED, computer);
  return (
    <WherePage
      art="home-cloud"
      title={page.title}
      lede={page.lede}
      footer={
        page.footer === "retry" ? (
          <>
            <Button label={MOVING.retry} onPress={retry} />
            <Button label={TO_CLOUD.stay(computer)} variant="ghost" onPress={backToPod} />
          </>
        ) : page.footer === "close" ? (
          <Button label={TO_CLOUD.close} variant="secondary" onPress={backToApp} />
        ) : undefined
      }
    >
      <StepList steps={page.steps} />
      {page.note === undefined ? null : (
        <Text variant="footnote" color="secondary" style={styles.note} accessibilityLiveRegion="polite">
          {page.note}
        </Text>
      )}
    </WherePage>
  );
}

const styles = StyleSheet.create({
  note: { textAlign: "center" },
});
