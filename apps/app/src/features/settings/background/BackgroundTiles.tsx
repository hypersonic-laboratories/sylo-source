/**
 * The Appearance page's backgrounds: one row of tiles.
 *
 *   ( ∅ )  ( picture ) ( picture ) …  ( + )
 *
 * - None, then the person's own pictures (the last four used on this device, newest first), then "+", which opens the phone's photo
 *   picker, or on a computer a sheet to drop, paste or choose a picture in (./AddBackgroundSheet.tsx), and then the editor. The tile in use is ringed. A row that does not fit scrolls sideways.
 * - Under the row, while a picture is the background: Edit and Remove for it. Nothing is hidden behind a long press.
 * - A picture that could not be used says so under the row, and nothing changes.
 * - While a picture is the background and the app follows the device (Mode: Auto), a second row, "In Dark mode": the same picture, or another of
 *   the kept ones (or a new one, "+") shown while the device is dark. A day picture and a night picture; with Light or Dark chosen there is one.
 *
 * - While the Sylo sky is on (a choice of the Mode control above, not a tile: it brings its own background), the row is greyed and says so; `off`.
 *
 * A radio group a row: each tile is a radio with its name ("Picture 2"); on the web the arrows move the choice. "+" is a button beside the group.
 */
import { useLingui } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useId, useMemo, useState } from "react";
import { ActivityIndicator, Image, Platform, ScrollView, StyleSheet, View } from "react-native";

import { haptic, radius, useTheme, useThemePreference } from "@/design";
import { useBackdrop } from "@/design/backdrop-store";
import { PressableScale } from "@/ui";

import { type Glyph, Group, Row } from "../parts";
import { backgroundProblem, backgroundWord } from "../words";
import { AddBackgroundSheet } from "./AddBackgroundSheet";
import { forgetBackground, forgetShown, setDarkBackground, switchBackground, useKeptBackgrounds } from "./keep";
import { useChooseBackground } from "./use-choose";

const WEB = Platform.OS === "web";
const TILE = 56;
/** The room a tile takes: itself and the ring round the one in use. */
const HIT = TILE + 12;
const EDIT: Glyph = { ios: "slider.horizontal.3", android: "tune", web: "tune" };
const REMOVE: Glyph = { ios: "trash", android: "delete", web: "delete" };

/** `off`: the Sylo sky is on, which has its own background: the tiles are shown greyed and take no press. */
export function BackgroundTiles({ off = false }: { off?: boolean }) {
  const { t } = useLingui();
  const { colors } = useTheme();
  const id = useId();
  const background = useThemePreference((s) => s.background);
  const setBackground = useThemePreference((s) => s.setBackground);
  const mode = useThemePreference((s) => s.mode);
  const kept = useKeptBackgrounds();
  // the picture on show, where it is the person's own: the kept one in use, or one that could not be kept and lasts until the app closes
  // (not the flat colour that stands in for a kept picture as the app opens: that is no picture of its own, and the kept ones follow as it is read)
  const shown = useBackdrop((s) => (s.photo !== null && !s.dev && !s.photo.standIn ? s.photo : null));
  // the editor, on the picture just added (on show), or on a row's own kept picture (`id`): the one in use under the first row, the one for dark under
  // its own, whichever of the two is on show now
  const edit = (picture?: string, night = false) =>
    router.push((picture === undefined ? "/settings/background" : `/settings/background?id=${encodeURIComponent(picture)}${night ? "&night=1" : ""}`) as Href);
  // a computer's "+" opens a sheet to drop, paste or choose a picture in; it goes once the picture is on show, and the editor opens
  const [adding, setAdding] = useState<"day" | "night" | null>(null);
  const added = () => {
    setAdding(null);
    edit();
  };
  const day = useChooseBackground(added);
  const { busy, problem } = day;
  const choose = () => (WEB ? setAdding("day") : day.choose());
  // "+" in the second row: a picture chosen as the one for dark (the editor opens on it where it is the one on show now)
  const night = useChooseBackground(added, "dark");
  const chooseNight = () => (WEB ? setAdding("night") : night.choose());
  // the sheet's own picture: one for dark that is kept and waits for the night opens no editor, so the sheet closes itself once it is made
  const sheet = adding === "night" ? night : adding === "day" ? day : null;

  const reading = useBackdrop((s) => s.photo?.standIn === true);
  const loose = shown !== null && shown.id === undefined ? shown : null;
  // in the order they were chosen, newest first: the list itself is kept by when each was last used (which decides the one that goes when a fifth
  // comes), and drawn that way a tile would jump to the front under the finger that chose it
  const photos = useMemo(() => [...kept.items].sort((a, z) => z.at - a.at), [kept.items]);
  const onPhoto = background === "photo";
  // the picture in use, which is the one on show except while the picture for dark is (the row below says which that is)
  const current = onPhoto ? (loose !== null ? "loose" : (kept.current ?? shown?.id ?? null)) : null;
  // the choices in the order they are drawn, for the arrows
  const order: string[] = ["none", ...(loose !== null ? ["loose"] : []), ...photos.map((p) => p.id)];
  // none is ringed while the sky is on: the sky is no tile here
  // and none while the picture in use is still being read as the app opens (its tile comes with it): never None ringed under a picture
  const chosen = off ? "" : onPhoto ? (current ?? (reading ? "" : "none")) : "none";
  const pick = (which: string) => {
    if (off || which === chosen) return;
    haptic("select");
    if (which === "none") setBackground("none");
    else if (which === "loose") setBackground("photo");
    else switchBackground(which);
  };
  /** The arrows over one row of radios: the next or the one before, round its ends. */
  const arrows = (row: string, among: string[], now: string, choose_: (which: string) => void) => (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = among[(among.indexOf(now) + step + among.length) % among.length];
    if (next === undefined) return;
    choose_(next);
    if (WEB) document.getElementById(`${id}-${row}-${next}`)?.focus();
  };
  const onKeyDown = arrows("day", order, chosen, pick);
  const remove = () => {
    // the picture in use (the row above), whichever of the two is on show now
    const which = kept.current ?? shown?.id;
    if (which !== undefined && which !== null && loose === null) forgetBackground(which);
    else forgetShown();
  };

  // ── the picture for the device's dark mode: the same one (none chosen), or one of the kept ones
  const pair = !off && onPhoto && mode === "system" && loose === null && kept.current !== null && photos.length > 0;
  const nightChosen = typeof kept.dark === "string" && photos.some((p) => p.id === kept.dark) ? kept.dark : "same";
  const nightOrder: string[] = ["same", ...photos.map((p) => p.id)];
  const pickNight = (which: string) => {
    if (which === nightChosen) return;
    haptic("select");
    setDarkBackground(which === "same" ? null : which);
  };

  const tile = (
    which: string,
    label: string,
    body: React.ReactNode,
    row: { name: string; chosen: string; pick: (which: string) => void } = { name: "day", chosen, pick },
  ) => {
    const on = which === row.chosen;
    // greyed, the first tile keeps the one Tab stop so the row and its note are still found
    // (and while the picture in use is still being read, no tile is chosen: the first is the Tab stop, as in any radio group with none checked)
    const stop = off || row.chosen === "" ? which === "none" : on;
    return (
      <PressableScale
        key={which}
        nativeID={`${id}-${row.name}-${which}`}
        onPress={() => row.pick(which)}
        disabled={off}
        pressScale="pressSmall"
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityState={{ checked: on, disabled: off }}
        aria-checked={on}
        {...(WEB ? ({ focusable: stop, tabIndex: stop ? 0 : -1, title: label } as object) : null)}
        style={styles.hit}
        testID={row.name === "day" ? `background-${which === "none" ? which : "picture"}` : `background-dark-${which === "same" ? which : "picture"}`}
      >
        <View
          style={[
            styles.tile,
            { borderColor: colors.border.subtle, boxShadow: on ? `0 0 0 2.5px ${colors.bg.surface}, 0 0 0 4.5px ${colors.accent.solid}` : undefined },
          ]}
        >
          {body}
        </View>
      </PressableScale>
    );
  };

  const nightRow = { name: "night", chosen: nightChosen, pick: pickNight };
  return (
    <>
      <Group
        title={t`Background`}
        plain
        note={off ? t`Sky has its own background. Choose Light, Dark or Auto to use a picture.` : problem === null ? undefined : backgroundProblem(problem)}
      >
        {/* the tiles scroll sideways where they do not fit (four pictures on a phone); "+" stays beside them, never scrolled out of reach */}
        <View style={[styles.strip, off ? styles.greyed : null]} aria-disabled={off}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.scroller} contentContainerStyle={styles.scroll}>
            <View role="radiogroup" aria-label={t`Background`} style={styles.row} {...({ onKeyDown } as object)}>
              {tile(
                "none",
                backgroundWord("none"),
                <View style={[styles.fill, styles.centre, { backgroundColor: colors.bg.canvas }]}>
                  <SymbolView name={{ ios: "circle.slash", android: "block", web: "block" }} size={20} tintColor={colors.text.tertiary} />
                </View>,
              )}
              {loose !== null ? tile("loose", t`Picture`, <Picture uri={loose.thumb ?? loose.uri} ground={loose.ground} />) : null}
              {photos.map((p, n) => tile(p.id, t`Picture ${n + 1}`, <Picture uri={p.thumb ?? p.surround} ground={p.ground} />))}
            </View>
          </ScrollView>
          <PressableScale
            onPress={choose}
            disabled={busy || off}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Add a picture`}
            accessibilityState={{ busy, disabled: busy || off }}
            {...(WEB ? ({ title: t`Add a picture` } as object) : null)}
            style={styles.hit}
            testID="background-add"
          >
            <View style={[styles.tile, styles.centre, styles.add, { borderColor: colors.border.strong }]}>
              {busy ? (
                <ActivityIndicator size="small" color={colors.text.secondary} />
              ) : (
                <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={22} tintColor={colors.text.secondary} />
              )}
            </View>
          </PressableScale>
        </View>
        {!off && onPhoto && shown !== null ? (
          <Row icon={EDIT} title={t`Edit`} chevron onPress={() => edit(loose === null ? (kept.current ?? undefined) : undefined)} />
        ) : null}
        {!off && onPhoto && shown !== null ? <Row icon={REMOVE} title={t`Remove`} tone="danger" onPress={remove} /> : null}
      </Group>
      {pair ? (
        <Group title={t`In Dark mode`} plain note={night.problem === null ? undefined : backgroundProblem(night.problem)}>
          <View style={styles.strip}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.scroller} contentContainerStyle={styles.scroll}>
              <View
                role="radiogroup"
                aria-label={t`In Dark mode`}
                style={styles.row}
                {...({ onKeyDown: arrows("night", nightOrder, nightChosen, pickNight) } as object)}
              >
                {tile(
                  "same",
                  t`Same picture`,
                  <View style={[styles.fill, styles.centre, { backgroundColor: colors.bg.canvas }]}>
                    <SymbolView name={{ ios: "link", android: "link", web: "link" }} size={20} tintColor={colors.text.tertiary} />
                  </View>,
                  nightRow,
                )}
                {photos.map((p, n) => tile(p.id, t`Picture ${n + 1}`, <Picture uri={p.thumb ?? p.surround} ground={p.ground} />, nightRow))}
              </View>
            </ScrollView>
            <PressableScale
              onPress={chooseNight}
              disabled={night.busy}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Add a picture for Dark mode`}
              accessibilityState={{ busy: night.busy, disabled: night.busy }}
              {...(WEB ? ({ title: t`Add a picture for Dark mode` } as object) : null)}
              style={styles.hit}
              testID="background-dark-add"
            >
              <View style={[styles.tile, styles.centre, styles.add, { borderColor: colors.border.strong }]}>
                {night.busy ? (
                  <ActivityIndicator size="small" color={colors.text.secondary} />
                ) : (
                  <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={22} tintColor={colors.text.secondary} />
                )}
              </View>
            </PressableScale>
          </View>
          {/* the picture for dark has its own Edit, by day too (the one above edits the picture in use, whichever is on show) */}
          {nightChosen !== "same" ? <Row icon={EDIT} title={t`Edit`} chevron onPress={() => edit(nightChosen, true)} /> : null}
        </Group>
      ) : null}
      {sheet !== null ? <AddBackgroundSheet choose={sheet.choose} busy={sheet.busy} problem={sheet.problem} onClose={() => setAdding(null)} /> : null}
    </>
  );
}

/** A background's small picture, over its own colour (what shows for the moment before it is decoded). */
function Picture({ uri, ground }: { uri: string; ground: string }) {
  return (
    <View style={[styles.fill, { backgroundColor: ground }]}>
      <Image source={{ uri }} resizeMode="cover" style={styles.fill} accessibilityIgnoresInvertColors />
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 8 },
  // as wide as its tiles and no wider, so "+" sits right after the last one; narrower where they do not all fit
  scroller: { flexGrow: 0, flexShrink: 1 },
  scroll: { alignItems: "center" },
  row: { flexDirection: "row" },
  hit: { width: HIT, height: HIT, alignItems: "center", justifyContent: "center" },
  tile: { width: TILE, height: TILE, borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  fill: { ...StyleSheet.absoluteFill },
  centre: { alignItems: "center", justifyContent: "center" },
  add: { borderStyle: "dashed", borderWidth: 1.5 },
  // the sky is on: the row is there, quieter, and takes no press
  greyed: { opacity: 0.4 },
});
