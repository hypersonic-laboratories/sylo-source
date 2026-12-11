/**
 * The avatar picker (Make it yours, Settings → Appearance, Your Sylo): which Sylo you see. For now it offers the six drawn creatures
 * (presence/rig) alone. The plush shape bots (presence/plush, presence/looks.ts) are a second set kept working but not offered
 * (presence/looks.ts `OFFERED`): add "bots" back and the track over the tiles returns. The one you choose shows everywhere it appears: the top of
 * Chat, Your Sylo, Today. It's how it looks, not who it is: its name, memory and your errands stay the same.
 *
 *   [ Animals | Shapes ]           only with more than one set offered
 *   ( 🦔 )  ( 🦊 )  ( 🐰 )        each in its own round window; the chosen one is alive and ringed
 *   Hedgehog Fox    Bunny
 *
 * `row`: the six in one line under another question (Make it yours, under the name), smaller windows, scrolling sideways where the
 * window or the text size leaves no room for all six.
 *
 * The track only shows a set; choosing is a tap on one of its six. It opens on the set of the look you have, when that set is offered.
 * A bot chosen while the bots were offered stays your look until you pick a creature. Until your pod can make you one of your own
 * (the backend), these are the templates.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useId, useState } from "react";
import { Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useTheme } from "@/design";
import { Segmented } from "@/features/settings/Segmented";
import { useLanguageUpdates } from "@/i18n/Provider";
import { BOT_SET, botFrame, characterOf, type LookSet, lookOf, OFFERED, shownSet } from "@/presence/looks";
import { useCreatureArt } from "@/presence/media/art";
import { useRoomFor } from "@/presence/media/FilmedCreature";
import { PlushBot } from "@/presence/plush/PlushBot";
import { SHAPES, type ShapeId } from "@/presence/plush/shapes";
import { Avatar } from "@/presence/rig/Avatar";
import { SPECIES } from "@/presence/rig/species";
import type { Species } from "@/presence/store";
import { useAgentName, useOnboarding } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

const TILE = 76;
const GAP = 12;

/** One line of six: the window's side, and the least and most room a tile's cell takes (a longer name, "Hedgehog" chosen, widens its own). */
const ROW = { tile: 52, wideTile: 64, gap: 2, pad: 4, slack: 8, minCell: 56, maxCell: 62, wideCell: 76 } as const;

export type { LookSet };

const setLabel = (set: LookSet): string => (set === "creatures" ? t`Animals` : t`Shapes`);

/** What each set offers, as tiles: the id the profile names it by, its name, and how to choose it. */
const TILES: Record<LookSet, readonly { id: string; label: string }[]> = {
  creatures: SPECIES.map((sp) => ({ id: sp.id, label: sp.label })),
  bots: BOT_SET.map((id) => ({ id, label: SHAPES[id].label })),
};

/** The chosen avatar's name ("Hedgehog", "Cube"), for a row that says which is on. */
export function avatarLabel(id: string): string {
  return [...TILES.creatures, ...TILES.bots].find((t) => t.id === id)?.label ?? "";
}

export type AvatarPickerProps = {
  /** A caller that shows the set elsewhere holds it (Make it yours); otherwise the picker does. */
  set?: LookSet;
  onSet?: (set: LookSet) => void;
  /** A last tile, "Create your own", for a caller that can make one (Customize, once it can); it's a button, not a look. */
  onCreate?: () => void;
  /** The six in one line: "compact" on a phone, "wide" on a wide window. */
  row?: "compact" | "wide";
  /** What a screen reader calls the group, when the page asks it in its own words. */
  label?: string;
};

export function AvatarPicker({ set: shown, onSet, onCreate, row, label }: AvatarPickerProps = {}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const art = useCreatureArt();
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const chosen = useOnboarding((s) => characterOf(s));
  const hasBot = useOnboarding((s) => s.bot !== null);
  const store = useOnboarding((s) => s.set);
  const name = useAgentName();
  const [own, setOwn] = useState<LookSet>(hasBot ? "bots" : "creatures");
  const lookSet = shownSet(shown ?? own);
  const showSet = (to: LookSet) => (onSet ? onSet(to) : setOwn(to));
  const tiles = TILES[lookSet];
  // a filmed creature fills its round window in its own backdrop: the window paints itself that colour, so no seam shows at the edge
  const filmedRoom = useRoomFor(isDark ? "dark" : "light");
  const room = art === "filmed" && lookSet !== "bots" ? filmedRoom : colors.pod.interior;
  const tile = row === "compact" ? ROW.tile : row === "wide" ? ROW.wideTile : TILE;
  const bot = botFrame(tile);
  // three to a row at every width (3 + 3, never 4 + 2 off-centre on a wide window): a fixed cell, and a
  // grid no wider than three of them. In one line, six share the window's width, and grow with the text into a sideways scroll
  const cell =
    row === "wide"
      ? ROW.wideCell * Math.min(fontScale, 1.3)
      : row === "compact"
        ? Math.min(ROW.maxCell, Math.max(ROW.minCell, (width - ROW.pad * 2 - ROW.gap * 5 - ROW.slack) / 6)) * Math.min(fontScale, 1.3)
        : TILE + 16 * Math.min(fontScale, 1.6);
  // the web: one Tab stop (the chosen one), the arrows move the choice (as Chips, the other radio groups);
  // ids of this picker's own (Your Sylo's panel can hold a second one under Settings → Appearance)
  const uid = useId();
  // a creature clears the bot; a bot keeps the creature under it; either replaces a newer app's look (presence/looks.ts)
  const pick = (id: string) => store(lookOf(id) ?? {});
  const at = tiles.findIndex((t) => t.id === chosen);
  const choose = (i: number) => {
    const t = tiles[(i + tiles.length) % tiles.length];
    if (t.id !== chosen) pick(t.id);
    if (Platform.OS === "web") document.getElementById(`${uid}avatar-${t.id}`)?.focus();
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    choose(at + step);
  };
  const group = (
    <View
      style={row ? styles.line : [styles.grid, { maxWidth: cell * 3 + GAP * 2 + 16 }]}
      accessibilityRole="radiogroup"
      aria-label={label ?? t`${name}’s look`}
      {...({ onKeyDown } as object)}
    >
      {tiles.map((t, i) => {
        const on = t.id === chosen;
        // with nothing in this set chosen, the first is the Tab stop
        const stop = on || (at < 0 && i === 0);
        return (
          <PressableScale
            key={t.id}
            nativeID={`${uid}avatar-${t.id}`}
            onPress={() => pick(t.id)}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={t.label}
            {...(Platform.OS === "web" ? ({ focusable: stop, tabIndex: stop ? 0 : -1 } as object) : null)}
            // in one line a cell is at least its share and as wide as its name needs (the chosen one is bolder)
            style={[styles.cell, row ? { minWidth: cell } : { width: cell }]}
            testID={`look-${t.id}`}
          >
            <View
              style={[
                styles.window,
                { width: tile, height: tile, borderRadius: tile / 2 },
                { backgroundColor: room, boxShadow: on ? `0 0 0 2.5px ${colors.accent.solid}` : `inset 0 0 0 1px ${colors.border.subtle}` },
              ]}
            >
              {/* the chosen one is alive; the others hold still (one moving thing in a row of six) */}
              {lookSet === "bots" ? (
                <View style={[styles.bot, { width: bot.size, height: bot.size, left: bot.left, top: bot.top }]}>
                  <PlushBot shape={t.id as ShapeId} size={bot.size} paused={!on} pokeable={false} />
                </View>
              ) : (
                <Avatar species={t.id as Species} state="idle" size={tile} live={on} framing="round" />
              )}
            </View>
            {/* whole words: from AX sizes the name stops growing where it fits the cell, never cut to "Hedge…" */}
            <Text
              variant="footnote"
              wholeWords
              style={{ color: on ? colors.accent.text : row ? colors.text.secondary : colors.text.primary, fontWeight: on && row ? "600" : undefined }}
              numberOfLines={1}
            >
              {t.label}
            </Text>
          </PressableScale>
        );
      })}
      {onCreate && lookSet === "creatures" ? (
        <PressableScale
          onPress={onCreate}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Create your own`}
          style={[styles.cell, { width: cell }]}
          testID="look-create"
        >
          <View style={[styles.window, { width: tile, height: tile, borderRadius: tile / 2 }, styles.create, { borderColor: colors.border.strong }]}>
            <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={26} weight="regular" tintColor={colors.text.secondary} />
          </View>
          <Text variant="footnote" wholeWords numberOfLines={2} align="center" style={{ color: colors.text.primary }}>
            <Trans>Create your own</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
  return (
    <View style={styles.wrap}>
      {OFFERED.length > 1 ? (
        <Segmented<LookSet>
          id={`${uid}look-set`}
          label={t`Which set`}
          value={lookSet}
          onChange={showSet}
          options={OFFERED.map((value) => ({ value, label: setLabel(value) }))}
        />
      ) : null}
      {row ? (
        // why a sideways scroll: six in one line never wrap 4 + 2; where they don't fit (a narrow phone, large text) the line scrolls, and the next one peeks
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.lineScroll} contentContainerStyle={styles.lineContent}>
          {group}
        </ScrollView>
      ) : (
        group
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", gap: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignSelf: "center", gap: GAP, paddingVertical: 14, paddingHorizontal: 8 },
  cell: { alignItems: "center", gap: 6 },
  window: { width: TILE, height: TILE, borderRadius: TILE / 2, overflow: "hidden" },
  // one line: as wide as the page around it (no gutter), centred when the six fit
  lineScroll: { alignSelf: "stretch", flexGrow: 0 },
  lineContent: { flexGrow: 1, justifyContent: "center", paddingHorizontal: ROW.pad, paddingVertical: 6 },
  line: { flexDirection: "row", gap: ROW.gap },
  bot: { position: "absolute" },
  // a dashed ring: not a look, a way to make one
  create: { alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderStyle: "dashed", backgroundColor: "transparent" },
});
