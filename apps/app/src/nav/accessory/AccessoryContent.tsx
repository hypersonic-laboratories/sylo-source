/**
 * AccessoryContent: what sits inside the presence accessory. A pure view of
 * `(view, placement)`; the pill above the bar (AccessoryPill, SyloNav.web) draws it inside our own glass, and the lab
 * shows every state in both placements side by side.
 *
 *   regular: [chip 28] [status line, 15 pt semibold] [≤ 1 trailing control]
 *   inline:  [chip 22] [one or two words]            [Undo only]
 *   (the web beside its sidebar shows it as a status beside the page: AccessoryStatus.web.tsx, regular)
 *
 * - No glass in here: the system or the pill draws it (never glass on glass).
 * - The chip is the hedgehog's mood STILL with its ring (chip tier): the accessory renders
 *   twice at once, so nothing in it may own a clip player or a timer of its own. Its size follows the
 *   placement only: larger text never shrinks the hedgehog.
 * - Status swaps follow StatusLine (≥ 2 s hold, 150/50/8 pt); the working line
 *   shimmers (the one ambient loop on these tabs); everything is static under Reduce Motion. Only the
 *   visible regular copy announces a change (the Chat header speaks while Chat is on screen).
 * - A hidden copy (`hidden`: the pill on Chat, the inline twin) rests: it sits outside every tab, so the screen's focus never
 *   stops its loops, and the working ring spun on at the frame rate under opacity 0 (about half a core on an Android phone).
 * - iOS: inks are UIKit's dynamic label colours (PlatformColor), so they adapt per trait at the glass
 *   (a dark photo under light glass, Increase Contrast, the iOS 27 transparency slider) the way the
 *   bar's own labels do; the press is a label highlight, not a shrink, because the system capsule
 *   around us doesn't shrink. Android/web: theme tokens, and a .98 press (their pill owns its glass).
 * - One accessibility element: the presence label + what a tap does. The Undo control is its own
 *   button, and the window drains on a 1 pt tertiary hairline (1 Hz steps under Reduce Motion).
 * - Text caps at 1.3× (the bar itself doesn't scale; the Large Content Viewer can't reach RN content),
 *   and at accessibility sizes the regular placement shows the inline one-liner.
 *
 * Composition: Row(PressableScale | iOS Pressable, a11y) > Chip · StatusLine · Trailing(Undo | chevron)
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, use, useEffect } from "react";
import { type ColorValue, DynamicColorIOS, Platform, PlatformColor, Pressable, type PressableProps, StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { colors as palette, ScreenGate, useReducedMotion, useTheme, type ViewStyleProp } from "@/design";
import { StatusLine } from "@/fx";
import { useLanguageUpdates } from "@/i18n/updates";
import { SyloPresence } from "@/presence";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { type AccessoryView, pressAccessory, type UndoOffer, useShell } from "./store";

export type AccessoryPlacement = "regular" | "inline";

const CHIP = { regular: 28, inline: 22 } as const;
/** Above this text scale the regular capsule shows the inline one-liner (it can't grow taller). */
const AX_SWITCH = 1.35;
/** Dynamic Type cap inside the capsule (its height is the system's, so text can't grow past it). */
const TEXT_CAP = 1.3;
const IOS = Platform.OS === "ios";

/**
 * iOS inks: UIKit resolves these per trait AT the glass, so they follow it when it goes dark over a
 * photo, under Increase Contrast and the iOS 27 slider. The Undo link keeps the bar's own tint
 * (accent.text, a step deeper or lighter under Increase Contrast).
 */
const IOS_INK = IOS
  ? {
      primary: PlatformColor("label"),
      secondary: PlatformColor("secondaryLabel"),
      tertiary: PlatformColor("tertiaryLabel"),
      link: DynamicColorIOS({
        light: palette.light.accent.text,
        dark: palette.dark.accent.text,
        highContrastLight: "#154C7E",
        highContrastDark: "#A9D3F5",
      }),
    }
  : null;

function useInk(): { primary: ColorValue; secondary: ColorValue; tertiary: ColorValue; link: ColorValue } {
  const { colors } = useTheme();
  return IOS_INK ?? { primary: colors.text.primary, secondary: colors.text.secondary, tertiary: colors.text.tertiary, link: colors.text.link };
}

const labelWithHint = (label: string, hint: string) => t`${label}. ${hint}`;
const undoesWhat = (what: string) => t`Undoes: ${what}`;

export function AccessoryContent({ view, placement, hidden = false }: { view: AccessoryView; placement: AccessoryPlacement; hidden?: boolean }) {
  const fontScale = useFontScale();
  const ink = useInk();
  const compact = placement !== "regular" || fontScale > AX_SWITCH;
  const working = view.kind === "working";
  // a hidden copy plays nothing: the ring's spin and the shimmer read the screen as not focused
  const shown = use(ScreenGate) && !hidden;

  return (
    <ScreenGate value={shown}>
      <Row
        onPress={() => pressAccessory(view)}
        // the Undo line is a label; only its control acts (and stays separately focusable)
        disabled={view.kind === "undo"}
        accessible={view.kind !== "undo"}
        accessibilityRole={view.kind === "undo" ? "none" : "button"}
        // web drops accessibilityHint, so what a tap does joins the label there
        accessibilityLabel={Platform.OS === "web" && view.a11yHint ? labelWithHint(view.a11yLabel, view.a11yHint) : view.a11yLabel}
        accessibilityHint={view.a11yHint || undefined}
        style={[styles.row, placement === "inline" ? styles.rowInline : styles.rowRegular]}
      >
        {/* aria-hidden too: react-native-web ignores accessibilityElementsHidden */}
        <View style={styles.chip} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
          {/* stills only, no glow: two copies render at once and the capsule is too small for a halo */}
          <SyloPresence size={CHIP[placement]} mood={view.mood} live={false} glow={false} />
        </View>
        <StatusLine
          text={compact ? view.short : view.line}
          variant="subheadline.strong"
          // why primary even while working: page text under the glass read as part of a muted line;
          // the shimmer alone carries "in progress"
          color="primary"
          ink={ink.primary}
          // the inline copy is hidden while the bar never minimises; only the visible copy runs the loop
          shimmer={working && placement === "regular"}
          // one voice: only the visible regular copy speaks (the inline twin and a hidden pill stay quiet)
          announce={placement === "regular" && !hidden}
          align="start"
          maxFontSizeMultiplier={TEXT_CAP}
          style={styles.status}
        />
        {view.trailing === "undo" && view.undo ? <UndoControl offer={view.undo} /> : null}
        {view.trailing === "chevron" && !compact ? <Chevron /> : null}
      </Row>
    </ScreenGate>
  );
}

type RowProps = {
  onPress: () => void;
  disabled: boolean;
  accessible: boolean;
  accessibilityRole: "none" | "button";
  accessibilityLabel: string;
  accessibilityHint?: string;
  style: ViewStyleProp;
  children: ReactNode;
};

/**
 * The tappable row. iOS: the content dims like a UIKit label highlight and never shrinks (the system
 * glass capsule around it keeps its size, so a shrink reads as content slipping inside a fixed shell).
 * Android/web: .98 (pressLarge: the capsule spans the screen; their pill is our own glass).
 */
function Row({ style, children, ...rest }: RowProps) {
  if (IOS)
    return (
      <Pressable
        {...rest}
        hitSlop={8}
        style={(({ pressed }) => [styles.fill1, style, pressed && !rest.disabled ? styles.highlighted : null]) as PressableProps["style"]}
      >
        {children}
      </Pressable>
    );
  return (
    // web: SyloNav's pill (and the peeking Ask's status) draws the focus ring in the pill's shape; ours would be
    // a second, square ring around this row
    <PressableScale {...rest} pressScale="pressLarge" focusRing={false} containerStyle={styles.fill1} style={style}>
      {children}
    </PressableScale>
  );
}

function Chevron() {
  const ink = useInk();
  return (
    <View style={styles.chevron} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <SymbolView name={{ ios: "chevron.forward", android: "chevron_right", web: "chevron_right" }} size={13} weight="semibold" tintColor={ink.tertiary} />
    </View>
  );
}

/**
 * "Undo" + the window draining on a 1 pt tertiary hairline, set well below the word so it reads as a
 * timer, not a link underline (both copies read one offer).
 */
function UndoControl({ offer }: { offer: UndoOffer }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const ink = useInk();
  const reduced = useReducedMotion();
  const left = useSharedValue(1);

  useEffect(() => {
    const remaining = Math.max(0, offer.ms - (Date.now() - offer.startedAt));
    left.set(remaining / offer.ms);
    // why linear: it's a timer, not a motion; under Reduce Motion it ticks once a second instead of gliding
    const seconds = Math.max(1, Math.ceil(remaining / 1000));
    left.set(withTiming(0, { duration: remaining, easing: reduced ? Easing.steps(seconds, true) : Easing.linear }));
    return () => cancelAnimation(left);
  }, [offer, reduced, left]);

  const bar = useAnimatedStyle(() => ({ transform: [{ scaleX: left.get() }] }));

  return (
    <PressableScale
      onPress={() => useShell.getState().undoNow()}
      accessibilityLabel={t`Undo`}
      accessibilityHint={undoesWhat(offer.label)}
      pressScale="pressSmall"
      // web: inside SyloNav's pill, whose CSS rings the focused control (see Row)
      focusRing={false}
      containerStyle={styles.undoHit}
      style={styles.undo}
    >
      <Text variant="subheadline.strong" maxFontSizeMultiplier={TEXT_CAP} style={{ color: ink.link }}>
        <Trans>Undo</Trans>
      </Text>
      <View style={[styles.track, { backgroundColor: colors.border.subtle }]}>
        {/* an absolute, childless fill: the one layout-free way to drain a line (transform only) */}
        <Animated.View style={[styles.fill, { backgroundColor: ink.tertiary }, bar]} />
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill1: { flex: 1, alignSelf: "stretch" },
  // a UIKit-style label highlight (iOS): the content dims while held, the glass stays the glass
  highlighted: { opacity: 0.55 },
  row: { flex: 1, flexDirection: "row", alignItems: "center" },
  // why 10 leading: the chip's ring sits optically centred in the capsule's round end
  rowRegular: { paddingStart: 10, paddingEnd: 8, gap: 10 },
  rowInline: { paddingStart: 8, paddingEnd: 10, gap: 8 },
  chip: { flexShrink: 0 },
  status: { flex: 1, minWidth: 0, overflow: "hidden" },
  chevron: { width: 28, height: 44, alignItems: "center", justifyContent: "center" },
  undoHit: { flexShrink: 0 },
  undo: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  // why 5 from the bottom and 1 tall: far enough under the word (and thin enough) to read as a timer
  track: { position: "absolute", bottom: 5, start: 10, end: 10, height: 1, borderRadius: 0.5, overflow: "hidden" },
  fill: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, transformOrigin: "left" },
});
