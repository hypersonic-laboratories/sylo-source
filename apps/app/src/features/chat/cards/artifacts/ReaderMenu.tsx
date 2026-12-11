/**
 * A small glass menu hung from a button: the reader's "…" (Copy, Markdown, PDF, Save to Library, Delete) and its title's list of the chat's
 * documents. It opens below its button (above it near the foot), a tap outside or Escape closes it, and on the web the arrow keys move between
 * its rows. Deleting is the one danger row. The trigger is the caller's, handed `open` and a ref to measure. It grows from the corner it hangs from and
 * shrinks back into it as a tap outside or Escape closes it (features/chat/hold-motion.ts); a row picked closes it at once, then runs.
 *
 *   <ReaderMenu label="More" items={[{ key: "copy", label: "Copy", icon: sym("doc.on.doc", "content_copy"), run }]}>
 *     {({ ref, open, expanded }) => <Button ref={ref} onPress={open} … />}
 *   </ReaderMenu>
 */
import type { SymbolViewProps } from "expo-symbols";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, type View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { announce, FloatScope, haptic, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS, grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, itemHeight } from "@/features/sidechats/menu-place";
import { Backdrop, Glass } from "@/ui";
import { useFontScale } from "../../../../ui/useFontScale";

const WEB = Platform.OS === "web";
const GAP = 6;
const EDGE = 12;

export type MenuItem = { key: string; label: string; icon: SymbolViewProps["name"]; danger?: boolean; run: () => void };

type Trigger = { ref: Ref<View>; open: () => void; expanded: boolean };

export function ReaderMenu({
  label,
  items,
  side = "end",
  width = CARD_W,
  children,
}: {
  label: string;
  items: MenuItem[];
  /** Which edge of the button the card lines up with. */
  side?: "start" | "end";
  width?: number;
  children: (t: Trigger) => ReactNode;
}) {
  const { elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const button = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const open = anchor !== null;
  useFirstItemFocus(open ? label : null);

  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  // dismissed (a tap outside, Escape), the card shrinks back into its corner before the modal goes; a row picked closes it at once
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const gone = () => {
    clearTimeout(closeTimer.current);
    setClosing(false);
    setAnchor(null);
  };
  const close = () => {
    if (closing) return;
    if (reduced) return gone();
    setClosing(true);
    closeTimer.current = setTimeout(gone, ms(CLOSE_MS));
  };
  const press = () => {
    haptic("select");
    button.current?.measureInWindow((x, y, w, h) => {
      setAnchor({ x, y, width: w, height: h });
      announce(label);
    });
  };

  let place: { top: number; left: number; origin: string } | null = null;
  if (anchor) {
    const h = items.length * itemH + CARD_PAD * 2;
    const below = anchor.y + anchor.height + GAP;
    const fitsBelow = below + h <= screen.height - insets.bottom - EDGE;
    const top = fitsBelow ? below : Math.max(insets.top + EDGE, anchor.y - GAP - h);
    const wanted = side === "end" ? anchor.x + anchor.width - width : anchor.x;
    // the corner nearest its button: the card grows out of it (window points are physical, so is the origin)
    const origin = `${fitsBelow ? "top" : "bottom"} ${side === "end" ? "right" : "left"}`;
    place = { top, left: Math.max(EDGE, Math.min(screen.width - width - EDGE, wanted)), origin };
  }

  return (
    <>
      {children({ ref: button, open: press, expanded: open })}
      {open && place ? (
        <Modal transparent visible animationType="none" onRequestClose={close} statusBarTranslucent {...(WEB ? ({ "aria-label": label } as object) : null)}>
          <FloatScope>
            {WEB ? (
              <Backdrop color="transparent" onPress={close} />
            ) : (
              <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} importantForAccessibility="no" />
            )}
            {closing ? null : (
              <Animated.View
                entering={reduced ? undefined : grow()}
                exiting={reduced ? undefined : shrink()}
                accessibilityRole="menu"
                accessibilityLabel={label}
                onAccessibilityEscape={close}
                {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
                style={[styles.menu, { top: place.top, left: place.left, width, boxShadow: elevation.lift, transformOrigin: place.origin } as object]}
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
                        gone();
                        it.run();
                      }}
                    />
                  ))}
                </Glass>
              </Animated.View>
            )}
          </FloatScope>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  menu: { position: "absolute", borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
});
