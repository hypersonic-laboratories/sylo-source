/**
 * The pieces of the Local model's sheet (./ModelLocalSheet.tsx), built from the Model sheet's own tokens and shapes: the thin progress bar, a sunken well
 * with a radio list, one line of the test call, and the tinted note.
 */
import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { type CheckItem, LOCAL_STEPS, type TestNotice } from "./model-local";

type Glyph = SymbolViewProps["name"];
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as Glyph;
export const G: Record<"check" | "checkFill" | "warn" | "bad" | "out" | "next", Glyph> = {
  check: sym("checkmark", "check"),
  checkFill: sym("checkmark.circle.fill", "check_circle"),
  warn: sym("exclamationmark.triangle.fill", "warning"),
  bad: sym("exclamationmark.circle.fill", "error"),
  out: sym("arrow.up.right", "open_in_new"),
  next: sym("chevron.right", "chevron_right"),
};

/** The progress bar: three thin segments, the done ones and the current filled, and the step's name under them. */
export function LocalStepBar({ step }: { step: 1 | 2 | 3 }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const steps = LOCAL_STEPS();
  const total = steps.length;
  const stepName = steps[step - 1];
  return (
    <View
      style={s.stepBar}
      accessibilityRole="progressbar"
      accessibilityLabel={t`Step ${step} of ${total}, ${stepName}`}
      accessibilityValue={{ min: 1, max: total, now: step }}
    >
      <View style={s.segments}>
        {steps.map((label, i) => (
          <View key={label} style={[s.segment, { backgroundColor: i < step ? colors.accent.solid : colors.bg.muted }]} />
        ))}
      </View>
      <Text variant="footnote" color="secondary">
        {t`Step ${step} of ${total} · ${stepName}`}
      </Text>
    </View>
  );
}

export function Well({ children, testID }: { children: ReactNode; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View style={[s.well, { backgroundColor: colors.bg.sunken }]} testID={testID}>
      {children}
    </View>
  );
}

/** A choice in the well: a radio row with a title, a line and a tag; with `external`, a link out; with `next`, a button that goes on to a step of its own. */
export function PickRow({
  title,
  line,
  tag,
  selected = false,
  off = false,
  last = false,
  leading,
  external = false,
  next = false,
  onPress,
  testID,
}: {
  title: string;
  line?: string;
  tag?: string;
  selected?: boolean;
  off?: boolean;
  last?: boolean;
  leading?: ReactNode;
  external?: boolean;
  next?: boolean;
  onPress?: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  const plain = external || next;
  return (
    <PressableScale
      onPress={onPress}
      disabled={off || onPress === undefined}
      pressScale="pressLarge"
      accessibilityRole={external ? "link" : next ? "button" : "radio"}
      accessibilityState={plain ? { disabled: off } : { checked: selected, disabled: off }}
      aria-checked={plain ? undefined : selected}
      accessibilityLabel={[title, line, tag].filter(Boolean).join(", ")}
      style={[s.pickRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator }, off && { opacity: 0.55 }]}
      testID={testID}
    >
      {leading}
      <View style={s.flex}>
        <Text variant="body" numberOfLines={2}>
          {title}
        </Text>
        {line ? (
          <Text variant="footnote" color="secondary">
            {line}
          </Text>
        ) : null}
      </View>
      {tag ? (
        <Text variant="footnote" color="accent">
          {tag}
        </Text>
      ) : null}
      {external ? (
        <SymbolView name={G.out} size={14} tintColor={colors.accent.text} />
      ) : next ? (
        <SymbolView name={G.next} size={14} weight="semibold" tintColor={colors.text.tertiary} />
      ) : off ? null : (
        <View
          style={[
            s.radio,
            { borderColor: selected ? colors.accent.solid : colors.border.default, backgroundColor: selected ? colors.accent.solid : "transparent" },
          ]}
        >
          {selected ? <SymbolView name={G.check} size={11} weight="bold" tintColor={colors.text.inverse} /> : null}
        </View>
      )}
    </PressableScale>
  );
}

/** A model app's mark: its first letter on a plain disc (no brand art is bundled). */
export function AppDot({ letter }: { letter: string }) {
  const { colors } = useTheme();
  return (
    <View style={[s.appDot, { backgroundColor: colors.bg.surface, borderColor: colors.border.default }]} accessible={false}>
      <Text variant="subheadline" style={{ fontWeight: "600" }}>
        {letter}
      </Text>
    </View>
  );
}

/** One line of the test call: a check, a spinner or a warning, with its words. */
export function CheckLine({ item }: { item: CheckItem }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { state, text, sub } = item;
  return (
    <View style={s.checkLine} accessible accessibilityLabel={sub ? t`${text}. ${sub}` : text}>
      <View style={s.checkMark}>
        {state === "wait" ? (
          <ActivityIndicator size="small" color={colors.text.secondary} />
        ) : (
          <SymbolView
            name={state === "ok" ? G.checkFill : state === "warn" ? G.warn : G.bad}
            size={20}
            tintColor={state === "ok" ? colors.status.successText : state === "warn" ? colors.status.warningText : colors.status.dangerText}
          />
        )}
      </View>
      <View style={s.flex}>
        <Text variant="body">{text}</Text>
        {sub ? (
          <Text variant="footnote" color="secondary">
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** What went wrong, in a tinted box: the cause first, what to do second. Announced as it appears. */
export function LocalNotice({
  notice,
  action,
  testID,
}: {
  notice: Pick<TestNotice, "tone" | "title" | "body">;
  action?: { label: string; onPress: () => void; testID?: string };
  testID?: string;
}) {
  const { colors } = useTheme();
  const bad = notice.tone === "bad";
  const ink = bad ? colors.status.dangerText : colors.status.warningText;
  return (
    <View
      style={[s.notice, { backgroundColor: bad ? colors.status.dangerSubtle : colors.status.warningSubtle }]}
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      testID={testID}
    >
      <SymbolView name={bad ? G.bad : G.warn} size={18} tintColor={ink} />
      <View style={s.flex}>
        <Text variant="body" style={{ color: ink, fontWeight: "500" }}>
          {notice.title}
        </Text>
        <Text variant="footnote" color="secondary">
          {notice.body}
        </Text>
        {action ? (
          <Button label={action.label} variant="secondary" size="card" block={false} onPress={action.onPress} testID={action.testID} style={s.noticeAction} />
        ) : null}
      </View>
    </View>
  );
}

export const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stepBar: { gap: 8 },
  segments: { flexDirection: "row", gap: 6 },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  well: { borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  pickRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 10 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  appDot: { width: 32, height: 32, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  checkLine: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 11 },
  checkMark: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, borderRadius: radius.row, borderCurve: "continuous" },
  noticeAction: { alignSelf: "flex-start", marginTop: 8 },
});
