/**
 * BarMenu: the small menu a long press (or a right click, or the keyboard's menu key) on a bar icon opens: Pin or Unpin, and Close for the slot's app. The
 * same glass card as every menu in the app (the + menu's, a side chat's: features/sidechats/menu-place, features/chat/MenuRow), hung over the icon.
 *
 *   <BarMenu anchor={frame} label="Remote" items={[{ key: "pin", label: "Pin Remote", icon, onPress }]} onClose={…} />
 */

import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";
import { Fragment, useEffect } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, FloatScope, haptic, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { BESIDE_W, besidePlace, CARD_PAD, CARD_W, cardPlace, DIVIDER_H, itemHeight, type RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Glass } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { useSystemInsets } from "./gesture-inset";

const WEB = Platform.OS === "web";
// the card grows from the icon it hangs over and shrinks back into it, as every glass menu does (features/chat/hold-motion.ts): eased out, and glass is never faded
const MENU_IN = grow();
const MENU_OUT = shrink();

/** `shortcut`: its keys, said at the row's end (a fine pointer's menu). `divider`: a hairline above it, starting a group of its own. */
export type BarMenuItem = {
  key: string;
  label: string;
  icon: SymbolViewProps["name"];
  danger?: boolean;
  shortcut?: string;
  divider?: boolean;
  onPress: () => void;
};

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function BarMenu(props: Parameters<typeof BarMenuLayer>[0]) {
  return (
    <FloatScope>
      <BarMenuLayer {...props} />
    </FloatScope>
  );
}

/**
 * `beside`: the card opens past the anchor's far side, its bottom on the anchor's bottom (a button at the window's edge: the rail's menu), and
 * grows from that corner; otherwise it hangs centred over or under the anchor.
 */
function BarMenuLayer({
  anchor,
  label,
  items,
  onClose,
  beside = false,
}: {
  anchor: RowFrame;
  label: string;
  items: readonly BarMenuItem[];
  onClose: () => void;
  beside?: boolean;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const insets = useSystemInsets();
  const fontScale = useFontScale();
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  // a sticker's card waits while the menu is up
  useHoldCelebrations("menu", true);
  useEffect(() => announce(label), [label]);
  useFirstItemFocus(label);
  const rtl = WEB && typeof document !== "undefined" && document.documentElement.dir === "rtl";
  const cardH = items.length * itemH + items.filter((item) => item.divider).length * DIVIDER_H + CARD_PAD * 2;
  // centred over the icon, kept inside the page by cardPlace; above it, where the bar leaves no room below. Beside: past the button, rising from its bottom
  const place = beside
    ? { ...besidePlace(anchor, cardH, screen, insets, rtl), above: true }
    : cardPlace({ ...anchor, x: anchor.x + anchor.width / 2 - CARD_W / 2 }, items.length, screen, insets, itemH);
  // it grows from the icon's middle, which is the card's own middle unless the screen's edge held the card in (whole percents: a native origin reads no decimals);
  // beside, from the corner nearest the button
  const from = beside ? (rtl ? 100 : 0) : Math.round(Math.min(100, Math.max(0, ((anchor.x + anchor.width / 2 - place.left) / CARD_W) * 100)));
  const origin = `${from}% ${place.above ? "bottom" : "top"}`;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent {...(WEB ? ({ "aria-label": label } as object) : null)}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={t`Close menu`} accessibilityRole="button" />
      <Animated.View
        entering={reduced ? undefined : MENU_IN}
        exiting={reduced ? undefined : MENU_OUT}
        accessibilityRole="menu"
        accessibilityLabel={label}
        onAccessibilityEscape={onClose}
        {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
        style={[
          styles.menu,
          { top: place.top, start: place.left, width: beside ? BESIDE_W : CARD_W, transformOrigin: origin, boxShadow: elevation.lift } as object,
        ]}
      >
        <Glass style={styles.card}>
          {items.map((item) => (
            <Fragment key={item.key}>
              {item.divider ? <View style={[styles.divider, { backgroundColor: colors.separator }]} /> : null}
              <MenuRow
                label={item.label}
                icon={item.icon}
                danger={item.danger}
                shortcut={item.shortcut}
                height={itemH}
                onPress={() => {
                  haptic("select");
                  onClose();
                  item.onPress();
                }}
              />
            </Fragment>
          ))}
        </Glass>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  // DIVIDER_H in all: a hairline with 6 above and below, inset as the rows' lit corners are
  divider: { height: 1, marginVertical: (DIVIDER_H - 1) / 2, marginHorizontal: 18 },
});
