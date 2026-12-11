/**
 * The Drive's folders as they are drawn: a tile whose face shows the first four things inside (the grid), a row (the list), the selection's check, the phone's
 * path under the title and the wide web's path bar. A folder opens on a tap; in select mode a tap toggles it. Every folder on the wide web is also a place a drag
 * can land (the ring and its tag), found by its element id (`lib-<id>`, `drop-<id>` for a crumb or a sidebar row) by ./use-drive-drag.ts.
 */

import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { type GestureResponderEvent, type StyleProp, StyleSheet, type TextStyle, View } from "react-native";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { type Crumb, crumbs, fitCrumbs } from "./drive-nav";
import type { DriveFolder, DriveTree } from "./drive-tree";
import { Face, faceCorner } from "./Face";
import { TILE_PAD } from "./Tile";
import type { LibraryItem } from "./types";
import { when } from "./words";

export const DROP_PREFIX = "drop-";

/** One symbol, in its SF name on iOS and its Material name elsewhere. */
export function Glyph({
  ios,
  web,
  size,
  tint,
  weight = "medium",
}: {
  ios: string;
  web: string;
  size: number;
  tint: string;
  weight?: "regular" | "medium" | "semibold";
}) {
  return <SymbolView name={{ ios: ios as never, android: web as never, web: web as never }} size={size} weight={weight} tintColor={tint} />;
}

/** Where a drag is hovering and whether it may land: the ring while it may, the words while it may not. */
export type DropState = { id: string | null; ok: boolean; n: number; words?: string } | null;

export const dropHere = (drop: DropState, id: string | null): DropState => (drop !== null && drop.id === id ? drop : null);

const dropWords = (drop: NonNullable<DropState>) =>
  drop.ok ? plural(drop.n, { one: "Move # item here", other: "Move # items here" }) : (drop.words ?? t`Can’t go there`);

const folderLabel = (name: string, words: string) => t`${name}, folder, ${words}`;
const hereLabel = (label: string) => t`${label}, here`;

// ───────────────────────────────────────────────────────────────────────────── selection

/** A selection's check, over a tile's or a row's face corner. */
export function Pick({ on, selecting, children, inset = TILE_PAD + 8 }: { on: boolean; selecting: boolean; children: ReactNode; inset?: number }) {
  const { colors } = useTheme();
  return (
    <View>
      {children}
      {selecting ? (
        <View
          pointerEvents="none"
          aria-hidden
          style={[
            styles.check,
            { top: inset, left: inset },
            on ? { backgroundColor: colors.accent.solid } : { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1.5px ${colors.border.strong}` },
          ]}
        >
          {on ? <Glyph ios="checkmark" web="check" size={14} tint={colors.text.inverse} weight="semibold" /> : null}
        </View>
      ) : null}
    </View>
  );
}

function DropTag({ drop }: { drop: NonNullable<DropState> }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View pointerEvents="none" style={[styles.dropTag, { backgroundColor: drop.ok ? colors.accent.solid : colors.bg.inverse }]}>
      <Text variant="caption.strong" style={{ color: colors.text.inverse }}>
        {dropWords(drop)}
      </Text>
    </View>
  );
}

// ───────────────────────────────────────────────────────────────────────────── the grid's folder

/** A folder as a tile: its face draws the newest four things inside, so it reads as what is in it and not as a bare icon. */
export function FolderTile({
  folder,
  faces,
  words,
  size,
  now,
  onPress,
  onLongPress,
  selected = false,
  drop = null,
  nativeID,
  option = false,
  focusable,
}: {
  folder: DriveFolder;
  faces: readonly LibraryItem[];
  words: string;
  size: number;
  now: number;
  onPress: (e: GestureResponderEvent) => void;
  onLongPress?: () => void;
  selected?: boolean;
  drop?: DropState;
  nativeID?: string;
  option?: boolean;
  focusable?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const inner = size - TILE_PAD * 2;
  const pad = Math.round(inner * 0.08);
  const cell = Math.floor((inner - pad * 2 - 6) / 2);
  const over = drop?.ok === true;
  const ring = over ? `0 0 0 3px ${colors.accent.solid}` : selected ? `0 0 0 2px ${colors.accent.solid}` : undefined;
  return (
    <PressableScale
      nativeID={nativeID}
      onPress={onPress}
      onLongPress={onLongPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      role={option ? "option" : undefined}
      accessibilityLabel={folderLabel(folder.name, words)}
      accessibilityHint={option ? t`Selects it. Double click or Enter opens it` : t`Opens it`}
      accessibilityState={{ selected }}
      focusable={focusable}
      tabIndex={focusable === false ? -1 : undefined}
      containerStyle={{ width: size }}
      style={[styles.tile, { borderRadius: faceCorner(size) + TILE_PAD }, (selected || over) && { backgroundColor: colors.accent.subtle }]}
    >
      <View
        style={[
          styles.face,
          {
            width: inner,
            height: inner,
            borderRadius: faceCorner(inner),
            backgroundColor: colors.accent.subtle,
            padding: pad,
            boxShadow: ring ?? `inset 0 0 0 1px ${colors.accent.border}`,
          },
        ]}
      >
        {faces.map((i) => (
          <Face key={i.id} item={i} size={cell} now={now} />
        ))}
        {faces.length === 0 ? (
          <View style={styles.centre}>
            <Glyph ios="folder" web="folder" size={Math.round(inner * 0.3)} tint={colors.accent.text} weight="regular" />
          </View>
        ) : null}
      </View>
      {drop ? <DropTag drop={drop} /> : null}
      <View style={styles.words}>
        <View style={styles.nameLine}>
          <Glyph ios="folder" web="folder" size={15} tint={colors.accent.text} />
          <Text variant="subheadline.strong" numberOfLines={2} style={[styles.flex, selected ? { color: colors.accent.text } : null]}>
            {folder.name}
          </Text>
        </View>
        <Text variant="caption" color="tertiary" numberOfLines={2}>
          {words}
        </Text>
      </View>
    </PressableScale>
  );
}

// ───────────────────────────────────────────────────────────────────────────── the list's folder

/**
 * A folder as a row (the Files app's): a folder glyph, its name and what is in it, and a chevron. `wide` is the wide web's list, with its columns (From is
 * empty for a folder, Added is when it was made).
 */
export function FolderRow({
  folder,
  words,
  now,
  onPress,
  onLongPress,
  selected = false,
  drop = null,
  nativeID,
  wide,
  option = false,
  focusable,
  thumb = 40,
}: {
  folder: DriveFolder;
  words: string;
  now: number;
  onPress: (e: GestureResponderEvent) => void;
  onLongPress?: () => void;
  selected?: boolean;
  drop?: DropState;
  nativeID?: string;
  wide?: { from: boolean; when: boolean };
  option?: boolean;
  focusable?: boolean;
  thumb?: number;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const over = drop?.ok === true;
  return (
    <PressableScale
      nativeID={nativeID}
      onPress={onPress}
      onLongPress={onLongPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      role={option ? "option" : undefined}
      accessibilityLabel={folderLabel(folder.name, words)}
      accessibilityHint={option ? t`Selects it. Double click or Enter opens it` : t`Opens it`}
      accessibilityState={{ selected }}
      focusable={focusable}
      tabIndex={focusable === false ? -1 : undefined}
      style={[
        styles.row,
        { borderRadius: radius.tile },
        (selected || over) && { backgroundColor: colors.accent.subtle },
        over && { boxShadow: `inset 0 0 0 2px ${colors.accent.solid}` },
      ]}
    >
      <View style={[styles.glyph, { width: thumb, height: thumb, borderRadius: faceCorner(thumb), backgroundColor: colors.accent.subtle }]}>
        <Glyph ios="folder" web="folder" size={Math.round(thumb * 0.5)} tint={colors.accent.text} weight="regular" />
      </View>
      <View style={styles.flex}>
        <Text
          variant={wide ? "subheadline.strong" : "headline"}
          numberOfLines={fontScale > 1.4 ? 3 : 2}
          style={selected ? { color: colors.accent.text } : null}
        >
          {folder.name}
        </Text>
        <Text variant={wide ? "caption" : "footnote"} color="secondary" numberOfLines={wide ? 1 : 2}>
          {drop ? dropWords(drop) : words}
        </Text>
      </View>
      {wide?.from ? <View style={styles.colFrom} /> : null}
      {wide?.when ? (
        <Text variant="caption" color="secondary" numberOfLines={1} style={styles.colWhen}>
          {folder.at === undefined ? "" : when(folder.at, now)}
        </Text>
      ) : null}
      {wide ? null : <Glyph ios="chevron.right" web="chevron_right" size={13} tint={colors.text.tertiary} weight="semibold" />}
    </PressableScale>
  );
}

/** A band's heading in the grid and the list ("Folders", "Files"). */
export function Caption({ children, style }: { children: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text variant="footnote" color="tertiary" accessibilityRole="header" style={[styles.caption, style]}>
      {children}
    </Text>
  );
}

// ───────────────────────────────────────────────────────────────────────────── where you are

/** The phone's way back, naming the folder above as Files does ("Drive" at the top level). */
export function BackButton({ label, onPress }: { label: string; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={t`Back to ${label}`} style={styles.back}>
      <Glyph ios="chevron.left" web="chevron_left" size={18} tint={colors.text.link} weight="semibold" />
      <Text variant="body" numberOfLines={1} style={{ color: colors.text.link }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** The phone's path under the title: every step but the last is a button that goes there. */
export function PathLine({ tree, cwd, go }: { tree: DriveTree; cwd: string | null; go: (id: string | null) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const steps = crumbs(tree, cwd);
  return (
    <View style={styles.pathLine} accessibilityRole="menu" aria-label={t`Where you are`}>
      {steps.map((c, i) => {
        const last = i === steps.length - 1;
        return (
          <View key={c.id ?? "drive"} style={styles.pathSeg}>
            {i > 0 ? <Glyph ios="chevron.right" web="chevron_right" size={11} tint={colors.text.tertiary} weight="semibold" /> : null}
            <PressableScale
              onPress={() => go(c.id)}
              accessibilityRole="button"
              accessibilityLabel={last ? hereLabel(c.label) : c.label}
              disabled={last}
              containerStyle={styles.pathStep}
            >
              <Text variant="footnote" color={last ? "secondary" : undefined} style={last ? undefined : { color: colors.text.link }}>
                {c.label}
              </Text>
            </PressableScale>
          </View>
        );
      })}
    </View>
  );
}

/** The wide web's path bar: every crumb goes there, and takes a drag. */
export function PathBar({ tree, cwd, go, drop }: { tree: DriveTree; cwd: string | null; go: (id: string | null) => void; drop: DropState }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const steps = crumbs(tree, cwd);
  const fit = width > 0 ? fitCrumbs(steps, width) : { head: [steps[0]], hidden: [], tail: steps.slice(1) };
  const shown: (Crumb | "more")[] = [...fit.head, ...(fit.hidden.length > 0 ? (["more"] as const) : []), ...fit.tail];
  return (
    <View style={styles.crumbs} accessibilityRole="menu" aria-label={t`Where you are`} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {shown.map((c, i) => {
        const chevron = i > 0 ? <Glyph ios="chevron.right" web="chevron_right" size={13} tint={colors.text.tertiary} weight="semibold" /> : null;
        if (c === "more") {
          const words = fit.hidden.map((h) => h.label).join(" › ");
          const nearest = fit.hidden[fit.hidden.length - 1];
          return (
            <View key="more" style={styles.pathSeg}>
              {chevron}
              <PressableScale
                onPress={() => go(nearest.id)}
                accessibilityRole="button"
                accessibilityLabel={t`Folders in between: ${words}`}
                {...({ title: words } as object)}
                style={styles.crumb}
              >
                <Text variant="headline" color="secondary">
                  …
                </Text>
              </PressableScale>
            </View>
          );
        }
        const last = c === fit.tail[fit.tail.length - 1] || (fit.tail.length === 0 && i === shown.length - 1);
        const over = dropHere(drop, c.id)?.ok === true;
        return (
          <View key={c.id ?? "drive"} style={[styles.pathSeg, last ? styles.lastCrumb : styles.fixed]}>
            {chevron}
            <PressableScale
              nativeID={`${DROP_PREFIX}${c.id ?? "root"}`}
              onPress={() => go(c.id)}
              accessibilityRole="button"
              accessibilityLabel={last ? hereLabel(c.label) : c.label}
              disabled={last}
              style={[styles.crumb, over && { backgroundColor: colors.accent.subtle, boxShadow: `inset 0 0 0 2px ${colors.accent.solid}` }]}
            >
              <Text variant="headline" color={last ? undefined : "secondary"} numberOfLines={1}>
                {c.label}
              </Text>
            </PressableScale>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  caption: { marginBottom: 8, marginTop: 4 },
  tile: { padding: TILE_PAD, borderCurve: "continuous" },
  face: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignContent: "flex-start" },
  centre: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  words: { paddingTop: 8, gap: 2 },
  nameLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  check: { position: "absolute", width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  dropTag: { position: "absolute", top: TILE_PAD + 8, left: TILE_PAD + 8, maxWidth: "80%", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, paddingVertical: 6, paddingHorizontal: 6, borderCurve: "continuous" },
  glyph: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  colFrom: { width: 168 },
  colWhen: { width: 76, textAlign: "right", fontVariant: ["tabular-nums"] },
  back: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: Math.max(layout.hit, 48), marginStart: -6, alignSelf: "flex-start" },
  pathLine: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 4 },
  pathStep: { minHeight: 48, minWidth: 48, justifyContent: "center" },
  shrink: { flexShrink: 1, minWidth: 0 },
  fixed: { flexShrink: 0 },
  lastCrumb: { flexShrink: 1, minWidth: 72 },
  pathSeg: { flexDirection: "row", alignItems: "center", gap: 4 },
  crumbs: { flexDirection: "row", alignItems: "center", gap: 2, flexGrow: 1, flexShrink: 1, minWidth: 0, overflow: "hidden" },
  crumb: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderCurve: "continuous", flexShrink: 1, minWidth: 0 },
});
