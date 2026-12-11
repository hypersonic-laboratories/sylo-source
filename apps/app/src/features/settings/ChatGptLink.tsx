/**
 * Use your ChatGPT plan (Settings › Model › Add your own › OpenAI › ChatGPT account): the pieces of the sign-in the Add sheet shows in place of the key
 * steps. All of them take what to show and what to do as props; the sheet (./ModelAddSheet.tsx) reads the store and wires them.
 *
 *   WayChoice        How do you want to connect OpenAI?   ChatGPT account · API key
 *   ChatGptSignIn    Use your ChatGPT plan   needs a paid plan · four steps · Continue with ChatGPT
 *                    with a code:  1 Copy code and open ChatGPT · 2 Sign in · 3 the code, large · 4 Sylo connects by itself
 *                    a code that ran out → Get a new code · a sign-in that failed → why, and the one next action
 *   ConfirmPlan      You're using your ChatGPT plan   (once, after the first sign-in)
 *
 * The code is for the person's eyes and for the clipboard: it is nothing without their sign-in to ChatGPT, and it says so. No token reaches this device here.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { CHATGPT_CODE_URL } from "@sylo/protocol/client/model";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, Platform, StyleSheet, type TextStyle, useWindowDimensions, View } from "react-native";
import { type CopyPhase, copyLabel, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { face, haptic, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, PressableScale, Text } from "@/ui";
import { openSite } from "./links";
import {
  CODE_IS_NOT_SIGN_IN,
  CODEX_LINE,
  CONFIRM_BODY,
  CONFIRM_BUTTON,
  CONFIRM_TITLE,
  CONTINUE,
  COPY_AND_OPEN,
  DEVICE_PAGE,
  DEVICE_SETTING,
  expiryWords,
  isExpired,
  type LinkFlow,
  linkFailWords,
  lookalikeNote,
  NEEDS_PLAN,
  NEW_CODE,
  REFUSED_HELP,
  SEPARATE,
  STEPS,
  spokenCode,
  TITLE,
  WAITING,
  WAY_TITLE,
  wayChoices,
} from "./model-chatgpt";
import { ProviderLogo } from "./ProviderLogo";

type Glyph = SymbolViewProps["name"];
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as Glyph;
const G = {
  bad: sym("exclamationmark.circle.fill", "error"),
  warn: sym("exclamationmark.triangle.fill", "warning"),
  copy: sym("doc.on.doc", "content_copy"),
  check: sym("checkmark", "check"),
  chevron: sym("chevron.right", "chevron_right"),
};

// ---- how do you want to connect OpenAI? ----

export function WayChoice({
  onKey,
  onCancel,
  editable,
  keyOffered = true,
}: {
  onKey: () => void;
  onCancel: () => void;
  editable: boolean;
  keyOffered?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const well = colors.bg.sunken;
  const option = (title: string, sub: string, press: (() => void) | undefined, last: boolean, testID: string) => (
    <PressableScale
      onPress={() => {
        haptic("select");
        press?.();
      }}
      disabled={!editable || press === undefined}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityState={{ disabled: !editable || press === undefined }}
      accessibilityLabel={t`${title}. ${sub}`}
      style={[
        styles.option,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator },
        (!editable || press === undefined) && styles.off,
      ]}
      testID={testID}
    >
      <View style={styles.flex}>
        <Text variant="body" style={styles.optionTitle}>
          {title}
        </Text>
        <Text variant="footnote" color="secondary">
          {sub}
        </Text>
      </View>
      {press === undefined ? null : <SymbolView name={G.chevron} size={14} tintColor={colors.text.tertiary} />}
    </PressableScale>
  );
  const ways = wayChoices(keyOffered);
  return (
    <View style={styles.body}>
      <Text variant="headline" accessibilityRole="header">
        {WAY_TITLE()}
      </Text>
      <View style={[styles.card, { backgroundColor: well }]}>
        {ways.map((way, i) =>
          option(way.title, way.sub, way.open ? onKey : undefined, i === ways.length - 1, way.id === "key" ? "model-way-key" : "model-way-chatgpt"),
        )}
      </View>
      <DeclineButton label={t`Cancel`} onPress={onCancel} />
    </View>
  );
}

// ---- the sign-in ----

export interface SignInProps {
  /** The deployment takes OpenAI keys: the way on when a plan can't be used. Without it there is no key to go to, so no such button. */
  keyOffered: boolean;
  link: LinkFlow;
  /** `again`: ChatGPT signed Sylo out, so the sheet opens on signing in again. */
  mode: "add" | "again";
  editable: boolean;
  /** This device's clock, kept fresh while a code is shown (a code that ran out says so without waiting for your Sylo). */
  now: number;
  onContinue: () => void;
  onNewCode: () => void;
  onKey: () => void;
  /** Stops a sign-in on its way, or leaves the sheet from the first view. */
  onBack: () => void;
}

export function ChatGptSignIn(props: SignInProps) {
  useLanguageUpdates();
  const { link, mode, now } = props;
  const again = mode === "again";
  const expired = isExpired(link, now);
  return (
    <View style={styles.sheet}>
      <View style={styles.top}>
        <ProviderLogo id="chatgpt" size={36} />
        <View style={styles.flex}>
          <Text variant="title.2" accessibilityRole="header" numberOfLines={2}>
            {again ? t`Sign in to ChatGPT again` : TITLE()}
          </Text>
        </View>
      </View>
      {link.phase === "failed" && !expired ? (
        <Failed {...props} reason={link.reason} />
      ) : expired ? (
        <Expired {...props} code={link.phase === "code" ? link.code : undefined} />
      ) : link.phase === "code" ? (
        <WithCode {...props} code={link.code} expiresAt={link.expiresAt} />
      ) : (
        <Plan {...props} starting={link.phase === "starting"} again={again} />
      )}
    </View>
  );
}

/** Before the code: what it needs, the four steps it will take, and the one button. */
function Plan({ editable, onContinue, onBack, starting, again }: SignInProps & { starting: boolean; again: boolean }) {
  useLanguageUpdates();
  return (
    <View style={styles.body}>
      <View style={styles.gapSmall}>
        <Text variant="subheadline" color={again ? "primary" : "secondary"}>
          {again ? t`You’re signed out of ChatGPT. Sign in again to keep using your plan.` : NEEDS_PLAN()}
        </Text>
        <Text variant="footnote" color="tertiary">
          {SEPARATE()}
        </Text>
      </View>
      <SettingLine />
      <Steps />
      <View style={styles.gapSmall}>
        <Button label={CONTINUE()} onPress={onContinue} loading={starting} disabled={!editable} testID="model-chatgpt-continue" />
      </View>
      <DeclineButton label={again ? t`Cancel` : t`Back`} onPress={onBack} disabled={starting} />
    </View>
  );
}

/** What the code's Copy says to a screen reader. */
function codeCopyLabel(phase: CopyPhase): string {
  if (phase === "copied") {
    return t`Code copied`;
  }
  return phase === "refused" ? t`Tap to copy the code` : t`Copy the code`;
}

/** The code is here: copy it and open the page, sign in, enter it, and wait. */
function WithCode({ code, expiresAt, now, onBack, onNewCode, editable }: SignInProps & { code: string; expiresAt: number }) {
  useLanguageUpdates();
  const { phase, copy: write } = useCopy();
  const look = lookalikeNote(code);
  const wide = useWindowDimensions().width >= 600;
  const copy = async () => {
    haptic("select");
    await write(code);
  };
  const openPage = async () => {
    haptic("commit");
    await write(code);
    openSite(CHATGPT_CODE_URL);
  };
  return (
    <View style={styles.body}>
      <Steps
        detail={{
          1: (
            <View style={styles.gapSmall}>
              <SettingLine />
              <Button label={COPY_AND_OPEN()} onPress={() => void openPage()} testID="model-chatgpt-open" />
              <Text variant="caption" color="tertiary" align="center">
                {DEVICE_PAGE}
              </Text>
            </View>
          ),
          3: (
            <View style={styles.gapSmall}>
              <Well style={styles.codeWell}>
                <CodeText code={code} size={wide ? 38 : 32} spaced={wide ? 5 : 3} />
                <Button
                  label={copyLabel(phase, t`Copy`)}
                  swap={copyRoom(t`Copy`)}
                  variant="secondary"
                  size="card"
                  block={false}
                  onPress={() => void copy()}
                  leading={phase === "copied" ? <Mark name={G.check} /> : <Mark name={G.copy} />}
                  accessibilityLabel={codeCopyLabel(phase)}
                  testID="model-chatgpt-copy"
                />
              </Well>
              {look === undefined ? null : (
                <Text variant="footnote" style={{ fontWeight: "500" }} testID="model-chatgpt-lookalike">
                  {look}
                </Text>
              )}
              <Text variant="footnote" color="secondary">
                {CODE_IS_NOT_SIGN_IN()}
              </Text>
            </View>
          ),
          4: (
            <View style={styles.gapSmall}>
              <View style={styles.waiting} accessibilityLiveRegion="polite" testID="model-chatgpt-waiting">
                <Spinner />
                <Text variant="footnote" color="secondary">
                  {WAITING()}
                </Text>
              </View>
              <Text variant="caption" color="tertiary">
                {expiryWords(expiresAt, now)}
              </Text>
              <Text variant="footnote" color="secondary" testID="model-chatgpt-refused-help">
                {REFUSED_HELP()}
              </Text>
              <Button
                label={NEW_CODE()}
                variant="secondary"
                size="card"
                block={false}
                onPress={onNewCode}
                disabled={!editable}
                testID="model-chatgpt-code-new"
              />
            </View>
          ),
        }}
      />
      <Text variant="caption2" color="tertiary" align="center">
        {CODEX_LINE()}
      </Text>
      <DeclineButton label={t`Cancel`} onPress={onBack} testID="model-chatgpt-cancel" />
    </View>
  );
}

/** The code ran out (by the clock, or your Sylo said so): a new one is one press. */
function Expired({ code, onNewCode, onBack, editable }: SignInProps & { code: string | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const wide = useWindowDimensions().width >= 600;
  return (
    <View style={styles.body}>
      <Well style={styles.codeWell}>
        {code !== undefined ? (
          <View style={styles.faded}>
            <CodeText code={code} size={wide ? 38 : 32} spaced={wide ? 5 : 3} />
          </View>
        ) : null}
        <Text
          variant="subheadline"
          accessibilityLiveRegion="polite"
          style={{ color: colors.status.warningText, fontWeight: "500" }}
          testID="model-chatgpt-expired"
        >
          <Trans>This code expired.</Trans>
        </Text>
        <Text variant="footnote" color="secondary" align="center">
          <Trans>Codes work for 15 minutes.</Trans>
        </Text>
        <Text variant="footnote" color="secondary" align="center">
          {REFUSED_HELP()}
        </Text>
      </Well>
      <Button label={NEW_CODE()} onPress={onNewCode} disabled={!editable} testID="model-chatgpt-new-code" />
      <DeclineButton label={t`Cancel`} onPress={onBack} />
    </View>
  );
}

/** The sign-in did not complete: why, and the one next action. */
function Failed({ reason, editable, keyOffered, onContinue, onNewCode, onKey, onBack }: SignInProps & { reason: Parameters<typeof linkFailWords>[0] }) {
  useLanguageUpdates();
  const words = linkFailWords(reason);
  const press = words.action === "key" ? onKey : words.action === "new_code" ? onNewCode : onContinue;
  // a plan that can't be used offers a key only where keys are taken
  const offered = words.action !== "key" || keyOffered;
  return (
    <View style={styles.body}>
      <LinkNotice tone={words.tone} title={words.title} body={words.body} testID="model-chatgpt-failed" />
      {offered ? <Button label={words.actionLabel} onPress={press} disabled={!editable} testID="model-chatgpt-failed-action" /> : null}
      <DeclineButton label={t`Cancel`} onPress={onBack} />
    </View>
  );
}

// ---- the first sign-in, once ----

/** OpenAI asks that a person be told once that their plan pays for what Sylo asks. Closed with "Got it". */
export function ConfirmPlan({ onGotIt }: { onGotIt: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.confirm} accessibilityLiveRegion="polite" testID="model-chatgpt-confirm">
      <ProviderLogo id="chatgpt" size={48} />
      <View style={styles.gapSmall}>
        <Text variant="title.2" align="center" accessibilityRole="header">
          {CONFIRM_TITLE()}
        </Text>
        <Text variant="body" color="secondary" align="center">
          {CONFIRM_BODY()}
        </Text>
      </View>
      <View style={styles.confirmButton}>
        <Button label={CONFIRM_BUTTON()} onPress={onGotIt} testID="model-chatgpt-got-it" />
      </View>
    </View>
  );
}

// ---- the parts ----

/** The four steps, numbered; `detail` puts what a step needs under its words. */
function Steps({ detail }: { detail?: Partial<Record<1 | 2 | 3 | 4, ReactNode>> }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.steps} accessibilityRole="list">
      {STEPS().map((title, i) => {
        const n = (i + 1) as 1 | 2 | 3 | 4;
        return (
          <View key={title} style={styles.step}>
            <View style={[styles.badge, { backgroundColor: colors.bg.sunken, borderColor: colors.border.default }]} accessible={false}>
              <Text variant="caption" style={styles.badgeText}>
                {n}
              </Text>
            </View>
            <View style={styles.flex}>
              <Text variant="subheadline" style={styles.stepTitle}>
                {title}
              </Text>
              {detail?.[n]}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** The one switch ChatGPT needs on before it takes a code, said before the code is shown (a code is refused without it, and the page does not say why). */
function SettingLine() {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.setting, { backgroundColor: colors.status.warningSubtle }]} testID="model-chatgpt-setting">
      <SymbolView name={G.warn} size={16} tintColor={colors.status.warningText} />
      <Text variant="footnote" color="secondary" style={styles.flex}>
        {DEVICE_SETTING()}
      </Text>
    </View>
  );
}

function Spinner() {
  const { colors } = useTheme();
  return <ActivityIndicator size="small" color={colors.text.secondary} />;
}

function Mark({ name }: { name: Glyph }) {
  const { colors } = useTheme();
  return <SymbolView name={name} size={14} tintColor={colors.text.primary} />;
}

/** Sunken, like the other cards in this sheet: the dialog's raised-well step is the same grey as a dark sheet, so the code card would vanish into it. */
function Well({ children, style }: { children: ReactNode; style?: object }) {
  const { colors } = useTheme();
  return <View style={[styles.well, { backgroundColor: colors.bg.sunken }, style]}>{children}</View>;
}

/**
 * The code in Inter with its stylistic set two (`ss02`): a slashed zero and a serifed capital I, so the zero, the letter O and the letter I read apart
 * (OpenAI's codes use all three). The phones take it as `stylistic-two`; the web as CSS `slashed-zero`, which React Native's types leave out.
 */
const CODE_VARIANT = Platform.select({ web: ["tabular-nums", "slashed-zero"], default: ["tabular-nums", "stylistic-two"] }) as TextStyle["fontVariant"];

function CodeText({ code, size, spaced }: { code: string; size: number; spaced: number }) {
  useLanguageUpdates();
  const spoken = spokenCode(code);
  return (
    <Text
      variant="body"
      selectable
      accessibilityLabel={t`Your code is ${spoken}`}
      style={{ ...face("600"), fontSize: size, lineHeight: Math.round(size * 1.25), letterSpacing: spaced, fontVariant: CODE_VARIANT }}
      testID="model-chatgpt-code"
    >
      {code}
    </Text>
  );
}

/** What went wrong, in a tinted box: the cause first, what to do second. Announced as it appears. */
function LinkNotice({ tone, title, body, testID }: { tone: "bad" | "warn"; title: string; body: string; testID?: string }) {
  const { colors } = useTheme();
  const bad = tone === "bad";
  const ink = bad ? colors.status.dangerText : colors.status.warningText;
  return (
    <View
      style={[styles.notice, { backgroundColor: bad ? colors.status.dangerSubtle : colors.status.warningSubtle }]}
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      testID={testID}
    >
      <SymbolView name={bad ? G.bad : G.warn} size={18} tintColor={ink} />
      <View style={styles.flex}>
        <Text variant="body" style={{ color: ink, fontWeight: "500" }}>
          {title}
        </Text>
        <Text variant="footnote" color="secondary">
          {body}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: 16 },
  top: { flexDirection: "row", alignItems: "center", gap: 12 },
  body: { gap: 16 },
  gapSmall: { gap: 8 },
  flex: { flex: 1, minWidth: 0 },
  off: { opacity: 0.4 },
  card: { borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  option: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 14, minHeight: 68 },
  optionTitle: { fontWeight: "500" },
  steps: { gap: 14 },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  badge: { width: 24, height: 24, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center", marginTop: 1 },
  badgeText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  stepTitle: { fontWeight: "500", paddingTop: 2, paddingBottom: 2 },
  well: { borderRadius: radius.row, borderCurve: "continuous", padding: 16 },
  codeWell: { alignItems: "center", gap: 12, paddingVertical: 18 },
  faded: { opacity: 0.35 },
  waiting: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 2 },
  setting: { flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 12, borderRadius: radius.row, borderCurve: "continuous" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, borderRadius: radius.row, borderCurve: "continuous" },
  confirm: { alignItems: "center", gap: 18, paddingVertical: 12 },
  confirmButton: { alignSelf: "stretch" },
});
