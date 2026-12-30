/** What a group's sheets share: a contact to pick with its tick, a member's row, and the confirm over an act that can't be taken back. */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { memo, type ReactNode } from "react";
import { Modal, StyleSheet, View } from "react-native";

import { FloatScope, haptic, layout, useTheme } from "@/design";
import { PersonDisc } from "@/features/people/PersonDisc";
import { Dialog } from "@/features/sidechats/ThreadMenu";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, Text } from "@/ui";

const FACE = 40;
const TICK = 24;

/** A tick at a row's end: a ring, or filled with the accent and a check once picked. */
function Tick({ on }: { on: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.tick, on ? { backgroundColor: colors.bubble.meBg, borderColor: colors.bubble.meBg } : { borderColor: colors.border.strong }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {on ? <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={13} weight="bold" tintColor={colors.bubble.meText} /> : null}
    </View>
  );
}

/** A contact to pick for a group, ticked once picked; one who can't be picked says why under the name, dimmed, and takes no press. */
export const PickRow = memo(function PickRow({
  account,
  name,
  face,
  spoken,
  photo,
  line,
  isPicked,
  onToggle,
}: {
  account: string;
  name: string;
  /** As a member's row has it: null for the person symbol. */
  face?: string | null | undefined;
  /** What a screen reader hears for the name, where it isn't the name itself. */
  spoken?: string | undefined;
  photo?: string | undefined;
  line?: string | undefined;
  isPicked: boolean;
  /** None: it can't be picked now. */
  onToggle: (() => void) | undefined;
}) {
  useLanguageUpdates();
  const isOff = onToggle === undefined;
  return (
    <PressableScale
      onPress={onToggle}
      disabled={isOff}
      pressScale="pressLarge"
      haptic="select"
      accessibilityRole="checkbox"
      accessibilityState={{ checked: isPicked, disabled: isOff }}
      accessibilityLabel={line === undefined ? (spoken ?? name) : `${spoken ?? name}, ${line}`}
      style={styles.row}
      testID="pick-row"
    >
      <View style={isOff ? styles.off : null}>
        <PersonDisc name={face === null ? undefined : (face ?? name)} account={account} photo={photo} size={FACE} />
      </View>
      <View style={styles.words}>
        <Text variant="body" color={isOff ? "secondary" : "primary"} numberOfLines={1}>
          {name}
        </Text>
        {line === undefined ? null : (
          <Text variant="footnote" color="secondary" numberOfLines={2}>
            {line}
          </Text>
        )}
      </View>
      {isOff && !isPicked ? null : <Tick on={isPicked} />}
    </PressableScale>
  );
});

/** A member on the group's page: their face and name, a small line (Admin, You), and what a press does, where it does anything. */
export function MemberRow({
  account,
  name,
  face,
  photo,
  note,
  end,
  spoken,
  onPress,
  hint,
}: {
  account: string;
  name: string;
  /** The name the disc's initials come from, where it isn't the row's (the person's own row says "You"); null for the person symbol (a name of their own word). */
  face?: string | null | undefined;
  photo?: string | undefined;
  note?: string | undefined;
  end?: ReactNode;
  spoken: string;
  onPress?: (() => void) | undefined;
  hint?: string | undefined;
}) {
  return (
    <PressableScale
      onPress={onPress}
      disabled={onPress === undefined}
      pressScale="pressLarge"
      accessibilityRole={onPress === undefined ? "text" : "button"}
      accessibilityLabel={note === undefined ? spoken : `${spoken}, ${note}`}
      accessibilityHint={hint}
      style={[styles.row, styles.inCard]}
      testID="member-row"
    >
      <PersonDisc name={face === null ? undefined : (face ?? name)} account={account} photo={photo} size={FACE} />
      <Text variant="body" numberOfLines={1} style={styles.words}>
        {name}
      </Text>
      {note === undefined ? null : (
        <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.note}>
          {note}
        </Text>
      )}
      {end}
    </PressableScale>
  );
}

/** Asked once before an act that can't be taken back: Cancel, and the act, red where it takes something away. */
export function Confirm({
  title,
  body,
  act,
  isDanger = true,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  act: string;
  isDanger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useLanguageUpdates();
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <FloatScope>
        <Dialog
          title={title}
          body={body}
          onEscape={onCancel}
          actions={[
            { label: t`Cancel`, onPress: onCancel },
            {
              label: act,
              danger: isDanger,
              onPress: () => {
                if (isDanger) haptic("heavy");
                onConfirm();
              },
            },
          ]}
        />
      </FloatScope>
    </Modal>
  );
}

/** What was asked for and didn't happen, in red where it was asked, and said aloud at once. */
export function Problem({ words }: { words: string }) {
  return (
    <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.problem}>
      {words}
    </Text>
  );
}

/** A few acts about one thing, asked in the same alert: each that takes something away in red, and Cancel first. */
export function Choose({
  title,
  body,
  acts,
  onCancel,
}: {
  title: string;
  body?: string | undefined;
  acts: readonly { readonly label: string; readonly isDanger?: boolean; readonly run: () => void }[];
  onCancel: () => void;
}) {
  useLanguageUpdates();
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <FloatScope>
        <Dialog
          title={title}
          {...(body === undefined ? {} : { body })}
          onEscape={onCancel}
          actions={[
            { label: t`Cancel`, onPress: onCancel },
            ...acts.map((act) => ({
              label: act.label,
              danger: act.isDanger === true,
              onPress: () => {
                if (act.isDanger === true) haptic("heavy");
                act.run();
              },
            })),
          ]}
        />
      </FloatScope>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: FACE + 16, paddingVertical: 8, paddingHorizontal: layout.sheetPad },
  // a member's row is in a card, whose own edge is the sheet's padding
  inCard: { paddingHorizontal: 14 },
  off: { opacity: 0.5 },
  problem: { paddingBottom: 8 },
  words: { flex: 1, minWidth: 0 },
  note: { flexShrink: 0 },
  tick: { width: TICK, height: TICK, borderRadius: TICK / 2, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
});
