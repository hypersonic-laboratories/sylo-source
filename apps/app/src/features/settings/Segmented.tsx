/**
 * Segmented: one of a few choices on a track. Two looks, one control:
 *
 * - Glyphs (the founder's reference: Appearance's Mode, sun · moon · display). Each segment says its choice in words to assistive tech and,
 *   on the web, as a tooltip; the row beside it says the chosen one in words too (never a glyph alone).
 * - Words, when no option has a glyph (Computer use: Allow · Ask · Deny).
 *
 *   <Segmented id="settings-mode" label="Mode" value={pref} onChange={set} options={[{ value: 'light', label: 'Light', icon }, …]} />
 *   <Segmented id="notes-change" label="Click, type and change" value={v} onChange={ask} options={[{ value: 'allow', label: 'Allow' }, …]} tentative />
 *
 * - A radio group: on the web only the chosen segment is in the Tab order, and the arrows move the
 *   choice (roving focus); Enter and Space choose the focused one.
 * - The glyphs' thumb doesn't slide: a choice applies at once, the theme changes under it, and a travelling
 *   thumb would animate during the theme flip (transitions are suppressed during theme flips).
 * - The words' thumb settles on the choice in 150 ms (`out`), and back the same way when the choice doesn't hold; it jumps under Reduce Motion.
 * - `tentative`: the choice is asked for, not yet in effect. Its thumb is an outline, so the track never shows as set what isn't.
 * - `disabled`: the track is as it was, and takes no press or key.
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, haptic, layout, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";
import { slopToReach } from "../../ui/hit-area";
import { useFontScale } from "../../ui/useFontScale";

export type Segment<T extends string> = { value: T; label: string; icon?: SymbolViewProps["name"] };

/** The track's inset around the thumbs; a thumb's corner nests in the track's. */
const PAD = 3;
const GAP = 2;
const SEG = { width: 40, height: 30 } as const;
/** A word's segment: every one the same width, so the thumb travels in whole steps. */
const WORD_WIDTH = 60;
/** Words grow with the text size, to a point: past it the row stacks and the track would outgrow a narrow window. */
const WORD_SCALE_MAX = 1.5;
const WEB = Platform.OS === "web";

/**
 * The web ignores `hitSlop`, so there a segment's press box is its face, 30 pt tall: it is padded to the app's 44 above and below, and a margin
 * as deep takes the room back, so the track is drawn and laid out as before (Button's `iconReach`). The faces are 40 pt wide or more already.
 */
function webReach(height: number) {
  const reach = slopToReach(height, layout.hit);
  return { paddingVertical: reach, marginVertical: -reach };
}

export function Segmented<T extends string>({
  id,
  label,
  options,
  value,
  onChange,
  tentative = false,
  disabled = false,
}: {
  id: string;
  label: string;
  options: readonly Segment<T>[];
  value: T;
  onChange: (v: T) => void;
  tentative?: boolean;
  disabled?: boolean;
}) {
  const { colors, isDark, elevation } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const words = options.every((o) => !o.icon);
  const scale = Math.min(Math.max(fontScale, 1), WORD_SCALE_MAX);
  const width = words ? Math.round(WORD_WIDTH * scale) : SEG.width;
  const height = words ? Math.max(SEG.height, Math.round(typeScale.subheadline.lineHeight * scale) + 8) : SEG.height;
  const at = options.findIndex((o) => o.value === value);
  const choose = (i: number) => {
    if (disabled) return;
    const o = options[(i + options.length) % options.length];
    if (o.value === value) return;
    haptic("select");
    onChange(o.value);
    if (Platform.OS === "web") document.getElementById(`${id}-${o.value}`)?.focus();
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    choose(at + step);
  };
  const thumb = tentative
    ? { borderWidth: 1.5, borderStyle: "dashed" as const, borderColor: colors.border.strong }
    : {
        backgroundColor: isDark ? colors.bg.muted : colors.bg.surface,
        boxShadow: isDark ? `inset 0 0 0 1px ${colors.border.subtle}` : elevation.thumb,
      };
  return (
    <View
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      {...({ onKeyDown } as object)}
      style={[styles.track, { backgroundColor: colors.bg.sunken }]}
    >
      {words && at >= 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            { width, height, transform: [{ translateX: at * (width + GAP) }] },
            { transitionProperty: "transform", transitionDuration: reduced ? 0 : duration.quick, transitionTimingFunction: cssEase.out },
            thumb,
          ]}
        />
      ) : null}
      {options.map((o) => {
        const on = o.value === value;
        return (
          <PressableScale
            key={o.value}
            nativeID={`${id}-${o.value}`}
            onPress={() => choose(options.indexOf(o))}
            disabled={disabled}
            pressScale="pressSmall"
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on && !tentative, disabled }}
            aria-checked={on && !tentative}
            {...(WEB ? ({ focusable: on, tabIndex: on ? 0 : -1, title: words ? undefined : o.label } as object) : null)}
            containerStyle={WEB ? webReach(height) : undefined}
            style={[styles.seg, { width, height }, on && !words && thumb]}
          >
            {o.icon ? (
              <SymbolView name={o.icon} size={18} weight="medium" tintColor={on ? colors.text.primary : colors.text.secondary} />
            ) : (
              <Text
                variant="subheadline"
                maxFontSizeMultiplier={WORD_SCALE_MAX}
                numberOfLines={1}
                style={{ color: on ? colors.text.primary : colors.text.secondary }}
              >
                {o.label}
              </Text>
            )}
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", padding: PAD, borderRadius: radius.full, gap: GAP },
  seg: { borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  thumb: { position: "absolute", left: PAD, top: PAD, borderRadius: radius.full },
});
