/**
 * The small glass menu of a chat, from its row in the list (held) or from the ⋯ over it: mute it, take it off the list, the person's page. The same card,
 * rows and motion as every menu of the app (features/chat/MenuRow, hold-motion); it grows from where it was asked for, and a held row is lit where
 * it stands.
 */
import { t } from "@lingui/core/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { announce, FloatScope, haptic, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS, DIM, DIM_MS, grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, cardPlace, itemHeight, type RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Glass, Text } from "@/ui";
import { useFontScale } from "@/ui/useFontScale";
import type { ChatMenuItem } from "./chat-acts";

const WEB = Platform.OS === "web";

export function ChatMenu({
  label,
  at,
  lifted,
  items,
  note,
  onClose,
}: {
  /** What a screen reader hears as it opens: whose chat it is for. */
  label: string;
  /** Where it was asked for, on the screen. */
  at: RowFrame;
  /** The held row, lit where it is over a dimmed page; none from a button, whose menu ends where the button does. */
  lifted?: ReactNode;
  items: readonly ChatMenuItem[];
  /** A quiet line under the items: where something this device doesn't offer is done (a browser's Block). */
  note?: string;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const height = itemHeight(useFontScale(), typeScale.body.lineHeight);
  const [isClosing, setClosing] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  useHoldCelebrations("menu", true);
  useEffect(() => announce(label, Platform.OS === "android" ? { shownIn: "live-region" } : {}), [label]);
  useFirstItemFocus(label);
  // the menu goes back into where it came from, and the act runs once it has
  const close = (then?: () => void) => {
    if (leaving.current !== undefined) return;
    setClosing(true);
    leaving.current = setTimeout(() => {
      onClose();
      then?.();
    }, ms(CLOSE_MS));
  };
  const isFromRow = lifted !== undefined;
  // a note takes about a row's room, for where the card fits
  const place = cardPlace(isFromRow ? at : { ...at, x: at.x + at.width - CARD_W }, items.length + (note === undefined ? 0 : 1), screen, insets, height);
  return (
    <Modal transparent visible animationType="none" onRequestClose={() => close()} statusBarTranslucent {...(WEB ? ({ "aria-label": label } as object) : null)}>
      <FloatScope>
        {isFromRow && !isClosing ? (
          <Animated.View
            entering={FadeIn.duration(ms(DIM_MS))}
            exiting={FadeOut.duration(ms(CLOSE_MS))}
            style={[StyleSheet.absoluteFill, { backgroundColor: isDark ? DIM.dark : DIM.light }]}
            pointerEvents="none"
          />
        ) : null}
        <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} accessibilityLabel={t`Close menu`} accessibilityRole="button" />
        {isFromRow && !isClosing ? (
          <Animated.View
            entering={FadeIn.duration(ms(DIM_MS))}
            exiting={FadeOut.duration(ms(CLOSE_MS))}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
            style={[
              styles.lifted,
              {
                top: at.y,
                left: at.x + LIFT_IN,
                width: at.width - 2 * LIFT_IN,
                height: at.height,
                backgroundColor: colors.bg.canvas,
                boxShadow: elevation.lift,
              },
            ]}
          >
            <View style={[styles.row, { width: at.width }]}>{lifted}</View>
          </Animated.View>
        ) : null}
        {isClosing ? null : (
          <Animated.View
            entering={reduced ? undefined : grow()}
            exiting={reduced ? undefined : shrink()}
            accessibilityRole="menu"
            accessibilityLabel={label}
            onAccessibilityEscape={() => close()}
            {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
            style={
              [
                styles.menu,
                {
                  top: place.top,
                  left: place.left,
                  transformOrigin: `${place.above ? "bottom" : "top"} ${isFromRow ? "left" : "right"}`,
                  boxShadow: elevation.lift,
                },
              ] as object
            }
          >
            <Glass style={styles.card}>
              {items.map((item) => (
                <MenuRow
                  key={item.key}
                  label={item.label}
                  icon={item.icon}
                  height={height}
                  onPress={() => {
                    haptic("select");
                    close(item.run);
                  }}
                />
              ))}
              {note === undefined ? null : (
                <Text variant="footnote" color="secondary" style={styles.note} testID="menu-note">
                  {note}
                </Text>
              )}
            </Glass>
          </Animated.View>
        )}
      </FloatScope>
    </Modal>
  );
}

/** How far a lit row stands in from the page's sides (pt), so it reads as a thing picked up and not a band across the page. */
const LIFT_IN = 6;

const styles = StyleSheet.create({
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  lifted: { position: "absolute", borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  // the lit box stands at the row's window place, a physical left (measureInWindow), so the row goes back by the same physical side, in right-to-left too
  row: { marginLeft: -LIFT_IN },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  // its words start where a row's do: the row's 6 in from the card, and its own 12 (features/chat/MenuRow)
  note: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 4 },
});
