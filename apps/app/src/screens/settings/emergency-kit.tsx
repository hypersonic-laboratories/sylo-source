/**
 * The Emergency Kit from Tasks ("Save your Emergency Kit"): the designed Kit on the account's real recovery words, the same screen the
 * sign-in walk used (features/onboarding/kit). Finishing it (words saved) claims the starter and goes back to where it was opened. An account
 * that has words already is told so, and the starter is claimed for them (new words are Recovery words' business, never offered here); a
 * device that can't make words says so and goes back.
 *
 * Sample-data build: the same screen on sample words.
 */
import { t } from "@lingui/core/macro";
import { router, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MOCK } from "@/api/config";
import { claimSticker } from "@/core/stickers/claims";
import { useTheme } from "@/design";
import { afterKit } from "@/features/onboarding/kit/after";
import { EmergencyKit } from "@/features/onboarding/kit/EmergencyKit";
import { KitFlow } from "@/features/onboarding/kit/flow";
import { sampleRecovery } from "@/features/onboarding/kit/sample";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { useSettingsShell } from "@/features/settings/shell/context";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { BrandHeading, Button } from "@/ui";

/**
 * Where the Kit goes when it is done or left: back to the page it was opened from (Tasks). A reload or a link lands on it with only
 * Settings' first page beneath, so back would stop at Settings with nothing said; that is Tasks instead.
 */
function useLeave(): () => void {
  const navigation = useNavigation();
  const { leaveTo } = useSettingsShell();
  return () => {
    const routes = navigation.getState()?.routes ?? [];
    if (routes.length > 1 && routes[0]?.name === "index") leaveTo("/things");
    else router.back();
  };
}

function useKit(onSaved: () => void, leave: () => void): KitFlow {
  const live = useSession((s) => s.recovery);
  const [sample] = useState(() => (MOCK ? sampleRecovery("sealed") : undefined));
  const recovery = MOCK ? sample : live;
  const latest = useRef(recovery);
  latest.current = recovery;
  const [flow] = useState(
    () =>
      new KitFlow(
        () => latest.current,
        () => {
          if (afterKit(flow.alreadyHad) === "back") {
            leave();
            return;
          }
          // the words exist on the account: the starter is done, claimed as a save would
          claimSticker("hello-kept-words");
          onSaved();
        },
      ),
  );
  // read the device and the account, and again when the session's Recovery changes (never from under words on screen)
  useEffect(() => {
    void flow.start();
  }, [flow, live]);
  // leaving drops the words, whatever is still on its way
  useEffect(() => () => flow.leave(), [flow]);
  return flow;
}

export default function EmergencyKitRoute() {
  const [saved, setSaved] = useState(false);
  const leave = useLeave();
  const flow = useKit(() => setSaved(true), leave);
  const name = sentenceCase(useAgentName());
  const { wide } = useSettingsShell();
  const { colors } = useTheme();
  // the modal's pane has no safe area to space the Kit from its top edge: a margin of its own
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas, paddingTop: wide ? MODAL_TOP : 0 }]}>
      {saved ? <AlreadySaved leave={leave} /> : <EmergencyKit flow={flow} name={name} onBack={leave} pinFooter />}
    </View>
  );
}

function AlreadySaved({ leave }: { leave: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) }]}>
      <View style={styles.column}>
        <StepTop onBack={leave} />
        <BrandHeading eyebrow={t`Emergency Kit`} title={t`Already saved.`} lede={t`Your Emergency Kit is already saved.`} />
      </View>
      <StepBack onBack={leave} />
      <View style={[styles.footer, styles.column]}>
        <Button label={t`Done`} onPress={leave} />
      </View>
    </View>
  );
}

/** Space above the Kit in the web's Settings modal. */
const MODAL_TOP = 32;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { alignSelf: "center", width: "100%", maxWidth: 440, paddingHorizontal: 16 },
  footer: { marginTop: "auto" },
});
