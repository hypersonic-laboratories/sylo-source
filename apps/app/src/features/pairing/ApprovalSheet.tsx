/**
 * The approval sheet, the one page the person approves anything on: a new device, a browser logging in, Chrome on a computer. What it shows
 * is the backend API spec's rule 135, every line written on this device from what it holds (src/core/pairing/words.ts): what is asking, what
 * it says it is, where our servers saw it, the warning. A browser adds how long; Chrome has one tap and no name to fill in. Approving a new device asks for Face ID,
 * a fingerprint or the passcode; a browser or Chrome asks for nothing more than the tap. This page only draws and calls what `useApprovePairing` hands it, and decides nothing.
 *
 *   Add this device?                       the question, and what saying yes gives
 *   A new device is asking to join…
 *   ┌ [▣] It says it's ─────────────┐     who is asking: the claim marked as one, then where our servers saw it
 *   │     Sylo on Mac               │
 *   │ ⌖ Our servers saw it near …   │
 *   └───────────────────────────────┘
 *   ┌ ⚠ Approve only a device … ────┐     the warning, its own callout, always drawn
 *   How long                               a browser only: the two lengths, a check on the chosen one, and that any device can end it
 *   [ Approve ]  Not now                   pinned under the thumb when every word fits above them
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { WebLength } from "@/core/pairing/devices";
import type { ApprovePairingState } from "@/core/pairing/use-pairing";
import { type AskingWords, type HandsAskingWords, type WebAskingWords, webDeviceTalkWords } from "@/core/pairing/words";
import { layout, radius, typeScale, useTheme, withAlpha } from "@/design";
import { useWideStep } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, PressableScale, Switch, Text, useFirstLine } from "@/ui";
import { PairActions, PairShell, type PairShellProps } from "./PairShell";
import { cardLines, fitsPinned, lengthParts, PAIR } from "./pair-words";
import { DoneMark } from "./parts";

/** What the sheet shows: the approving side's state while something asks, and its words. */
export type ApprovalView = Pick<ApprovePairingState, "step" | "length" | "computer" | "problem" | "ended" | "guests" | "access" | "talk"> & {
  readonly words?: AskingWords | WebAskingWords | HandsAskingWords;
};

export interface ApprovalSheetProps {
  readonly view: ApprovalView;
  readonly onChoose?: (length: WebLength) => void;
  /** Full access or Code only, drawn where `view.guests` says the deployment offers it. */
  readonly onAccess?: (access: "full" | "guest") => void;
  /** The name typed for the computer a web login is for; absent where the sheet cannot take one. */
  readonly onName?: (text: string) => void;
  /** Whether the computer asking gets the person's chats too, drawn where `view.talk` says the line is offered. */
  readonly onTalk?: (on: boolean) => void;
  readonly onApprove: () => void;
  readonly onDecline: () => void;
  readonly onDone: () => void;
  /** Where it ended and starting over is worth a tap (a request that lapsed, one that didn't finish): the button beside Done, `retryLabel` its words. */
  readonly onRetry?: (() => void) | undefined;
  readonly retryLabel?: string | undefined;
  /** Inside a page that has its own heading and scroll (Sylo in Chrome's dialog and onboarding step): the sheet is only its words and buttons. */
  readonly embedded?: boolean;
}

/** The default first: most logins are the person's own computer. */
const LENGTHS: readonly WebLength[] = ["mine", "shared"];

const KIND_ICON = {
  device: { ios: "laptopcomputer.and.iphone", android: "devices", web: "devices" },
  web: { ios: "globe", android: "language", web: "language" },
  hands: { ios: "globe", android: "language", web: "language" },
} as const satisfies Record<string, SymbolViewProps["name"]>;
const PIN = { ios: "location.fill", android: "location_on", web: "location_on" } as const satisfies SymbolViewProps["name"];
const WARN = { ios: "exclamationmark.triangle.fill", android: "warning", web: "warning" } as const satisfies SymbolViewProps["name"];
const CHECK = { ios: "checkmark", android: "check", web: "check" } as const satisfies SymbolViewProps["name"];
const PIN_SIZE = 14;
const WARN_SIZE = 18;
/** A mark the words beside it already say: hidden from screen readers. */
const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const;

/** The title once it is over, by what was asking. */
function overTitle(kind: "device" | "web" | "hands", added: boolean): string {
  if (kind === "device") return added ? PAIR.added : t`Not added`;
  if (kind === "web") return added ? t`Browser logged in` : t`Not logged in`;
  return added ? "" : t`Not connected`;
}

export function ApprovalSheet({
  view,
  onChoose,
  onAccess,
  onName,
  onTalk,
  onApprove,
  onDecline,
  onDone,
  onRetry,
  retryLabel = PAIR.tryAgain,
  embedded = false,
}: ApprovalSheetProps) {
  useLanguageUpdates();
  const Page = embedded ? EmbeddedPage : PairShell;
  const { words } = view;
  const hands = words !== undefined && "done" in words ? words : undefined;
  const lengths = words !== undefined && "lengths" in words ? words : undefined;
  const kind = hands !== undefined ? "hands" : lengths !== undefined ? "web" : "device";

  if (view.step === "ended" || view.step === "added") {
    const added = view.step === "added";
    const title = added && hands !== undefined ? hands.done : overTitle(kind, added);
    return (
      <Page title={title} {...(added ? {} : { line: view.ended?.line ?? "" })} footer={footerOver(added, onDone, onRetry, retryLabel)}>
        {added ? <DoneMark /> : null}
      </Page>
    );
  }
  if (words === undefined) {
    return (
      <Page>
        <View style={styles.wait} accessible accessibilityLabel={PAIR.checking} accessibilityLiveRegion="polite">
          <ActivityIndicator />
        </View>
      </Page>
    );
  }
  const busy = view.step === "approving" || view.step === "adding";
  const actions = (
    <PairActions>
      <Button
        label={t`Approve`}
        loading={busy}
        // the wait says what it is, centred in the button, rather than a dimmed Approve with a spinner at its end
        busyLabel={view.step === "adding" ? t`Finishing…` : t`Approving…`}
        onPress={onApprove}
        {...(kind === "device" ? { accessibilityHint: t`Asks for Face ID, a fingerprint or your passcode` } : {})}
      />
      <Button label={PAIR.notNow} variant="ghost" disabled={busy} onPress={onDecline} />
    </PairActions>
  );
  const choosing = lengths !== undefined && onChoose !== undefined;
  const body = (
    <>
      <View style={styles.group}>
        <WhoCard words={words} kind={kind} />
        <Warning words={words} />
      </View>
      {lengths !== undefined && onChoose !== undefined ? (
        // that any device can end it is said under the two lengths, as a group's note, so it reads as part of the choice
        <LengthChoice lengths={lengths.lengths} chosen={view.length} disabled={busy} onChoose={onChoose} note={lengths.ending} />
      ) : null}
      {lengths !== undefined && onAccess !== undefined && view.guests === true ? (
        <AccessChoice chosen={view.access ?? "full"} disabled={busy} onChoose={onAccess} />
      ) : null}
      {lengths !== undefined && onName !== undefined ? <ComputerName value={view.computer ?? ""} disabled={busy} onChange={onName} /> : null}
      {view.talk !== undefined && onTalk !== undefined ? <TalkLine on={view.talk} disabled={busy} onChange={onTalk} /> : null}
      {!choosing && "ending" in words && words.ending ? (
        <Text variant="footnote" color="tertiary" style={styles.caption}>
          {words.ending}
        </Text>
      ) : null}
      {view.problem ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {view.problem}
        </Text>
      ) : null}
    </>
  );
  if (embedded) {
    return (
      <EmbeddedPage title={words.title} line={words.what} footer={actions}>
        {body}
      </EmbeddedPage>
    );
  }
  return (
    <AskingPage title={words.title} line={words.what} footer={actions}>
      {body}
    </AskingPage>
  );
}

/** The buttons once it is over: Done; and, when it did not go and starting over is offered, that first and Done under it. */
function footerOver(added: boolean, onDone: () => void, onRetry: (() => void) | undefined, retryLabel: string): ReactNode {
  if (added || onRetry === undefined) {
    return <Button label={t`Done`} onPress={onDone} />;
  }
  return (
    <PairActions>
      <Button label={retryLabel} onPress={onRetry} />
      <Button label={t`Done`} variant="ghost" onPress={onDone} />
    </PairActions>
  );
}

/**
 * Who is asking, in one card: what it says it is, and where our servers saw it. The name is the joiner's own word: it is always drawn under the
 * small label that says so (`claim`), and a screen reader hears it as the whole sentence ("It says it's …"), never as a fact. The place is what our
 * servers saw, on its own line under a hairline, its pin on the first line of the words.
 */
function WhoCard({ words, kind }: { words: AskingWords | WebAskingWords | HandsAskingWords; kind: "device" | "web" | "hands" }) {
  const { colors } = useTheme();
  const card = cardLines(words);
  const pinTop = useFirstLine(typeScale.footnote.lineHeight, PIN_SIZE);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sheetWell }]}>
      <View style={styles.who}>
        <View style={[styles.plate, { backgroundColor: colors.accent.subtle }]} {...HIDDEN}>
          <SymbolView name={KIND_ICON[kind]} size={22} tintColor={colors.accent.solid} />
        </View>
        <View style={styles.whoText} accessible accessibilityLabel={card.says}>
          <Text variant="footnote" color="secondary">
            {card.claim}
          </Text>
          <Text variant="headline">{card.name}</Text>
        </View>
      </View>
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <View style={styles.where} accessible accessibilityLabel={card.where}>
        <SymbolView name={PIN} size={PIN_SIZE} tintColor={colors.text.tertiary} style={{ marginTop: pinTop }} />
        <Text variant="footnote" color="secondary" style={styles.whoText}>
          {card.where}
        </Text>
      </View>
    </View>
  );
}

/**
 * The warning, its own callout under the card: the caution tint, its mark on the first line, the words in the page's own ink so they read at any
 * size. It is the sheet's safeguard against a code someone else sent: always drawn, never folded away.
 */
function Warning({ words }: { words: AskingWords | WebAskingWords | HandsAskingWords }) {
  const { colors } = useTheme();
  const card = cardLines(words);
  const markTop = useFirstLine(typeScale.subheadline.lineHeight, WARN_SIZE);
  return (
    <View
      style={[styles.callout, { backgroundColor: colors.status.warningSubtle, borderColor: withAlpha(colors.status.warningSolid, 0.32) }]}
      accessible
      accessibilityLabel={card.warning}
    >
      <SymbolView name={WARN} size={WARN_SIZE} tintColor={colors.status.warningSolid} style={{ marginTop: markTop }} />
      <Text variant="subheadline" style={styles.whoText}>
        {card.warning}
      </Text>
    </View>
  );
}

/**
 * The asking page: its title left-aligned over its line, the card, the choice, and Approve under the thumb. Approve is pinned to the bottom only where
 * every word fits above it, so the warning is never scrolled out of sight behind a button that can be pressed; on a longer page (large text, a short
 * window) the buttons come at the end of the words, as they did. On a wide window they sit under the words.
 */
function AskingPage({ title, line, footer, children }: { title: string; line: string; footer: ReactNode; children: ReactNode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWideStep();
  const { height } = useWindowDimensions();
  const [bodyH, setBodyH] = useState<number>();
  const pinned = fitsPinned({ bodyH, top: insets.top, bottom: insets.bottom, height, wide });
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: pinned ? 24 : insets.bottom + 24 }, wide && styles.contentWide]}
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="never"
      >
        <View style={[styles.column, wide && styles.columnWide]}>
          <View style={styles.page} onLayout={(event) => setBodyH(event.nativeEvent.layout.height)}>
            <View style={styles.head}>
              <Text variant="title.large" accessibilityRole="header">
                {title}
              </Text>
              {line ? (
                <Text variant="body" color="secondary">
                  {line}
                </Text>
              ) : null}
            </View>
            {children}
          </View>
          {pinned ? null : <View style={styles.under}>{footer}</View>}
        </View>
      </ScrollView>
      {pinned ? <View style={[styles.pinned, { paddingBottom: Math.max(insets.bottom, 16) }]}>{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}

/** The sheet inside a page that already has its heading and scroll: the same title, line, words and buttons in one column. */
function EmbeddedPage({ title, line, footer, children }: PairShellProps) {
  return (
    <View style={styles.embedded}>
      {title ? (
        <Text variant="title.2" accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      {line ? (
        <Text variant="body" color="secondary">
          {line}
        </Text>
      ) : null}
      {children}
      {footer}
    </View>
  );
}

/**
 * How long a browser's login lasts, the two lengths to pick from: on the approval sheet and on onboarding's Approve your computer, so no login is granted
 * for a length not shown. One card of two rows, as Settings' choices are: who it's for and how long, and a check on the chosen one; `note` under the card.
 */
export function LengthChoice({
  lengths,
  chosen,
  disabled,
  onChoose,
  note,
}: {
  readonly lengths: Readonly<Record<WebLength, string>>;
  readonly chosen: WebLength | undefined;
  readonly disabled: boolean;
  readonly onChoose: (length: WebLength) => void;
  /** A line under the choice that belongs to it (that any of the person's devices can end the login). */
  readonly note?: string | undefined;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const label = t`How long`;
  return (
    <View style={styles.lengths}>
      <Text variant="footnote" color="secondary" style={styles.caption} {...HIDDEN}>
        {label}
      </Text>
      <View style={[styles.card, { backgroundColor: colors.bg.sheetWell }]} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {LENGTHS.map((length, at) => (
          <View key={length}>
            {at > 0 ? <View style={[styles.rule, { backgroundColor: colors.separator }]} /> : null}
            <Length label={lengths[length]} chosen={chosen === length} disabled={disabled} onPress={() => onChoose(length)} />
          </View>
        ))}
      </View>
      {note ? (
        <Text variant="footnote" color="tertiary" style={styles.caption}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** What the browser gets, on the dev deployment alone: everything of the account, or only Code and its own sessions. */
export function AccessChoice({
  chosen,
  disabled,
  onChoose,
}: {
  readonly chosen: "full" | "guest";
  readonly disabled: boolean;
  readonly onChoose: (access: "full" | "guest") => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const label = t`Access`;
  return (
    <View style={styles.lengths}>
      <Text variant="footnote" color="secondary" style={styles.caption} {...HIDDEN}>
        {label}
      </Text>
      <View style={[styles.card, { backgroundColor: colors.bg.sheetWell }]} accessibilityRole="radiogroup" accessibilityLabel={label}>
        <Length label={t`Full access`} chosen={chosen === "full"} disabled={disabled} onPress={() => onChoose("full")} />
        <View style={[styles.rule, { backgroundColor: colors.separator }]} />
        <Length label={t`Guest (Code only)`} chosen={chosen === "guest"} disabled={disabled} onPress={() => onChoose("guest")} />
      </View>
    </View>
  );
}

/** Which computer a browser's login is for, so Devices tells two Macs apart: optional, and left empty the browser's own name stands. */
export function ComputerName({ value, disabled, onChange }: { readonly value: string; readonly disabled: boolean; readonly onChange: (text: string) => void }) {
  useLanguageUpdates();
  return (
    <Field
      label={t`Which computer is this?`}
      value={value}
      onChangeText={onChange}
      editable={!disabled}
      maxLength={64}
      placeholder={t`Studio Mac`}
      helper={t`Optional. It shows in Devices, so you can tell your computers apart.`}
      autoComplete="off"
      autoCorrect={false}
      returnKeyType="done"
    />
  );
}

/** The one line that gives the computer asking the person's chats too, on until they turn it off (the chats spec, rule 55, item 1). */
export function TalkLine({ on, disabled, onChange }: { readonly on: boolean; readonly disabled: boolean; readonly onChange: (on: boolean) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const words = webDeviceTalkWords();
  return (
    <View style={[styles.card, styles.talk, { backgroundColor: colors.bg.sheetWell }]}>
      <View style={styles.talkText}>
        <Text variant="body">{words.label}</Text>
        <Text variant="footnote" color="secondary">
          {words.line}
        </Text>
      </View>
      <Switch value={on} disabled={disabled} onValueChange={onChange} accessibilityLabel={words.label} accessibilityHint={words.line} />
    </View>
  );
}

function Length({ label, chosen, disabled, onPress }: { label: string; chosen: boolean; disabled: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const { name, time } = lengthParts(label);
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      disabled={disabled}
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: chosen, disabled }}
      aria-checked={chosen}
      style={styles.row}
    >
      <Text variant="body" style={styles.lengthName}>
        {name}
      </Text>
      {time ? (
        <Text variant="body" color="secondary">
          {time}
        </Text>
      ) : null}
      {/* the check's own slot, kept when it is not drawn, so the two lengths' times line up */}
      <View style={styles.check} {...HIDDEN}>
        {chosen ? <SymbolView name={CHECK} size={17} weight="semibold" tintColor={colors.accent.text} /> : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact, flexGrow: 1 },
  contentWide: { justifyContent: "center", paddingVertical: 24 },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center", flexGrow: 1, gap: 16 },
  columnWide: { flexGrow: 0 },
  // the page reads in groups: the question, who is asking with the warning, the choice; a wider gap between groups than inside one
  page: { gap: 24 },
  head: { gap: 8 },
  group: { gap: 12 },
  under: { paddingTop: 8 },
  pinned: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center", paddingHorizontal: layout.gutter.compact, paddingTop: 12 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  who: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  whoText: { flex: 1, minWidth: 0, gap: 2 },
  plate: { width: 44, height: 44, borderRadius: radius.tile, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  rule: { height: StyleSheet.hairlineWidth, marginStart: 16 },
  where: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  callout: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  caption: { marginHorizontal: 16 },
  embedded: { gap: 16 },
  wait: { alignItems: "center", paddingVertical: 48 },
  lengths: { gap: 8 },
  lengthName: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 },
  check: { width: 20, alignItems: "center" },
  talk: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  talkText: { flex: 1, minWidth: 0, gap: 2 },
});
