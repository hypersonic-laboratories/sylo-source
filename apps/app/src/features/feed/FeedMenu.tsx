/**
 * The "…" in a post's reason box, its one action: Delete. The menu is glass, hung from the button, below it or above it
 * near the foot; Escape and a tap outside close it, the arrow keys move between its rows on the web. Delete asks nothing: it is taken back
 * with Undo.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, type View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, duration, FloatScope, haptic, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, itemHeight } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Backdrop, Glass, PressableScale } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { WebHit } from "./WebHit";

const WEB = Platform.OS === "web";
/** Between the button and the card, and the card's least distance from the screen's edge. */
const GAP = 4;
const EDGE = 12;
/** The button is 32 pt; with 6 pt of slop all round it is a 44 pt target. */
const SLOP = { top: 6, bottom: 6, left: 6, right: 6 };
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

export function FeedMenu({ onDelete }: { onDelete: () => void }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const button = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const open = anchor !== null;
  const LABEL = t`Post options`;
  useFirstItemFocus(open ? LABEL : null);

  const items = [{ key: "delete", label: t`Delete`, icon: sym("trash", "delete"), danger: true, run: onDelete }];
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const close = () => setAnchor(null);
  const press = () => {
    haptic("select");
    button.current?.measureInWindow((x, y, width, height) => {
      setAnchor({ x, y, width, height });
      announce(LABEL);
    });
  };

  let place: { top: number; end: number } | null = null;
  if (anchor) {
    const h = items.length * itemH + CARD_PAD * 2;
    const below = anchor.y + anchor.height + GAP;
    const top = below + h <= screen.height - insets.bottom - EDGE ? below : Math.max(insets.top + EDGE, anchor.y - GAP - h);
    const end = Math.max(EDGE, Math.min(screen.width - CARD_W - EDGE, screen.width - (anchor.x + anchor.width)));
    place = { top, end };
  }

  return (
    <>
      <PressableScale
        ref={button}
        onPress={press}
        pressScale="pressSmall"
        accessibilityLabel={LABEL}
        accessibilityState={{ expanded: open }}
        hitSlop={SLOP}
        containerStyle={styles.hit}
        style={styles.button}
      >
        <WebHit slop={SLOP} />
        <SymbolView name={sym("ellipsis", "more_horiz")} size={20} weight="medium" tintColor={colors.text.tertiary} />
      </PressableScale>
      {open && place ? (
        <Modal transparent visible animationType="none" onRequestClose={close} statusBarTranslucent {...(WEB ? ({ "aria-label": LABEL } as object) : null)}>
          <FloatScope>
            {WEB ? (
              <Backdrop color="transparent" onPress={close} />
            ) : (
              <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} importantForAccessibility="no" />
            )}
            <Animated.View
              entering={reduced ? undefined : FadeIn.duration(ms(duration.fast))}
              accessibilityRole="menu"
              accessibilityLabel={LABEL}
              onAccessibilityEscape={close}
              {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
              style={[styles.menu, { top: place.top, end: place.end, boxShadow: elevation.lift } as object]}
            >
              <Glass style={styles.card}>
                {items.map((it) => (
                  <MenuRow
                    key={it.key}
                    label={it.label}
                    icon={it.icon}
                    danger={it.danger}
                    height={itemH}
                    onPress={() => {
                      haptic(it.danger ? "heavy" : "select");
                      close();
                      it.run();
                    }}
                  />
                ))}
              </Glass>
            </Animated.View>
          </FloatScope>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // the 44 pt target is the button and its slop
  hit: { width: 32, height: 32, flexShrink: 0, marginEnd: -8 },
  button: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
});
