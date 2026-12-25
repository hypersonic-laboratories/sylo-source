/**
 * One connection's detail (the "..." at the end of its row): how it stands, Fix when it needs a key or a model, the Fallback switch, and Remove.
 * A sheet on the phone, a dialog on a wide window.
 *
 *   [Claude]  Claude
 *             ● Claude Sonnet 5 · Key ending 3a9f
 *   ⚠ Key expired                                   [ Fix ]
 *   ( ) Use Sylo's model if this one can't answer
 *       This is one setting for all your connections, not only this one. …
 *   [ Remove Claude ]
 *   [ Done ]
 *
 * Fallback is one value for the whole account (client protocol, rule 924), read by the server on every call. It is shown here and written once: turning it
 * off in one connection's detail turns it off in every other's, and the words under the switch say so.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { CHATGPT_USAGE_URL, LOCAL_APP_NAMES, type ModelProvider, modelProviders } from "@sylo/protocol/client/model";
import { useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { haptic, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, lastWordsTogether, PressableScale, Text, useSheetClose } from "@/ui";
import { openLink } from "./links";
import {
  type ChatGptAction,
  chatgptOffered,
  MANAGE_USAGE,
  modelIsPicked,
  openaiKeyOffered,
  PICKS_BEST,
  planLine,
  planWorks,
  troubleNote,
} from "./model-chatgpt";
import {
  connectionsOf,
  detailPrivacyLine,
  FALLBACK_TITLE,
  fallbackChange,
  fallbackLine,
  rowAction,
  shownModel,
  troubleWords,
  unofferedWords,
} from "./model-connections";
import { appName, localPrivacyLine, roomLine } from "./model-local";
import { MODEL_PAGE, openAddKey, openFix, openRemove } from "./model-routes";
import { useSampleModelRoute } from "./model-sample-dev";
import { canChange, fallbackOf } from "./model-settings";
import { useModel } from "./model-store";
import { ProviderLogo } from "./ProviderLogo";
import { ToggleRow } from "./parts";
import { SettingsDialog, useWellFill } from "./shell/dialog";
import { useLocalSeat } from "./use-local-seat";

type Glyph = SymbolViewProps["name"];
const WARN: Glyph = { ios: "exclamationmark.triangle.fill", android: "warning", web: "warning" };

const isProvider = (value: string | undefined): value is ModelProvider => (modelProviders as readonly string[]).includes(value ?? "");

const titledNote = (noteTitle: string, said: string): string => t`${noteTitle}. ${said}`;
const clearsOnItsOwn = (trouble: string): string => t`${trouble}. It usually clears on its own.`;

export function ModelDetailSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ provider?: string; model?: string }>();
  useSampleModelRoute(params.model);
  const { colors } = useTheme();
  const well = useWellFill();
  const { leaving, close } = useSheetClose(MODEL_PAGE);
  const flow = useModel((s) => s.flow);
  const driven = useModel((s) => s.driver !== null);
  const takes = useModel((s) => s.takes);
  const takesLink = useModel((s) => s.takesLink);
  const names = useModel((s) => s.names);
  const left = useRef(false);
  const standing = useLocalSeat(flow.held?.offered.includes("local") === true);
  const rows = connectionsOf(flow.held, names);
  const connection = isProvider(params.provider) ? rows.find((c) => c.id === params.provider) : undefined;
  const editable = canChange({ driven, takes, held: flow.held });
  const busy = flow.pending !== undefined;

  // nothing to show (a link straight here, or the connection went meanwhile): back to the page
  const nothing = connection === undefined;
  useEffect(() => {
    if (nothing && !left.current) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nothing]);

  if (connection === undefined || !isProvider(params.provider)) return null;
  const provider = params.provider;
  const trouble = troubleWords(connection, standing.here, standing.name);
  const canSignIn = chatgptOffered(flow.held, takesLink);
  const action = rowAction(connection, { signIn: canSignIn, key: openaiKeyOffered(flow.held), here: standing.here });
  const fix = action?.kind === "fix";
  const on = fallbackOf(flow.held);
  const privacyLine = detailPrivacyLine(connection);
  const chatgpt = provider === "chatgpt";
  // ChatGPT's own words: what happened and what to do, with the reset time only when ChatGPT said one
  const note = chatgpt
    ? troubleNote({
        status: connection.status,
        resetAt: connection.resetAt ?? flow.held?.problem?.resetAt,
        fellBack: flow.held?.provider === "chatgpt" && flow.held.problem?.fellBack === true,
        canSignIn,
      })
    : undefined;
  const connectionName = connection.name;
  const appLabel = provider === "local" ? appName(connection.app) : "";
  const noteTitle = note?.title ?? "";
  const connectionModel = shownModel(connection);
  const keyTail = connection.tail ?? "";
  const manageUsage = MANAGE_USAGE();
  const said =
    connection.unoffered === true
      ? unofferedWords(connection.name, on, connection.selected, connection.id)
      : note
        ? note.body
        : fix
          ? trouble
          : clearsOnItsOwn(trouble ?? "");
  const act = (kind: ChatGptAction) => {
    if (kind === "usage") {
      openLink(CHATGPT_USAGE_URL);
    } else if (kind === "signin") {
      hop(() => openFix("chatgpt"));
    } else {
      hop(() => openAddKey());
    }
  };
  const done = () => {
    if (left.current) return;
    left.current = true;
    close();
  };
  const hop = (then: () => void) => {
    if (left.current) return;
    left.current = true;
    close(then);
  };
  // the same dot as the row: well, out of reach (amber), or in need of something from the person (red)
  const needs = connection.status === "key_expired" || connection.status === "billing" || connection.status === "model_gone";
  const ink = connection.status === "ok" ? colors.status.successText : needs ? colors.status.dangerText : colors.status.warningText;
  return (
    <SettingsDialog label={t`${connectionName} connection`} leaving={leaving} onDismiss={done}>
      <View style={styles.head}>
        <ProviderLogo id={provider} size={44} />
        <View style={styles.headText}>
          <Text variant="title.1" accessibilityRole="header">
            {connection.name}
          </Text>
          <View style={styles.modelLine}>
            <View style={[styles.dot, { backgroundColor: ink }]} />
            <Text variant="footnote" color="secondary" numberOfLines={2} style={styles.modelName} testID="model-detail-line">
              {chatgpt
                ? planLine(connection)
                : provider === "local"
                  ? t`${connectionModel} · ${appLabel}`
                  : connection.tail === undefined
                    ? connectionModel
                    : t`${connectionModel} · Key ending ${keyTail}`}
            </Text>
          </View>
        </View>
      </View>

      {trouble !== undefined && chatgpt && action && action.kind !== "fix" ? (
        <View style={styles.troubleBlock} testID="model-detail-trouble">
          <View style={styles.troubleLine}>
            <SymbolView name={WARN} size={14} tintColor={colors.status.warningText} />
            <Text variant="footnote" accessibilityLiveRegion="polite" style={[styles.troubleText, { color: colors.status.warningText }]}>
              {note?.title ? titledNote(noteTitle, said ?? "") : said}
            </Text>
          </View>
          <Button label={action.label} onPress={() => act(action.kind)} testID={`model-detail-${action.kind}`} />
        </View>
      ) : trouble !== undefined ? (
        <View style={styles.trouble} testID="model-detail-trouble">
          <View style={styles.troubleLine}>
            <SymbolView name={WARN} size={14} tintColor={colors.status.warningText} />
            <Text variant="footnote" accessibilityLiveRegion="polite" style={[styles.troubleText, { color: colors.status.warningText }]}>
              {said}
            </Text>
          </View>
          {fix ? (
            <Button label={t`Fix`} variant="secondary" size="card" block={false} onPress={() => hop(() => openFix(provider))} testID="model-detail-fix" />
          ) : null}
        </View>
      ) : null}

      {chatgpt && planWorks(connection.status) ? (
        <View style={[styles.switchCard, styles.planCard, { backgroundColor: well }]}>
          <View style={styles.planRow}>
            <Text variant="body">
              <Trans>Model</Trans>
            </Text>
            <Text variant="body" color="secondary" numberOfLines={1} style={styles.modelName}>
              {modelIsPicked(connection.modelId ?? "") ? t`Best on your plan` : connectionModel}
            </Text>
          </View>
          <Text variant="footnote" color="tertiary">
            {PICKS_BEST()}
          </Text>
          {/* only while the connection works: in trouble the button above is the one next step (a limit's is this same link) */}
          {connection.status !== "ok" ? null : (
            <PressableScale
              onPress={() => openLink(CHATGPT_USAGE_URL)}
              accessibilityRole="link"
              accessibilityLabel={t`${manageUsage} in ChatGPT settings`}
              style={styles.usageLink}
              testID="model-detail-usage-link"
            >
              <Text variant="subheadline" color="accent" style={styles.usageText}>
                {MANAGE_USAGE()}
              </Text>
            </PressableScale>
          )}
        </View>
      ) : null}
      {provider === "local" ? (
        <View style={[styles.switchCard, styles.planCard, { backgroundColor: well }]}>
          <View style={styles.planRow}>
            <Text variant="body">
              <Trans>App</Trans>
            </Text>
            <Text variant="body" color="secondary" numberOfLines={1} style={styles.modelName} testID="model-detail-app">
              {connection.app === undefined ? appName(undefined) : LOCAL_APP_NAMES[connection.app]}
            </Text>
          </View>
          <Text variant="footnote" color="tertiary" testID="model-detail-room">
            {roomLine(connection.context)}
          </Text>
          <Text variant="footnote" color="tertiary" testID="model-detail-privacy">
            {localPrivacyLine()}
          </Text>
          {standing.here && connection.status === "ok" ? (
            <Button
              label={t`Change model`}
              variant="secondary"
              size="card"
              block={false}
              onPress={() => hop(() => openFix("local"))}
              testID="model-detail-change"
            />
          ) : null}
        </View>
      ) : privacyLine === undefined ? null : (
        <Text variant="footnote" color="secondary" style={styles.fallbackLine} testID="model-detail-privacy">
          {privacyLine}
        </Text>
      )}

      <View style={styles.fallback}>
        <View style={[styles.switchCard, { backgroundColor: well }]}>
          <ToggleRow
            title={FALLBACK_TITLE()}
            value={on}
            onChange={(next) => {
              haptic("select");
              useModel.getState().change(fallbackChange(flow, rows, next));
            }}
            disabled={!editable}
            busy={busy}
            wholeRow
          />
        </View>
        <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.fallbackLine} testID="model-fallback-line">
          {lastWordsTogether(fallbackLine(on))}
        </Text>
      </View>

      <View style={styles.actions}>
        <Button
          label={t`Remove ${connectionName}`}
          variant="danger"
          onPress={() => hop(() => openRemove(provider))}
          disabled={!editable}
          accessibilityHint={t`Asks first`}
          testID="model-detail-remove"
        />
        <DeclineButton label={t`Done`} onPress={done} testID="model-detail-done" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 14 },
  headText: { flex: 1, minWidth: 0, gap: 4 },
  modelLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  modelName: { flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 5 },
  trouble: { marginTop: 16, flexDirection: "row", alignItems: "center", gap: 10, justifyContent: "space-between" },
  troubleBlock: { marginTop: 16, gap: 12 },
  planCard: { marginTop: 16, padding: 16, gap: 6 },
  planRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  usageLink: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  usageText: { fontWeight: "500" },
  troubleLine: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  troubleText: { flexShrink: 1 },
  fallback: { marginTop: 20, gap: 10 },
  switchCard: { borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  fallbackLine: { marginHorizontal: 4 },
  actions: { gap: 10, marginTop: 22 },
});
