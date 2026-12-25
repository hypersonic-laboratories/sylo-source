/**
 * Model (Settings): who answers. Sylo's own model, or the one an API key the person gives names (client protocol, rules 900 to 909).
 *
 *   Connected     (●) Sylo            ● Default
 *                 ( ) Claude          ● Claude Sonnet 5
 *                 ( ) OpenAI          ● GPT-6.1
 *                                     ⚠ Key expired                      [ Fix ]
 *   Add your own  [Claude] [OpenAI] [Gemini] [Grok] [OpenRouter]   → the guided sheet (./ModelAddSheet.tsx): 1 Model, 2 Key
 *   On this computer   Local model · Ollama, LM Studio or another app. Nothing to pay.  >   → the guided sheet (./ModelLocalSheet.tsx): 1 Find, 2 Model, 3 Test
 *                      (another window of a Sylo on a computer: "Set it up on Studio, where your Sylo lives"; a Sylo in the cloud: "Local models need your Sylo
 *                      on your computer" [Move]; once set up, the same connected row everywhere, ./model-local.ts)
 *
 * - A tap on a row switches to it, with no key pasted again. A row in trouble says why in a few words and has Fix, which opens the same sheet at
 *   the key step. Remove is a swipe on the phone, or in the detail the "..." opens, and asks first (./ModelRemoveSheet.tsx).
 * - The "..." on a connection opens its detail (./ModelDetailSheet.tsx): Fix, the Fallback switch (one setting for all connections, on by default) and Remove.
 * - The key is not on this page at all: it lives in the sheet, from the paste to the check.
 *
 * Dev: /settings/model?model=<features/settings/model-sample.ts SAMPLE_MODEL_STATES> (many, trouble, switching, unavailable, offline, local, local-connected, …).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { CHATGPT_USAGE_URL } from "@sylo/protocol/client/model";
import { useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { haptic, radius, typeScale, useTheme } from "@/design";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, SwipeGroup, SwipeRow, Text } from "@/ui";
import { useMoveIn } from "./home/use-pod";
import { openLink } from "./links";
import { LocalEntryGroup } from "./ModelLocalEntry";
import { type ChatGptAction, chatgptOffered, chatgptShown, modelIsPicked, openaiKeyOffered, PICKS_BEST, planLine, planParts } from "./model-chatgpt";
import {
  type Banner as BannerSpec,
  bannerOf,
  type Connection,
  connectionLabel,
  connectionsOf,
  logoRow,
  type RowAction,
  rowAction,
  type Status,
  sentenceName,
  shownModel,
  switchChange,
  troubleWords,
} from "./model-connections";
import { localEntry, localPrivacyLine, localRowModel } from "./model-local";
import { openAdd, openAddKey, openDetail, openFix, openRemove } from "./model-routes";
import { useSampleModelRoute } from "./model-sample-dev";
import { canChange, offeredProviders, providerName, statusWords } from "./model-settings";
import { useModel } from "./model-store";
import { ProviderLogo } from "./ProviderLogo";
import { ErrorLine, Group, QuietLine, SettingsPage } from "./parts";
import { useLocalSeat } from "./use-local-seat";

type Glyph = SymbolViewProps["name"];
const WARN: Glyph = { ios: "exclamationmark.triangle.fill", android: "warning", web: "warning" };
const MORE: Glyph = { ios: "ellipsis", android: "more_horiz", web: "more_horiz" };
const TRASH: Glyph = { ios: "trash", android: "delete", web: "delete" };

export function ModelScreen() {
  useLanguageUpdates();
  useSampleModelRoute(useLocalSearchParams<{ model?: string }>().model);
  const { colors } = useTheme();
  const flow = useModel((s) => s.flow);
  const driven = useModel((s) => s.driver !== null);
  const takes = useModel((s) => s.takes);
  const names = useModel((s) => s.names);
  const held = flow.held;
  const editable = canChange({ driven, takes, held });
  const status = statusWords({ driven, takes, held });
  const busy = flow.pending !== undefined;
  const connections = connectionsOf(held, names);
  const takesLink = useModel((s) => s.takesLink);
  const canSignIn = chatgptOffered(held, takesLink);
  const logos = logoRow(offeredProviders(held), chatgptShown(held, takesLink));
  const standing = useLocalSeat(held?.offered.includes("local") === true);
  const can = { signIn: canSignIn, key: openaiKeyOffered(held), here: standing.here };
  // the Local model: the computer whose Sylo lives on it sets it up here; any other window says where to; a Sylo in the cloud says it needs a computer, with Move where
  // there is one; once set up, its row is the page's like any other (./model-local.ts localSeat)
  const move = useMoveIn("cloud", undefined);
  const entry = localEntry({
    seat: standing.seat,
    connected: connections.some((c) => c.id === "local"),
    name: standing.name,
    canMove: move.kind !== undefined,
  });
  const localNote = connections.some((c) => c.id === "local") ? localPrivacyLine() : undefined;
  const banner = bannerOf(held, connections, canSignIn, standing.here, standing.name);

  const choose = (c: Connection) => {
    if (!editable || busy || c.selected) return;
    haptic("select");
    useModel.getState().change(switchChange(flow, c), c.id === "sylo" ? undefined : c.id);
  };
  // ChatGPT in trouble keeps the person's choice while Sylo stands in for it: its radio stays the chosen one, and Sylo's row says it is standing in
  const standIn = connections.some((c) => c.keepsChoice === true);
  const row = (c: Connection) => {
    const provider = c.id === "sylo" ? undefined : c.id;
    const action = provider === undefined ? undefined : rowAction(c, can);
    const run = provider === undefined || action === undefined ? undefined : () => runAction(provider, action);
    const remove = provider === undefined ? undefined : () => openRemove(provider);
    const detail = provider === undefined ? undefined : () => openDetail(provider);
    // a row in trouble takes its press to the way out (Fix; Sign in again; a key); a used-up limit has nothing to fix, so its press opens the detail
    const press = action?.kind === "usage" ? detail : run;
    const inner = (
      <ConnectedRow
        c={c}
        disabled={!editable}
        working={busy}
        here={standing.here}
        name={standing.name}
        standingIn={c.id === "sylo" && standIn && c.selected}
        onPress={() => (press !== undefined && !c.selected ? press() : choose(c))}
        {...(action && run ? { action, onAction: run } : {})}
        {...(remove ? { onRemove: remove } : {})}
        {...(detail ? { onDetail: detail } : {})}
      />
    );
    // the web has no swipe: Remove is in the detail the row's "..." opens (ConnectedRow), which the phone has as well
    if (remove === undefined || !editable || Platform.OS === "web") return inner;
    return (
      <SwipeRow key={c.id} trailing={{ key: "remove", label: t`Remove`, icon: TRASH, tone: "danger", run: remove }}>
        {inner}
      </SwipeRow>
    );
  };

  return (
    <SettingsPage title={t`Model`}>
      {status ? <QuietLine first text={status} /> : null}

      {banner ? <Banner banner={banner} /> : null}

      <SwipeGroup>
        <View role="radiogroup" aria-label={t`Who answers`}>
          <Group title={t`Connected`} plain {...(localNote === undefined ? {} : { note: localNote })}>
            {connections.map((c) => (
              <View key={c.id} style={{ backgroundColor: colors.bg.surface }}>
                {row(c)}
              </View>
            ))}
          </Group>
        </View>
      </SwipeGroup>
      {flow.problem && flow.failed?.op === "set" && flow.failed.sheet !== true ? <ErrorLine text={flow.problem} /> : null}

      {logos.length > 0 ? (
        <View style={styles.add}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.addTitle}>
            <Trans>Add your own</Trans>
          </Text>
          <View style={styles.logos}>
            {logos.map((provider) => {
              const providerLabel = providerName(provider);
              return (
                <PressableScale
                  key={provider}
                  onPress={() => {
                    haptic("select");
                    openAdd(provider);
                  }}
                  disabled={!editable}
                  pressScale="pressSmall"
                  accessibilityRole="button"
                  accessibilityLabel={t`Add ${providerLabel}`}
                  containerStyle={styles.logoBox}
                  style={[styles.logo, !editable && styles.off]}
                  testID={`model-add-${provider}`}
                >
                  <ProviderLogo id={provider} size={48} />
                  <Text variant="caption" numberOfLines={1} color="secondary" style={styles.logoName}>
                    {providerName(provider)}
                  </Text>
                </PressableScale>
              );
            })}
          </View>
        </View>
      ) : null}

      {entry !== undefined ? <LocalEntryGroup entry={entry} editable={editable} onMove={move.go} /> : null}
    </SettingsPage>
  );
}

/** The dot's colour for how a connection is doing: well, out of reach, or in need of something from the person. */
function useDot(status: Status): string {
  const { colors } = useTheme();
  if (status === "ok") return colors.status.successText;
  if (status === "key_expired" || status === "billing" || status === "model_gone") return colors.status.dangerText;
  return colors.status.warningText;
}

/** What a ChatGPT button does: sign in again (the sheet opens already signing in), a key, or the usage page. */
function runChatGpt(kind: ChatGptAction): void {
  if (kind === "signin") {
    openFix("chatgpt");
  } else if (kind === "apikey") {
    openAddKey();
  } else {
    openLink(CHATGPT_USAGE_URL);
  }
}

function runAction(provider: Exclude<Connection["id"], "sylo">, action: RowAction): void {
  if (action.kind === "fix") {
    openFix(provider);
  } else {
    runChatGpt(action.kind);
  }
}

/** Why the model the person chose could not answer, over the list: calm, in one or two sentences. Announced as it appears. */
function Banner({ banner }: { banner: BannerSpec }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { text, tone, title } = banner;
  const ink = tone === "bad" ? colors.status.dangerText : colors.status.warningText;
  return (
    <View
      style={[styles.banner, { backgroundColor: tone === "bad" ? colors.status.dangerSubtle : colors.status.warningSubtle }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="model-banner"
    >
      <SymbolView name={WARN} size={16} tintColor={ink} />
      <View style={styles.bannerText}>
        {title ? (
          <Text variant="footnote" style={styles.bannerTitle}>
            {title}
          </Text>
        ) : null}
        <Text variant="footnote">{text}</Text>
      </View>
    </View>
  );
}

function ConnectedRow({
  c,
  disabled,
  working,
  here,
  name,
  standingIn,
  onPress,
  action,
  onAction,
  onRemove,
  onDetail,
}: {
  c: Connection;
  disabled: boolean;
  working: boolean;
  /** This window is on the computer the Local model runs on (it can fix it); and the computer's name, which the row says where it runs elsewhere. */
  here: boolean;
  name: string;
  /** Sylo stands in for a chosen connection that is in trouble. */
  standingIn: boolean;
  onPress: () => void;
  action?: RowAction;
  onAction?: () => void;
  onRemove?: () => void;
  onDetail?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const connectionName = c.name;
  const actionLabel = action?.label ?? "";
  const dot = useDot(c.status);
  const trouble = troubleWords(c, here, name);
  const off = disabled || working;
  // the choice shows on the connection chosen, even while Sylo stands in for it; Sylo's row then says so
  const checked = (c.selected && !standingIn) || c.keepsChoice === true;
  const chatgpt = c.id === "chatgpt";
  // the plan and the account share a line on a wide window; on a phone the account has its own line rather than breaking the first in the middle
  const narrow = useWindowDimensions().width < 600;
  // ChatGPT's button sits on its own line under the warning (a phone has no room for both side by side); Fix stays beside a row
  const below = chatgpt && action !== undefined && action.kind !== "fix";
  const model = chatgpt && c.modelId !== undefined && modelIsPicked(c.modelId) ? PICKS_BEST() : shownModel(c);
  return (
    <View style={[styles.row, chatgpt && styles.rowTop]}>
      <PressableScale
        onPress={onPress}
        disabled={off}
        pressScale="pressLarge"
        accessibilityRole="radio"
        accessibilityState={{ checked, disabled }}
        aria-checked={checked}
        accessibilityLabel={connectionLabel(c, here, name)}
        accessibilityActions={onRemove ? [{ name: "remove", label: t`Remove` }] : undefined}
        onAccessibilityAction={onRemove ? (e) => e.nativeEvent.actionName === "remove" && onRemove() : undefined}
        containerStyle={styles.main}
        style={[styles.mainRow, chatgpt && styles.mainRowTop]}
        testID={`model-row-${c.id}`}
      >
        <ProviderLogo id={c.id} size={40} />
        <View style={styles.rowText}>
          <Text variant="body" numberOfLines={1}>
            {c.name}
          </Text>
          <View style={styles.modelLine}>
            <View style={[styles.dot, { backgroundColor: dot }]} />
            <Text variant="footnote" color="secondary" numberOfLines={2} style={styles.modelName}>
              {c.id === "openrouter" ? sentenceName(c.model) : c.id === "local" ? localRowModel(c.model, c.app, here ? undefined : name) : model}
            </Text>
          </View>
          {chatgpt && (c.plan !== undefined || c.account !== undefined) ? (
            <View testID="model-row-plan" accessible={false}>
              {(narrow ? planParts(c) : [planLine(c)]).map((part) => (
                <Text key={part} variant="footnote" color="secondary" numberOfLines={1}>
                  {part}
                </Text>
              ))}
            </View>
          ) : null}
          {standingIn ? (
            <Text variant="footnote" color="accent" testID="model-row-standing-in">
              <Trans>Answering for now</Trans>
            </Text>
          ) : null}
          {trouble !== undefined ? (
            <View style={styles.warn}>
              <SymbolView name={WARN} size={13} tintColor={colors.status.warningText} />
              <Text variant="footnote" accessibilityLiveRegion="polite" style={[styles.warnText, { color: colors.status.warningText }]}>
                {trouble}
              </Text>
            </View>
          ) : null}
          {below && action && onAction ? (
            <View style={styles.actionBelow}>
              <Button label={action.label} variant="secondary" size="card" block={false} onPress={onAction} testID={`model-action-${c.id}`} />
            </View>
          ) : null}
        </View>
      </PressableScale>
      {!below && action && onAction ? (
        <Button
          label={action.label}
          variant="secondary"
          size="card"
          block={false}
          onPress={onAction}
          accessibilityLabel={t`${actionLabel} ${connectionName}`}
          testID={`model-fix-${c.id}`}
        />
      ) : null}
      {/* the connection's detail: Fix, the account-wide Fallback switch and Remove (the phone also swipes to Remove) */}
      {onDetail ? (
        <PressableScale
          onPress={onDetail}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={t`${connectionName} details`}
          pressScale="pressSmall"
          style={[styles.more, chatgpt && styles.pushed]}
          testID={`model-detail-${c.id}`}
        >
          <SymbolView name={MORE} size={18} tintColor={colors.text.secondary} />
        </PressableScale>
      ) : null}
      <PressableScale
        onPress={onPress}
        disabled={off}
        accessible={false}
        importantForAccessibility="no"
        pressScale="pressSmall"
        style={[styles.radioHit, chatgpt && styles.pushed]}
      >
        <View
          style={[
            styles.radio,
            { borderColor: checked ? colors.accent.solid : colors.border.default, backgroundColor: checked ? colors.accent.solid : "transparent" },
          ]}
        >
          {checked ? <View style={[styles.radioDot, { backgroundColor: colors.text.inverse }]} /> : null}
        </View>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingEnd: 8, minHeight: 64 },
  main: { flex: 1, minWidth: 0 },
  mainRow: { flexDirection: "row", alignItems: "center", gap: 14, paddingStart: 16, paddingVertical: 12 },
  // a row with a plan line and a button under its words: its logo and controls sit at its top, in line with its name
  rowTop: { alignItems: "flex-start" },
  mainRowTop: { alignItems: "flex-start" },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  modelLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  modelName: { flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 5 },
  radioHit: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  radioDot: { width: 8, height: 8, borderRadius: 4 },
  pushed: { marginTop: 8 },
  more: { width: 36, height: 44, alignItems: "center", justifyContent: "center" },
  warn: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 2 },
  warnText: { flexShrink: 1 },
  banner: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, marginTop: BLOCK_AIR, borderRadius: radius.row, borderCurve: "continuous" },
  bannerText: { flex: 1, minWidth: 0, gap: 2 },
  bannerTitle: { fontWeight: "600" },
  actionBelow: { marginTop: 8, alignSelf: "flex-start" },
  add: { marginTop: 28, gap: 12 },
  addTitle: { marginHorizontal: 16 },
  logos: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 4 },
  logoBox: { flex: 1 },
  logo: { alignItems: "center", gap: 6, paddingVertical: 4 },
  logoName: { fontSize: typeScale.caption2.fontSize, letterSpacing: -0.3 },
  off: { opacity: 0.4 },
});
