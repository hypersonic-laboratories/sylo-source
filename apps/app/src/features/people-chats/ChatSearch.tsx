/** The search at the foot of the Chats page: a glass pill the list goes under, that is the field itself. It looks only through what the page holds. */
import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useRef } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, radius, typeScale, useTheme, type ViewStyleProp } from "@/design";
import { RAISED_H } from "@/features/sidechats/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Glass, PressableScale } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import type { TextInputInstance } from "@/ui/rn-refs";

/** The air under the pill, over the window's foot or the keyboard (pt), and the room the list keeps at its end for the pill. */
const UNDER = 12;
export const SEARCH_ROOM = RAISED_H + UNDER * 2;

export function ChatSearch({
  words,
  onChange,
  isInSheet = false,
  column,
}: {
  words: string;
  onChange: (words: string) => void;
  isInSheet?: boolean;
  /** The page's column (nav/frame.ts `usePageColumn`): the pill keeps to it, as the rows over it do. */
  column?: ViewStyleProp;
}) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const field = useRef<TextInputInstance>(null);
  const inside = (
    <>
      <SymbolView name={{ ios: "magnifyingglass", android: "search", web: "search" }} size={17} weight="medium" tintColor={colors.text.tertiary} />
      <TextInput
        ref={field}
        value={words}
        onChangeText={onChange}
        placeholder={t`Search`}
        placeholderTextColor={colors.text.tertiary}
        accessibilityLabel={isInSheet ? t`Search your contacts` : t`Search your chats`}
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        clearButtonMode="never"
        keyboardAppearance={isDark ? "dark" : "light"}
        selectionColor={colors.accent.solid}
        cursorColor={colors.accent.solid}
        maxFontSizeMultiplier={2}
        style={[styles.field, { color: colors.text.primary, ...typeScale.input }, Platform.OS === "web" ? WEB_FIELD : null]}
        testID="chat-search"
      />
      {words === "" ? null : (
        <PressableScale
          onPress={() => {
            onChange("");
            field.current?.focus();
          }}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Clear search`}
          style={styles.clear}
        >
          <SymbolView name={{ ios: "xmark.circle.fill", android: "cancel", web: "cancel" }} size={18} tintColor={colors.text.tertiary} />
        </PressableScale>
      )}
    </>
  );
  // in a sheet it is the app's own search field there (screens/(onboarding)/country.tsx): a well in the sheet, nothing floating
  if (isInSheet) return <View style={[styles.row, styles.well, { backgroundColor: colors.bg.sheetWell }]}>{inside}</View>;
  return (
    <View style={styles.foot} pointerEvents="box-none">
      <EdgeFade edge="bottom" style={StyleSheet.absoluteFill} />
      <View style={[styles.lift, column, { marginBottom: insets.bottom + UNDER, boxShadow: elevation.pill }]}>
        <Glass style={[styles.row, styles.pill]}>{inside}</Glass>
      </View>
    </View>
  );
}

const WEB_FIELD = { outlineStyle: "none" } as object;

const styles = StyleSheet.create({
  foot: { position: "absolute", start: 0, end: 0, bottom: 0, paddingHorizontal: layout.gutter.compact, paddingTop: UNDER * 2 },
  lift: { borderRadius: radius.full },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingEnd: 4 },
  pill: { minHeight: RAISED_H, borderRadius: radius.full, paddingStart: 16 },
  well: { minHeight: layout.hit, borderRadius: radius.row, borderCurve: "continuous", paddingStart: 12 },
  field: { flex: 1, minWidth: 0, paddingVertical: 10 },
  clear: { width: layout.hit, height: layout.hit, alignItems: "center", justifyContent: "center" },
});
