/**
 * The body of one section of the picker (Pick.tsx): its rows in a card, and for a section that takes a typed choice a quiet last row ("Another folder") that turns
 * into a field only when pressed. Kept apart from the sheet so the list can be drawn and checked on its own.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design/theme";
import { useLanguageUpdates } from "@/i18n/updates";
import { Field } from "@/ui/Field";
import { PressableScale } from "@/ui/PressableScale";
import { SheetCard } from "@/ui/SheetParts";
import { Text } from "@/ui/Text";

const sym = (ios: string, material: string): SymbolViewProps["name"] => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const CHECK = sym("checkmark.circle", "check_circle");
const CHEVRON = sym("chevron.right", "chevron_right");

export interface PickRow {
  readonly id: string;
  readonly label: string;
  readonly line?: string | undefined;
  readonly on?: boolean;
  readonly dim?: boolean;
  /** Shown and not pressable: dimmed, no press, and said so to a screen reader. */
  readonly disabled?: boolean;
}

export interface PickSection {
  readonly key: string;
  readonly title?: string | undefined;
  readonly note?: string | undefined;
  readonly rows: readonly PickRow[];
  /** Said where the section has no rows. */
  readonly none?: string | undefined;
  /** Under `none`: a quiet button to ask again (a computer that did not answer). */
  readonly retry?: { readonly label: string; readonly onPress: () => void } | undefined;
  /**
   * A quiet last row that turns into a field when pressed, to type a choice the list does not have. What is typed is turned into a row by `accept`
   * (undefined while it is not one yet), and pressing that row is a pick like any other.
   */
  readonly type?:
    | {
        readonly label: string;
        readonly placeholder: string;
        readonly accept: (typed: string) => PickRow | undefined;
      }
    | undefined;
}

/**
 * One section: its rows in a card, and when it takes a typed choice, a quiet last row ("Another folder") in the same card that turns into a field only when it
 * is pressed (the field then has the keyboard), never when the sheet opens, so the list is what the person sees first.
 */
export function PickBody({ section, onPick }: { section: PickSection; onPick: (id: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [asking, setAsking] = useState(false);
  const { type } = section;
  const more = type !== undefined && !asking;
  return (
    <>
      {section.rows.length === 0 || section.retry !== undefined ? (
        <Text variant="subheadline" color="tertiary">
          {section.none ?? t`Nothing here yet.`}
        </Text>
      ) : null}
      {section.retry !== undefined ? (
        <PressableScale
          onPress={section.retry.onPress}
          pressScale="pressLarge"
          accessibilityRole="button"
          accessibilityLabel={section.retry.label}
          style={styles.row}
        >
          <Text variant="body" color="secondary" style={styles.text}>
            {section.retry.label}
          </Text>
        </PressableScale>
      ) : null}
      {section.rows.length > 0 || more ? (
        <SheetCard rows>
          {section.rows.map((row) => (
            <Row key={row.id} row={row} onPress={() => onPick(row.id)} />
          ))}
          {more ? (
            <PressableScale
              onPress={() => setAsking(true)}
              pressScale="pressLarge"
              accessibilityRole="button"
              accessibilityLabel={type.label}
              accessibilityHint={t`Type a folder that is not in the list`}
              style={styles.row}
            >
              <Text variant="body" color="secondary" style={styles.text}>
                {type.label}
              </Text>
              <SymbolView name={CHEVRON} size={14} tintColor={colors.text.tertiary} />
            </PressableScale>
          ) : null}
        </SheetCard>
      ) : null}
      {type !== undefined && asking ? <Typed type={type} onPick={(row) => onPick(row.id)} /> : null}
    </>
  );
}

/** The field a pressed "Another folder" row becomes, and the row it makes once what is typed is one. */
function Typed({ type, onPick }: { type: NonNullable<PickSection["type"]>; onPick: (row: PickRow) => void }) {
  const [typed, setTyped] = useState("");
  const row = typed.trim() === "" ? undefined : type.accept(typed);
  return (
    <View style={styles.typed}>
      <Field
        label={type.label}
        value={typed}
        onChangeText={setTyped}
        placeholder={type.placeholder}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="go"
        onSubmitEditing={() => row && onPick(row)}
      />
      {row ? (
        <SheetCard rows>
          <Row row={row} onPress={() => onPick(row)} />
        </SheetCard>
      ) : null}
    </View>
  );
}

function Row({ row, onPress }: { row: PickRow; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const rowLabel = row.label;
  const rowLine = row.line ?? "";
  return (
    <PressableScale
      onPress={onPress}
      disabled={row.disabled === true}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={row.line ? t`${rowLabel}, ${rowLine}` : row.label}
      accessibilityState={{ selected: row.on === true, disabled: row.disabled === true }}
      style={[styles.row, row.dim || row.disabled ? styles.dim : null]}
    >
      <View style={styles.text}>
        <Text variant="body" numberOfLines={1}>
          {row.label}
        </Text>
        {row.line ? (
          // the whole line: a row's line says what it does before it is picked, so it is never cut
          <Text variant="footnote" color="tertiary">
            {row.line}
          </Text>
        ) : null}
      </View>
      {row.on ? <SymbolView name={CHECK} size={18} tintColor={colors.accent.text} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  typed: { gap: 8, paddingTop: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 14, paddingVertical: 8 },
  text: { flex: 1, gap: 1 },
  dim: { opacity: 0.55 },
});
