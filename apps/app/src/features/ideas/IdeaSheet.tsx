/**
 * An idea, opened: a sheet over the list from a tap on its card: the offer, one paragraph, a hairline, why I suggested it, a
 * hairline, what I'd do (each deliverable with its tick on the right), and a foot with the thumbs in plain sight and Let's do it. It draws in the
 * app's one detail panel (@/ui/DetailSheet) on every platform: a bottom sheet with a handle and a drag on a phone-width window, a card on a wide
 * one, the page behind dimmed and blurred. Its route is a transparent modal (`detailOptions`).
 * Route: /idea?idea=<id> (the idea is read from what Ideas shows, never carried in the address).
 *
 *   I can draft your reply to Kunwar tonight
 *   His second follow-up came in at 2:18 AM…
 *   ─────────────
 *   Why I suggested this      Kunwar wrote twice about the offsite budget…
 *   ─────────────
 *   What I'd do               A draft reply ✓ · The figures he asked for ✓
 *   [👍] [👎] [ Let's do it ]
 */

import { t } from "@lingui/core/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { announce, haptic, layout, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, PressableScale, Text, useSheetClose } from "@/ui";
import { WebHit } from "../feed/WebHit";
import { letsDoIt } from "./act";
import { useIdeasSource } from "./source";
import { isStarterId } from "./starters";
import { STARTER_WORDS, WORDS } from "./words";

const doSpoken = (name: string, line: string) => t`${name}. ${line}`;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
/** The thumbs are 44 pt round buttons: their targets are their size. */
const THUMB = layout.control;

export function IdeaSheet() {
  useLanguageUpdates();
  const { idea: id } = useLocalSearchParams<{ idea?: string }>();
  const source = useIdeasSource();
  const idea = source.ideas.find((i) => i.id === id);
  const { colors } = useTheme();
  // the app's one way out of a sheet (ui/useSheetClose): once only, the sheet fades, then its route goes; what comes next (Let's do it's connect sheet or
  // chat) waits for the back to land, never reading the stack from before it, and the timer goes with the screen
  const { leaving, close } = useSheetClose("/ideas" as Href);
  // what the sheet shows once the idea has left the list (the act that sent it away closes the sheet in the same beat)
  const [last, setLast] = useState(idea);
  if (idea && idea !== last) setLast(idea);
  const shown = idea ?? last;

  // an idea that is not on the list (a link with no list under it, one since taken) has nothing to show
  useEffect(() => {
    if (idea === undefined && last === undefined) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idea === undefined && last === undefined]);

  // the web: focus starts on the primary act
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => (document.querySelector('[data-testid="idea-do"]') as HTMLElement | null)?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  const liked = shown?.rating === "up";
  const body =
    shown === undefined ? null : (
      <>
        <Text variant="title.3" accessibilityRole="header">
          {shown.title}
        </Text>
        <Text variant="body.long">{shown.body}</Text>
        <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
        <View style={styles.block}>
          <Text variant="callout" accessibilityRole="header" style={styles.strong}>
            {t`Why I suggested this`}
          </Text>
          <Text variant="subheadline" color="secondary">
            {shown.why}
          </Text>
          {shown.basis.map((line) => (
            <View key={line} style={styles.basis}>
              <View style={[styles.dot, { backgroundColor: colors.text.tertiary }]} />
              <Text variant="subheadline" color="secondary" style={styles.basisWords}>
                {line}
              </Text>
            </View>
          ))}
        </View>
        <View style={[styles.hairline, { backgroundColor: colors.separator }]} />
        <View style={styles.block}>
          <Text variant="callout" accessibilityRole="header" style={styles.strong}>
            {t`What I'd do`}
          </Text>
          {shown.does.map((d) => (
            <View key={d.name} style={styles.does} accessible accessibilityLabel={doSpoken(d.name, d.line)}>
              <View style={styles.doesWords}>
                <Text variant="callout" style={styles.strong}>
                  {d.name}
                </Text>
                <Text variant="subheadline" color="secondary">
                  {d.line}
                </Text>
              </View>
              <SymbolView name={sym("checkmark.circle.fill", "check_circle")} size={22} tintColor={colors.accent.solid} />
            </View>
          ))}
        </View>
      </>
    );
  const foot =
    shown === undefined ? null : (
      <View style={styles.foot}>
        <Thumb
          label={t`More like this`}
          icon={liked ? sym("hand.thumbsup.fill", "thumb_up") : sym("hand.thumbsup", "thumb_up")}
          on={liked}
          onPress={() => {
            source.like(shown.id);
            announce(liked ? t`Thumbs up removed` : isStarterId(shown.id) ? STARTER_WORDS.liked : WORDS.liked);
          }}
        />
        <Thumb
          label={t`Not interested`}
          icon={sym("hand.thumbsdown", "thumb_down")}
          onPress={() => {
            source.dismiss(shown.id);
            close();
          }}
        />
        <View style={styles.doIt}>
          <Button label={t`Let's do it`} testID="idea-do" onPress={() => close(() => letsDoIt(shown, source))} />
        </View>
      </View>
    );

  return (
    <DetailSheet label={shown?.title ?? t`Idea`} docks leaving={leaving} onDismiss={() => close()} foot={foot}>
      {body}
    </DetailSheet>
  );
}

/** A round thumb: always in view, never behind a "…". `on` is a thumbs up the person has given. */
function Thumb({ label, icon, on, onPress }: { label: string; icon: SymbolViewProps["name"]; on?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const well = colors.bg.sheetWell;
  return (
    <PressableScale
      onPress={() => {
        haptic("select");
        onPress();
      }}
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? undefined : { selected: on }}
      style={[styles.thumb, { backgroundColor: on ? colors.accent.subtle : well, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined }]}
    >
      <WebHit slop={{ top: 2, bottom: 2, left: 2, right: 2 }} />
      <SymbolView name={icon} size={20} weight="medium" tintColor={on ? colors.accent.text : colors.text.primary} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  block: { gap: 8 },
  basis: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  dot: { width: 4, height: 4, borderRadius: 2, marginTop: 7 },
  basisWords: { flex: 1 },
  does: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  doesWords: { flex: 1, minWidth: 0 },
  // the sheet's labels and deliverable names are medium (500)
  strong: { fontWeight: "500" },
  hairline: { height: StyleSheet.hairlineWidth, alignSelf: "stretch" },
  foot: { flexDirection: "row", alignItems: "center", gap: 10 },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, alignItems: "center", justifyContent: "center" },
  doIt: { flex: 1 },
});
