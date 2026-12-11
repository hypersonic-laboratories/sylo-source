/**
 * KitCard: the Emergency Kit itself, "peel and fog" (the design intent is screens/(onboarding)/kit.tsx's): the sealed envelope over a card
 * whose 24 words lie under fog, wiped to read a few at a time or lifted whole with "Show words", Sylo's window shuttered ("I'm not
 * looking.") while any word is visible. Shared by the prototype's Kit (sample words) and the signed-in Kit (the account's real words).
 *
 *   <KitCard width={column} words={words} opened={opened} onPeel={open} name="Your Sylo" onSeen={() => setSeen(true)} />
 *
 * Hygiene (the words are the account's): they are drawn only here, from the caller's state, and only under the fog; leaving the
 * foreground refogs everything, drops "Show words" and covers the card (the app-switcher snapshot); copy is never offered; the words are
 * hidden from VoiceOver until "Show words" lifts the fog. `words` null draws the shapes under the fog and nothing else.
 */

import { t } from "@lingui/core/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { useScreenCaptured } from "@/core/device/secure-screen";
import { announce, layout, mixOklab, radius, useReducedMotion, useScreenReader, useTheme } from "@/design";
import { Envelope } from "@/features/kit/Envelope";
import { NotLooking } from "@/features/kit/NotLooking";
import { Fog } from "@/fx";
import { useLanguageUpdates } from "@/i18n/updates";
import { deviceFamily } from "@/keys/mock";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

const PAD = 16;
const HEADER_H = 44;
const ROW = 22; // a word row at the default text size (mono.words 17 pt sits in it with air)
const GAP = 8;
const WELL_PAD = 14; // equal air above row 1 and below row 12
const ONE_COLUMN_AT = 1.3; // fontScale from which two columns of words no longer fit
const COUNT = 24;

export type KitCardProps = {
  width: number;
  /** The words, while they're shown; null before the envelope is opened, or while they're being made. */
  words: readonly string[] | null;
  /** The envelope has been peeled. */
  opened: boolean;
  /** The envelope came off: the caller makes (or fetches) the words now. */
  onPeel: () => void;
  /** Who isn't looking ("Your Sylo" before it has a name). */
  name: string;
  /** Any word became visible for the first time (wiped, or "Show words"). */
  onSeen?: () => void;
  /** Dev: "Show words" on from the start. */
  showAllAtStart?: boolean;
  /** Dev: peel, wipe, or both, like a person would. */
  autoplay?: "peel" | "wipe" | "both" | null;
  /**
   * Dev, sample words only: keep the card as it is when the page is hidden. A browser's screenshot hides the page for a moment, which
   * (rightly) covers the card and refogs it; the sample-data build's dev states turn that off to be pictured. Never passed with real words.
   */
  devKeepOnHide?: boolean;
};

export function KitCard({ width, words, opened, onPeel, name, onSeen, showAllAtStart = false, autoplay = null, devKeepOnHide = false }: KitCardProps) {
  useLanguageUpdates();
  const theme = useTheme();
  const { colors: c } = theme;
  const fontScale = useFontScale();
  const reduced = useReducedMotion();
  const sr = useScreenReader();
  const family = deviceFamily();
  const [visible, setVisible] = useState(false);
  const [showAll, setShowAll] = useState(showAllAtStart);
  const [resetKey, setResetKey] = useState(0);
  const [covered, setCovered] = useState(false);

  // hygiene: leaving the foreground refogs everything and covers the card (app-switcher snapshot)
  useEffect(() => {
    if (__DEV__ && devKeepOnHide) return;
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") setCovered(false);
      else {
        setCovered(true);
        setShowAll(false);
        setResetKey((k) => k + 1);
      }
    });
    return () => sub.remove();
  }, [devKeepOnHide]);

  // the screen is being recorded or mirrored (iOS): the words are covered and refogged as they are in the app switcher
  const captured = useScreenCaptured();
  useEffect(() => {
    if (captured) {
      setShowAll(false);
      setResetKey((k) => k + 1);
    }
  }, [captured]);

  // the first time any real word is visible, the caller hears it once (Continue waits on it)
  const seen = useRef(false);
  const shownNow = (visible || showAll) && words !== null && !covered && !captured;
  useEffect(() => {
    if (shownNow && !seen.current) {
      seen.current = true;
      onSeen?.();
    }
  }, [shownNow, onSeen]);

  // computed from the scaled line height, never clamped: AX sizes get one column
  const cols = fontScale >= ONE_COLUMN_AT ? 1 : 2;
  const perCol = COUNT / cols;
  const row = Math.ceil(ROW * Math.max(1, fontScale));
  const headerH = Math.max(HEADER_H, Math.ceil(20 * Math.max(1, fontScale)) + 24);
  const fogW = width - PAD * 2;
  const fogH = row * perCol + WELL_PAD * 2;
  const cardH = PAD + headerH + GAP + fogH + PAD;

  const toggle = useCallback(
    () =>
      setShowAll((on) => {
        announce(on ? t`Words hidden.` : t`Words shown. Hide them when you’re done.`);
        return !on;
      }),
    [],
  );

  // the mist is the surface lifted toward the tertiary ink (a ramp step, not a new colour)
  const mist = mixOklab(c.bg.surface, c.text.tertiary, theme.isDark ? 0.14 : 0.12);
  const looking = !(visible || showAll);
  const readable = showAll && words !== null;

  return (
    <View style={[styles.cardBlock, { minHeight: cardH }]}>
      <View style={[styles.card, { minHeight: cardH, backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]}>
        <View style={[styles.header, { minHeight: headerH }]}>
          {/* always offered: the wipe is the delightful path, never the only one */}
          <PressableScale
            onPress={toggle}
            haptic="select"
            disabled={!opened}
            accessibilityLabel={showAll ? t`Hide words` : t`Show words`}
            accessibilityHint={showAll ? undefined : sr ? t`Reads your 24 words` : t`Or wipe the fog to read a few at a time`}
            accessibilityState={{ expanded: showAll, disabled: !opened }}
            hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
            style={styles.toggle}
          >
            <Text variant="subheadline.strong" color="accent">
              {showAll ? t`Hide words` : t`Show words`}
            </Text>
          </PressableScale>
          <NotLooking looking={looking} reduced={reduced} name={name} />
        </View>
        <View style={{ width: fogW, height: fogH }}>
          {/* words: hidden from VoiceOver, TalkBack and the web's screen readers while fogged; readable once the fog is lifted */}
          <View
            style={styles.words}
            aria-hidden={!readable}
            accessibilityElementsHidden={!readable}
            importantForAccessibility={readable ? "yes" : "no-hide-descendants"}
            accessible={readable}
            accessibilityLabel={readable ? words.map((w, i) => `${i + 1}, ${w}`).join(". ") : undefined}
          >
            {Array.from({ length: cols }, (_, col) => (
              <View key={col} style={styles.col}>
                {Array.from({ length: perCol }, (_, i) => {
                  const n = col * perCol + i;
                  return (
                    <View key={n} style={[styles.wordRow, { height: row }]}>
                      <Text variant="mono.small" color="tertiary" style={styles.num}>
                        {n + 1}
                      </Text>
                      <Text variant="mono.words" numberOfLines={1} selectable={false}>
                        {words?.[n] ?? ""}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
          <View style={StyleSheet.absoluteFill}>
            <Fog
              width={fogW}
              height={fogH}
              radius={radius.row}
              base={c.bg.surface}
              mist={mist}
              ink={c.text.tertiary}
              rows={perCol}
              cols={cols}
              inset={WELL_PAD}
              revealed={showAll}
              moving={opened}
              resetKey={resetKey}
              onVisibleChange={setVisible}
              script={opened && (autoplay === "wipe" || autoplay === "both") ? "wipe" : null}
            />
          </View>
        </View>
        {covered || captured ? <View style={[StyleSheet.absoluteFill, styles.coverAll, { backgroundColor: c.bg.surface }]} /> : null}
      </View>

      {/* the envelope over it, until peeled */}
      {!opened ? (
        <View style={StyleSheet.absoluteFill}>
          <Envelope width={width} height={cardH} family={family} reduced={reduced} onOpened={onPeel} autoplay={autoplay === "peel" || autoplay === "both"} />
        </View>
      ) : null}
    </View>
  );
}

/** The column the Kit is laid out in. */
export function kitColumn(windowWidth: number): number {
  return Math.min(windowWidth - layout.gutter.compact * 2, layout.onboardingColumn);
}

const styles = StyleSheet.create({
  cardBlock: { marginTop: 14 },
  card: { paddingHorizontal: PAD, paddingVertical: PAD, borderRadius: radius.panel, borderCurve: "continuous", gap: GAP, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  toggle: { minHeight: layout.hit, justifyContent: "center" },
  words: { flexDirection: "row", gap: 12, paddingVertical: WELL_PAD },
  col: { flex: 1 },
  wordRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  num: { minWidth: 22, textAlign: "right", fontVariant: ["tabular-nums"] },
  coverAll: { borderRadius: radius.panel },
});
