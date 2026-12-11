/**
 * An idea's menu, from a press and hold on its card: Let's do it, More like this, Not interested. The screen dims, the card is lit above it where
 * it was, and the menu grows from its edge, below it or, near the bottom, above it: quickly, with no bounce (features/chat/hold-motion.ts). The
 * menu is glass; it speaks its role; Escape and a tap outside close it. The same three acts are in the idea's sheet, so a person who never holds a
 * card can still teach it.
 */

import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, ease, FloatScope, haptic, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS, DIM, DIM_MS, grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, cardPlace, itemHeight } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Backdrop, Glass } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { IDEA_ACTS } from "./acts";
import { type CardAct, type CardFrame, IdeaFace, ROW_PAD } from "./IdeaCard";
import type { Idea } from "./shape";

const WEB = Platform.OS === "web";
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
/** The lit card sits this far in from the page's gutter on each side, so its raised fill has room around the words. */
const LIFT_PAD = 12;

const ICONS: Record<CardAct, SymbolViewProps["name"]> = {
  letsdo: sym("sparkles", "auto_awesome"),
  like: sym("hand.thumbsup", "thumb_up"),
  dismiss: sym("hand.thumbsdown", "thumb_down"),
};
// the one order of the acts (./acts.ts): the thumb up before the thumb down
const items = (): { act: CardAct; label: string; icon: SymbolViewProps["name"] }[] =>
  IDEA_ACTS.map((each) => ({ act: each.name, label: each.label, icon: ICONS[each.name] }));

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function IdeaMenu(props: Parameters<typeof IdeaMenuLayer>[0]) {
  return (
    <FloatScope>
      <IdeaMenuLayer {...props} />
    </FloatScope>
  );
}

function IdeaMenuLayer({
  idea,
  frame,
  now,
  onAct,
  onClose,
}: {
  idea: Idea | null;
  frame: CardFrame | null;
  now: number;
  onAct: (idea: Idea, act: CardAct) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { elevation, isDark, colors } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const ITEMS = items();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const [closing, setClosing] = useState(false);
  const [last, setLast] = useState(idea);
  if (idea && idea !== last) setLast(idea);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(leaving.current ?? undefined), []);
  const ideaTitle = idea?.title ?? "";
  const label = idea && !closing ? t`Options for ${ideaTitle}` : null;
  useEffect(() => announce(label), [label]);
  const optionsName = t`Idea options`;
  useFirstItemFocus(label && optionsName);
  const shown = idea ?? (closing ? last : null);
  // a sticker's celebration never covers the menu
  useHoldCelebrations("menu", shown !== null);
  if (!shown || !frame) return null;
  const shownTitle = shown.title;
  const optionsLabel = t`Options for ${shownTitle}`;
  const close = (then?: () => void) => {
    if (leaving.current) return;
    setClosing(true);
    leaving.current = setTimeout(() => {
      leaving.current = null;
      setClosing(false);
      onClose();
      then?.();
    }, ms(CLOSE_MS));
  };
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const place = cardPlace(frame, ITEMS.length, screen, insets, itemH);
  return (
    <Modal
      transparent
      visible
      animationType="none"
      onRequestClose={() => close()}
      statusBarTranslucent
      {...(WEB ? ({ "aria-label": optionsName } as object) : null)}
    >
      {!closing ? (
        <Animated.View
          entering={FadeIn.duration(ms(DIM_MS))}
          exiting={FadeOut.duration(ms(CLOSE_MS)).easing(ease.out)}
          style={[StyleSheet.absoluteFill, { backgroundColor: isDark ? DIM.dark : DIM.light }]}
          pointerEvents="none"
        />
      ) : null}
      {WEB ? (
        <Backdrop color="transparent" onPress={closing ? undefined : () => close()} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} disabled={closing} accessible={false} importantForAccessibility="no" />
      )}
      {closing ? null : (
        <>
          <Animated.View
            exiting={FadeOut.duration(ms(CLOSE_MS)).easing(ease.out)}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.lifted,
              {
                top: frame.y,
                left: frame.x - LIFT_PAD,
                width: frame.width + LIFT_PAD * 2,
                height: frame.height,
                paddingHorizontal: LIFT_PAD,
                backgroundColor: colors.bg.surfaceRaised,
                boxShadow: elevation.pill,
              },
            ]}
          >
            <IdeaFace idea={shown} now={now} />
          </Animated.View>
          <Animated.View
            entering={reduced ? undefined : grow()}
            exiting={reduced ? undefined : shrink()}
            accessibilityRole="menu"
            accessibilityLabel={optionsLabel}
            onAccessibilityEscape={() => close()}
            {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
            style={[
              styles.menu,
              { top: place.top, start: place.left, transformOrigin: place.above ? "bottom left" : "top left" },
              { boxShadow: elevation.lift } as object,
            ]}
          >
            <Glass style={styles.card}>
              {ITEMS.map((it) => (
                <MenuRow
                  key={it.act}
                  label={it.label}
                  icon={it.icon}
                  height={itemH}
                  onPress={() => {
                    haptic("select");
                    close(() => onAct(shown, it.act));
                  }}
                />
              ))}
            </Glass>
          </Animated.View>
        </>
      )}
      {!WEB && !closing ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Close menu`}
          onPress={() => close()}
          style={[styles.srClose, { bottom: insets.bottom + 12 }]}
        />
      ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  lifted: { position: "absolute", flexDirection: "row", gap: 14, paddingVertical: ROW_PAD, borderRadius: radius.card, borderCurve: "continuous" },
  srClose: { position: "absolute", left: 12, width: 1, height: 1 },
});
