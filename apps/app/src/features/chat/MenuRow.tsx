/**
 * A row of a glass hold menu (a message's, a side chat's): its symbol and its word, pressed as a system menu's row is. On the web a
 * pointer over a row lights it, the keyboard ring sits inside it, and the menu's arrow keys move between its rows (`menuKeys`).
 *
 *   <View accessibilityRole="menu" {...({ onKeyDown: menuKeys } as object)}>
 *     <MenuRow label="Copy" icon={…} height={ITEM_H} onPress={…} />
 *   </View>
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { FINE_POINTER, PressableScale, Text } from "@/ui";

import { menuStep } from "./menu-keys";

const WEB = Platform.OS === "web";
/** The keyboard ring inside the row: drawn 2 pt outside, it spilled past the glass card. Inline, as a class loses to PressableScale's rule. */
const INSET_RING = WEB ? ({ outlineOffset: -3 } as object) : null;

export function MenuRow({
  label,
  icon,
  danger,
  height,
  shortcut,
  onPress,
}: {
  label: string;
  icon: SymbolViewProps["name"];
  danger?: boolean;
  /** The letter that picks it while the menu is open, shown at the row's end (a fine pointer's menu: the web and the desktop window). */
  shortcut?: string | undefined;
  /** The row's least height; it grows with the text size. */
  height: number;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const [hovered, setHovered] = useState(false);
  const ink = danger ? colors.status.dangerText : colors.text.primary;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      style={[styles.item, { minHeight: height }, INSET_RING, hovered && { backgroundColor: colors.border.subtle }]}
    >
      <View style={styles.icon}>
        <SymbolView name={icon} size={20} weight="regular" tintColor={ink} />
      </View>
      <Text variant="body" numberOfLines={1} maxFontSizeMultiplier={2} style={[{ color: ink }, shortcut ? styles.grow : null]}>
        {label}
      </Text>
      {shortcut ? (
        <Text variant="footnote" color="tertiary" accessibilityElementsHidden importantForAccessibility="no" style={styles.key}>
          {shortcut}
        </Text>
      ) : null}
    </PressableScale>
  );
}

/** The web: a role=menu's onKeyDown. The arrows move between its items and wrap, Home and End go to the ends; other keys pass. */
export function menuKeys(e: { key: string; currentTarget: unknown; preventDefault: () => void }) {
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const to = menuStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (to === null) return;
  e.preventDefault();
  items[to]?.focus();
}

/**
 * The web: focus starts on the first item of the menu in the Modal named `dialog` (null: none open). React Native Web's Modal moves
 * focus in as it opens, but a menu growing in is hidden until its animation starts, so the Modal's own box took it.
 */
export function useFirstItemFocus(dialog: string | null) {
  useEffect(() => {
    if (!WEB || !dialog) return;
    let frame = 0;
    let frames = 0;
    const settle = () => {
      const first = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${dialog}"] [role="menuitem"]`);
      if (first && getComputedStyle(first).visibility !== "hidden") {
        if (!document.activeElement?.closest('[role="menu"]')) first.focus();
        return;
      }
      if (++frames < 30) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [dialog]);
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  key: { marginStart: 16, fontVariant: ["tabular-nums"] },
  // the label stays 18 in from the card's edge; the 6 either side is where a lit row's corners show
  item: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 6, paddingHorizontal: 12, borderRadius: radius.tile },
  icon: { width: 24, alignItems: "center" },
});
