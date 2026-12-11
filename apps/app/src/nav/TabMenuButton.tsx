/**
 * A tab's + when it offers a few things (Mepedia's: add a fact, import memories): the same 44 pt + as TabTitle's, opening a small glass menu
 * under it, each item a symbol and its word. The menu is the side chats' and tasks' (features/sidechats/menu-place, features/chat/MenuRow), so a
 * menu is one thing across the app. Android and web only: iOS draws the same items as a native toolbar menu (./TabStack).
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, type StyleProp, StyleSheet, useWindowDimensions, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, FloatScope, haptic, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, cardPlace, itemHeight } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Glass, PressableScale } from "@/ui";
import { useFontScale } from "../ui/useFontScale";
import type { TabMenu } from "./TabAction";

const WEB = Platform.OS === "web";
// the card grows from the + it hangs from and shrinks back into it, as every glass menu does (features/chat/hold-motion.ts): eased out, and glass is never faded
const MENU_IN = grow();
const MENU_OUT = shrink();

type Frame = { x: number; y: number; width: number; height: number };

export function TabMenuButton({ menu, containerStyle }: { menu: TabMenu; containerStyle?: StyleProp<ViewStyle> }): ReactNode {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const button = useRef<ComponentRef<typeof Pressable>>(null);
  const [at, setAt] = useState<Frame | null>(null);
  const [shown, setShown] = useState(false);
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const close = () => setShown(false);
  // a sticker's card waits while the menu is up
  useHoldCelebrations("menu", shown);
  useEffect(() => announce(shown ? menu.label : null), [shown, menu.label]);
  useFirstItemFocus(shown ? menu.label : null);
  const open = () => {
    const node = button.current as unknown as { measureInWindow?: (done: (x: number, y: number, w: number, h: number) => void) => void } | null;
    const show = (frame: Frame) => {
      setAt(frame);
      setShown(true);
    };
    if (node?.measureInWindow) node.measureInWindow((x, y, width, height) => show({ x, y, width, height }));
    else show({ x: screen.width - 56, y: 120, width: 44, height: 44 });
  };
  // the card hangs from the + and ends at its trailing edge, so it stays inside the page
  const place = at ? cardPlace({ ...at, x: at.x + at.width - CARD_W }, menu.items.length, screen, insets, itemH) : null;
  return (
    <>
      <PressableScale
        ref={button}
        onPress={open}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={menu.label}
        accessibilityHint={menu.hint}
        accessibilityState={{ expanded: shown }}
        containerStyle={containerStyle}
        style={styles.box}
      >
        <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={24} weight="regular" tintColor={colors.text.primary} />
      </PressableScale>
      {shown ? (
        <Modal
          transparent
          visible
          animationType="none"
          onRequestClose={close}
          statusBarTranslucent
          {...(WEB ? ({ "aria-label": menu.label } as object) : null)}
        >
          <FloatScope>
            <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t`Close menu`} accessibilityRole="button" />
            {place ? (
              <Animated.View
                entering={reduced ? undefined : MENU_IN}
                exiting={reduced ? undefined : MENU_OUT}
                accessibilityRole="menu"
                accessibilityLabel={menu.label}
                onAccessibilityEscape={close}
                {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
                style={[
                  styles.menu,
                  { top: place.top, start: place.left, transformOrigin: place.above ? "bottom right" : "top right", boxShadow: elevation.lift } as object,
                ]}
              >
                <Glass style={styles.card}>
                  {menu.items.map((item) => (
                    <MenuRow
                      key={item.key}
                      label={item.label}
                      icon={{ ios: item.icon.ios, android: item.icon.material, web: item.icon.material } as SymbolViewProps["name"]}
                      height={itemH}
                      onPress={() => {
                        haptic("select");
                        close();
                        item.onPress();
                      }}
                    />
                  ))}
                </Glass>
              </Animated.View>
            ) : null}
          </FloatScope>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // TabTitle's own + box: a 44 pt target, the 24 pt glyph centred
  box: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
});
