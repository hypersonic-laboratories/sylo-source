/**
 * The highlight colour: a row of circles, each a theme's bubble colour in this mode. One component for the two places it is changed
 * (Settings → Appearance and Your Sylo → Customize), both writing the same device setting (state/look.ts `chatTheme`), so they never disagree.
 */
import { SymbolView } from "expo-symbols";
import { useId } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

import { CHAT_THEMES, type ChatThemeChoice, chatTheme, PICTURE_THEME, pictureColour, resolveChatTheme, useTheme, useThemePreference } from "@/design";
import { useDrawnPhoto } from "@/design/drawn-photo";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useLook } from "@/state/look";
import { PressableScale } from "@/ui";

import { highlightLabel, highlightWord, pictureHighlightWord } from "./words";

export function HighlightColour() {
  const id = useId();
  const value = useLook((s) => s.chatTheme);
  const set = useLook((s) => s.set);
  return <ThemeSwatches id={`${id}theme`} value={value} onChange={(chatTheme) => set({ chatTheme })} />;
}

/** The choices in the row: "From your picture" first while a picture is the background (or is the choice), then the seven colours. */
function choicesOf(withPicture: boolean): ChatThemeChoice[] {
  return [...(withPicture ? [PICTURE_THEME] : []), ...CHAT_THEMES.map((t) => t.id)];
}

/** A circle's size, and the room each takes (a 44 pt target). */
const SWATCH = 34;
const SWATCH_HIT = 44;

/**
 * The colours: a row of circles, each its theme's bubble colour in this mode; the chosen one ringed, with a check. One row,
 * scrolling sideways when it doesn't fit (very large text, a narrow window).
 */
function ThemeSwatches({ id, value, onChange }: { id: string; value: ChatThemeChoice; onChange: (id: ChatThemeChoice) => void }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  // the picture's own highlight: offered while a picture is the background, and kept in the row while it is the choice (so it can be left)
  const onPicture = useThemePreference((s) => s.background === "photo");
  // the colour it gives now, whether or not it is the choice yet (the picture as it is drawn)
  const drawn = resolveChatTheme(
    PICTURE_THEME,
    useDrawnPhoto((p) => (p === null || !onPicture ? null : pictureColour(p))),
  );
  const choices = choicesOf(onPicture || value === PICTURE_THEME);
  const at = Math.max(0, choices.indexOf(value));
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = choices[(at + step + choices.length) % choices.length] ?? choices[0];
    if (next === undefined) return;
    onChange(next);
    if (Platform.OS === "web") document.getElementById(`${id}-${next}`)?.focus();
  };
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.swatches}>
      <View role="radiogroup" aria-label={highlightLabel()} style={styles.swatchRow} {...({ onKeyDown } as object)}>
        {choices.map((choice) => {
          const on = choice === value;
          const picture = choice === PICTURE_THEME;
          // the picture's: the colour it gives now, marked with a picture
          const fill = chatTheme(picture ? drawn : choice).shades[scheme].bubble;
          const word = picture ? pictureHighlightWord(highlightWord(drawn)) : highlightWord(choice);
          return (
            <PressableScale
              key={choice}
              nativeID={`${id}-${choice}`}
              onPress={() => onChange(choice)}
              haptic="select"
              pressScale="pressSmall"
              accessibilityRole="radio"
              accessibilityLabel={word}
              accessibilityState={{ checked: on }}
              aria-checked={on}
              {...(Platform.OS === "web" ? ({ focusable: on, tabIndex: on ? 0 : -1, title: word } as object) : null)}
              style={styles.swatchHit}
              testID={`theme-${choice}`}
            >
              <View
                style={[
                  styles.swatch,
                  // the chosen one: a ring in its own colour, a hair of the card between
                  { backgroundColor: fill, boxShadow: on ? `0 0 0 2.5px ${colors.bg.surface}, 0 0 0 4.5px ${fill}` : undefined },
                ]}
              >
                {on ? (
                  <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={15} weight="bold" tintColor="#FFFFFF" />
                ) : picture ? (
                  <SymbolView name={{ ios: "photo", android: "image", web: "image" }} size={16} tintColor="#FFFFFF" />
                ) : null}
              </View>
            </PressableScale>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  swatches: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 8, paddingVertical: 10 },
  swatchRow: { flexDirection: "row", gap: 2 },
  swatchHit: { width: SWATCH_HIT, height: SWATCH_HIT, alignItems: "center", justifyContent: "center" },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2, alignItems: "center", justifyContent: "center" },
});
