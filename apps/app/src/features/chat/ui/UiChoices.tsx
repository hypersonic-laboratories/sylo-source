/**
 * A block's choices: `Options` (tiles: places, hotels, gifts, times) and `Buttons` (quick replies). Both lie evenly: tiles fill the row in
 * equal cells, or rows of two, or one line that scrolls sideways (./parts `Tiles`); pills sit on one line at their own widths, in full rows
 * of equal cells, or one line that scrolls (ui/EvenOptions). Both do one thing on a tap (./blocks `tapFor`).
 *
 *   ╭──────────────╮ ╭──────────────╮
 *   │ (C)          │ │ (T)        ↗ │     an option: its letter, its title, its detail; a mark only where the tap goes somewhere
 *   │ Cervejaria   │ │ Taberna da   │
 *   │ Ramiro       │ │ Rua das Flo… │
 *   │ Seafood, loud│ │ Small, petis…│
 *   ╰──────────────╯ ╰──────────────╯
 *   ( Hold easyJet ) ( Other days )            buttons: quiet pills, the block's surface
 *
 * - A tap that sends spends the block (rule 273): the choice sent keeps its place, tinted and checked; every other choice in the block
 *   fades and stops answering, so one block can't send twice. A draft, a page or a link spends nothing.
 * - What a tap names that isn't on this device (an `@Open` to a page not here) is drawn faded and does nothing, and says so.
 * - Never a commitment's look: no ink, no gradient, no red. "Pay" on a button sends only the word.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { EvenOptions, LetterDisc, labelWidth, narrowestWidth, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { useChatMax } from "../useChatColumn";
import { useAnswerCard } from "./answer-card";
import type { Tap } from "./blocks";
import { TILE_RADIUS, Tiles, usePanelStyle } from "./parts";

/** What a choice shows, and its state in its block. */
export type ChoiceState = "open" | "chosen" | "passed" | "unavailable";

export type Choice = { key: string; title: string; detail?: string; tap: Tap; hint?: string };

/** A tile's own width on a line, and its narrowest in a grid (its words wrap inside it). */
const TILE_W = 176;
const TILE_MIN = 148;

const MARK: Partial<Record<Tap["kind"], SymbolViewProps["name"]>> = {
  confirm: { ios: "arrow.up.right", android: "north_east", web: "north_east" },
  navigate: { ios: "chevron.right", android: "chevron_right", web: "chevron_right" },
  draft: { ios: "square.and.pencil", android: "edit", web: "edit" },
};
const CHECK: SymbolViewProps["name"] = { ios: "checkmark", android: "check", web: "check" };

export function UiOptions({ choices, stateOf, onTap }: { choices: readonly Choice[]; stateOf: (c: Choice) => ChoiceState; onTap: (c: Choice) => void }) {
  const fontScale = useFontScale();
  const scale = Math.min(fontScale, 1.6);
  const column = useChatMax();
  return (
    <Tiles min={TILE_MIN * scale} width={TILE_W * scale} overflow="scroll" seed={column}>
      {choices.map((choice) => (
        <OptionTile key={choice.key} choice={choice} state={stateOf(choice)} onPress={() => onTap(choice)} />
      ))}
    </Tiles>
  );
}

function OptionTile({ choice, state, onPress }: { choice: Choice; state: ChoiceState; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // the answer cards' ground: the bubble's grey, glass over a picture or the sky (./answer-card)
  const { card } = useAnswerCard();
  const open = state === "open";
  const chosen = state === "chosen";
  const mark = chosen ? CHECK : MARK[choice.tap.kind];
  return (
    <Animated.View style={[styles.fill, { opacity: state === "passed" || state === "unavailable" ? 0.42 : 1 }, styles.fade]}>
      <PressableScale
        onPress={open ? onPress : undefined}
        disabled={!open}
        haptic={open ? "select" : undefined}
        accessibilityRole="button"
        accessibilityLabel={choice.detail ? t`${{ title: choice.title }}, ${{ detail: choice.detail }}` : choice.title}
        accessibilityHint={choice.hint}
        accessibilityState={{ disabled: !open, selected: chosen }}
        containerStyle={styles.fill}
        style={[...card, styles.tile, chosen ? { backgroundColor: colors.accent.subtle, boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` } : null]}
      >
        <View style={styles.tileHead}>
          <LetterDisc domain={choice.title} size={28} />
          {mark ? <SymbolView name={mark} size={14} weight="semibold" tintColor={chosen ? colors.accent.text : colors.text.tertiary} /> : null}
        </View>
        <Text variant="headline" style={styles.tileTitle}>
          {choice.title}
        </Text>
        {choice.detail ? (
          <Text variant="footnote" color="secondary">
            {choice.detail}
          </Text>
        ) : null}
      </PressableScale>
    </Animated.View>
  );
}

/** A pill's own width: its label at the subheadline's size, and its padding and rim. */
const PILL_CHROME = 34;

export function UiButtons({ choices, stateOf, onTap }: { choices: readonly Choice[]; stateOf: (c: Choice) => ChoiceState; onTap: (c: Choice) => void }) {
  const fontScale = useFontScale();
  const scale = Math.min(fontScale, 2);
  return (
    <EvenOptions
      widths={choices.map((c) =>
        labelWidth(c.title, { size: typeScale["subheadline.strong"].fontSize, scale, chrome: PILL_CHROME + (c.tap.kind === "send" ? 0 : 20) }),
      )}
      narrowest={choices.map((c) => narrowestWidth(c.title, { size: typeScale["subheadline.strong"].fontSize, scale, chrome: PILL_CHROME }))}
      gap={8}
      accessibilityRole="list"
    >
      {(fill) => choices.map((choice) => <Pill key={choice.key} choice={choice} state={stateOf(choice)} fill={fill} onPress={() => onTap(choice)} />)}
    </EvenOptions>
  );
}

function Pill({ choice, state, fill, onPress }: { choice: Choice; state: ChoiceState; fill: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const panel = usePanelStyle();
  const open = state === "open";
  const chosen = state === "chosen";
  const mark = chosen ? CHECK : MARK[choice.tap.kind];
  return (
    <Animated.View style={[fill ? styles.fill : null, { opacity: state === "passed" || state === "unavailable" ? 0.42 : 1 }, styles.fade]}>
      <PressableScale
        onPress={open ? onPress : undefined}
        disabled={!open}
        haptic={open ? "select" : undefined}
        accessibilityRole="button"
        accessibilityLabel={choice.title}
        accessibilityHint={choice.hint}
        accessibilityState={{ disabled: !open, selected: chosen }}
        containerStyle={fill ? styles.fill : null}
        // in a grid the face fills its cell too, so a pill beside one whose label wraps is as tall as it (the row stays even)
        style={[
          panel,
          styles.pill,
          fill ? styles.face : null,
          chosen ? { backgroundColor: colors.accent.subtle, boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` } : null,
        ]}
      >
        <Text variant="subheadline.strong" color={chosen ? "accent" : "primary"} align="center" style={styles.pillLabel}>
          {choice.title}
        </Text>
        {mark ? <SymbolView name={mark} size={13} weight="semibold" tintColor={chosen ? colors.accent.text : colors.text.tertiary} /> : null}
      </PressableScale>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignSelf: "stretch" },
  face: { flex: 1 },
  fade: { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as object,
  tile: { flex: 1, borderRadius: TILE_RADIUS, padding: 14, gap: 6 },
  tileHead: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 4 },
  tileTitle: { letterSpacing: -0.2 },
  pill: {
    minHeight: 40,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  pillLabel: { flexShrink: 1 },
});
