/**
 * Data controls as designed, whole (the founder's tab): what your pod holds, and your say over it. The sample-data build's alone: the
 * banner and the wipe have nothing behind them yet, so they run on the sample stores, and no build with a backend is handed this page
 * (./data/use-data hands it over to the sample-data build alone). A build with a backend draws ./data/DataControls round
 * Delete account instead. "Download your data" comes in `children`, the same row every build draws (./data/DownloadRow).
 *
 *   ┌ 🔒 Your pod is yours.                                              ┐   our privacy wording
 *   │ While sealed, nobody can open your pod without your keys, …        │  , verbatim
 *   └────────────────────────────────────────────────────────────────────┘
 *   AI & your data                                                     ›
 *   Memory · Your notes · Your data                                          `children`: the rows over Mepedia and the download,
 *   ┌ Import memory · What Sylo keeps · Export your notes · Forget … ┐       the same ones a build with a backend shows
 *   │ Download your data (the samples, through the same row)          │       (./data/DataControls)
 *   └─────────────────────────────────────────────────────────────────┘
 *   Wipe your pod
 *   [ Hold to wipe your pod ]                    a hold, never a tap; then Undo for a few seconds
 *   Erases Sylo's memory, the conversation, … Your account, keys and plan stay.
 *
 * - No "help improve the models" switch (the reference has one): Sylo has nothing like it to offer,
 *   and a switch that changes nothing is a placebo.
 * - The wipe waits while Sylo works or something waits on your answer, and says why on the row.
 *
 * Dev: /settings/data?state=waiting (an answer waits in Chat: the wipe says why it waits) ·
 * ?autoplay=wipe (held, then the Undo toast, held) · ?autoplay=undo (wiped, then Undo).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect, useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, typeScale, useTheme } from "@/design";
import { HoldToConfirm, holdDev } from "@/features/chat/approval/HoldToConfirm";
import { seedExchange, useChat } from "@/features/chat/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { useFontScale } from "../../ui/useFontScale";
import { AI_DATA } from "./glyphs";
import { GlyphPlate } from "./Plate";
import { BLOCK_AIR } from "./page-air";
import { Group, GroupTitle, Row, SettingsPage } from "./parts";
import { useWipe, wipeBlocked, wipePod } from "./wipe";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ ? (require("@/mock/cards/requests") as typeof import("@/mock/cards/requests")) : undefined;

export function DesignedData({ children }: { children: ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const params = useLocalSearchParams<{ state?: string; autoplay?: string }>();

  // dev: an answer waiting in Chat (the wipe waits for it), seeded before the first paint
  useLayoutEffect(() => {
    if (samples && params.state === "waiting") seedExchange({ ...samples.unsubscribeScenario(), prompt: samples.UNSUBSCRIBE_PROMPT });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!__DEV__ || (params.autoplay !== "wipe" && params.autoplay !== "undo")) return;
    const ts = [setTimeout(() => holdDev.hold(), 1400)];
    if (params.autoplay === "undo") ts.push(setTimeout(() => useWipe.getState().undo(), 4600));
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the wipe is final when its window closes, or when you leave the page with it still open
  useEffect(() => () => useWipe.getState().finish(), []);

  const undoable = useWipe((s) => s.undoable);
  const generation = useWipe((s) => s.generation);
  // the chat as it is now: a turn starting or an answer coming in changes what the wipe says
  const items = useChat((s) => s.items);
  const activeTurnId = useChat((s) => s.activeTurnId);
  const blocked = wipeBlocked(name, { activeTurnId, items });

  return (
    <View style={styles.fill}>
      <SettingsPage title={t`Data controls`}>
        <PrivacyCard />

        <Group note={t`Who receives what you write, and why.`}>
          <Row icon={AI_DATA} title={t`AI & your data`} href={"/settings/ai-data" as Href} accessibilityHint={t`Shows who your messages are sent to`} />
        </Group>

        {children}

        <GroupTitle>
          <Trans>Wipe your pod</Trans>
        </GroupTitle>
        <View style={[styles.wipe, { backgroundColor: colors.bg.surface }]}>
          <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(
              t`Erases ${name}’s memory, the conversation, Tasks, your ways, your Vault and your connections. Your account, keys and plan stay.`,
            )}
          </Text>
          {undoable ? (
            // the Undo window: the hold's place, its height, saying what happened (the toast has Undo)
            <View
              style={[styles.wiped, { backgroundColor: colors.bg.sunken }]}
              accessible
              accessibilityLabel={t`Your pod is wiped. You can undo it for a few seconds.`}
            >
              <Text variant="headline" color="secondary" align="center">
                <Trans>Wiped</Trans>
              </Text>
            </View>
          ) : (
            // a fresh hold after each wipe (a one-shot control); dimmed while the wipe waits
            <View key={generation} style={blocked ? styles.dim : null}>
              <HoldToConfirm
                label={t`Hold to wipe your pod`}
                action={t`Wipe your pod`}
                hint={t`Hold until it fills. You can undo it for a few seconds.`}
                onConfirm={wipePod}
                disabled={!!blocked}
              />
            </View>
          )}
          {blocked && !undoable ? <Blocked text={blocked} /> : null}
        </View>
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.note}>
          {lastWordsTogether(t`Prototype: wiping clears this preview’s samples until the app starts again.`)}
        </Text>
      </SettingsPage>
      <Toast
        message={undoable?.message ?? null}
        onDone={() => useWipe.getState().finish()}
        action={{ label: t`Undo`, onPress: () => useWipe.getState().undo() }}
        bottom={insets.bottom + 16}
        // dev: the wipe's toast holds for a headless look
        life={__DEV__ && params.autoplay === "wipe" ? 20_000 : undefined}
      />
    </View>
  );
}

/** Our privacy wording, and nothing beyond it. */
function PrivacyCard() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const sentenceName = sentenceCase(name);
  const text = t`While sealed, nobody can open your pod without your keys, including us. When ${sentenceName} works, it sends what’s needed to the AI model.`;
  const yours = t`Your pod is yours.`;
  return (
    <View style={[styles.privacy, { backgroundColor: colors.bg.surface }]} accessible accessibilityLabel={`${yours} ${text}`}>
      <GlyphPlate icon={{ ios: "lock.shield", android: "shield_lock", web: "shield_lock" }} />
      <View style={styles.flex}>
        <Text variant="headline">
          <Trans>Your pod is yours.</Trans>
        </Text>
        <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(text)}
        </Text>
      </View>
    </View>
  );
}

/** Why the wipe waits, next to it (say how to fix it, where it broke). */
function Blocked({ text }: { text: string }) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  return (
    <View style={styles.blocked} accessibilityLiveRegion="polite">
      <SymbolView
        name={{ ios: "clock", android: "schedule", web: "schedule" }}
        size={14}
        tintColor={colors.text.secondary}
        style={{ marginTop: Math.max(0, (typeScale.footnote.lineHeight * fontScale - 14) / 2) }}
      />
      <Text variant="footnote" color="secondary" style={styles.flex}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  privacy: { marginTop: BLOCK_AIR, flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 16, borderRadius: radius.card, borderCurve: "continuous" },
  wipe: { padding: 16, gap: 14, borderRadius: radius.card, borderCurve: "continuous" },
  blocked: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  // the hold's own height (a 50 pt pill) while the wipe can still be undone
  wiped: { minHeight: 50, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  // a hold that can't be held now looks it (HoldToConfirm draws no disabled face of its own)
  dim: { opacity: 0.4 },
  note: { marginHorizontal: 16, marginTop: 8 },
});
