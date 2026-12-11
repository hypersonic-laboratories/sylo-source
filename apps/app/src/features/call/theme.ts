/**
 * The call's colours, from the app's own theme (light and dark), so a call reads as part of Sylo:
 * the canvas with Sylo Light's wash at the top, content on surfaces, ink text, your blue for what you
 * say, the danger red for End. One hook, so the full screen, the call nav and the card agree.
 */
import { useTheme } from "@/design";

export function useCallTheme() {
  const { colors, elevation, isDark } = useTheme();
  return {
    isDark,
    canvas: colors.bg.canvas,
    /** The card, the call nav and the goo between them: one solid surface, so they can merge. */
    surface: isDark ? "#1C1D22" : "#FFFFFF",
    /** The transcript's panel under your Sylo. */
    panel: isDark ? "rgba(28,29,34,0.86)" : "rgba(255,255,255,0.86)",
    /** A soft control face (Listen in, Tell Sylo, the card's buttons). */
    control: colors.bg.sunken,
    /** Your brief, the outcome. */
    card: isDark ? "rgba(255,255,255,0.05)" : colors.bg.grouped,
    ink: colors.text.primary,
    inkSoft: colors.text.secondary,
    inkFaint: colors.text.tertiary,
    rule: colors.separator,
    accent: colors.accent.solid,
    /** End: danger red; dark takes the badge's deeper red so the white glyph keeps 4.6:1 (the dark coral is ~2.8:1). */
    end: isDark ? "#D93A33" : colors.status.dangerSolid,
    onEnd: "#FFFFFF",
    shadow: elevation.lift,
    shadowCard: elevation.card,
  };
}

export type CallTheme = ReturnType<typeof useCallTheme>;
