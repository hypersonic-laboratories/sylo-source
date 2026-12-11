/**
 * Streams: the beams of motion Transcendence brings to the autonomy slider. Light pours down the card's two side gutters into the lit thumb:
 * four slim beams, two a lane, each a bright head with a fading tail and a soft halo, falling from above the card and vanishing under the
 * thumb's top edge (the thumb sits over them).
 *
 *   <Streams width={343} pitch={88} />      // inside the card, under the rows; the caller fades it with the thumb (layerOpacities.field)
 *
 * - The lanes sit 12 pt in from each edge, inside the rows' 24 pt side padding: the centred words never sit on a beam, so the beams can be
 *   bright at no cost to the words' contrast.
 * - Colours from Sylo Light (brighter on the light card, where pale light barely shows): the beam keys in light (blue, lilac, coral, violet), the ring keys in dark. Left lane blue and coral, right lane
 *   lilac and violet.
 * - Reanimated CSS keyframes, transform and opacity only (UI thread on native, @keyframes on the web): four loops, no blur, no shadow.
 *   Periods 3.6, 5.9, 4.3 and 6.7 s (none a multiple of another, so the lanes never fall into step), each started at a seeded point in its
 *   own period (./slider-math `beamPhases`), so the field is already flowing when it appears.
 * - Gated (design/useAmbientMotion): paused where it is in the background, under another screen, or with Reduce Motion (where the caller
 *   doesn't mount it at all). Increase Contrast drops the halos.
 * - Decorative: hidden from assistive tech; the radios carry the meaning.
 *
 * Composition: View(field, absolute) > Animated.View(beam: halo LinearGradient · core LinearGradient)×4
 */
import { LinearGradient } from "expo-linear-gradient";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, useAmbientMotion, useIncreaseContrast, useTheme, withAlpha } from "@/design";

import { beamPhases } from "./slider-math";

/** A beam's length, tail to head (pt). */
export const BEAM_LENGTH = 96;
/** A lane's centre, in from the card's edge (pt): inside the rows' 24 pt side padding. */
export const LANE_INSET = 12;
const CORE = 2;
const HALO = 10;
/** Each beam's period (ms): left lane then right, two each. */
const PERIODS = [3600, 5900, 4300, 6700] as const;
const PHASES = beamPhases(PERIODS);
const LIGHT = ["#2F7EC0", "#F27855", "#C58FD6", "#8F63C9"] as const;
const DARK = ["#5FA8E8", "#FF8A63", "#E8B7E2", "#9B7BD6"] as const;
/** Where the tail starts to show, where the head is brightest, and the stops' alphas for the core (the halo's are its own). */
const STOPS = [0, 0.6, 0.92, 1] as const;

type Stops = readonly [string, string, ...string[]];

function beamStops(colour: string, alpha: { body: number; head: number }): Stops {
  // the head is the beam's own colour at its brightest (a white head vanished on the light card)
  const head = withAlpha(colour, alpha.head);
  return [withAlpha(colour, 0), withAlpha(colour, alpha.body), head, withAlpha(colour, 0)];
}

export function Streams({ width, pitch }: { width: number; pitch: number }) {
  const { isDark } = useTheme();
  const contrast = useIncreaseContrast();
  const running = useAmbientMotion();
  // the fall ends where the thumb's top edge sits at Transcendence: the head goes under it
  const end = 4 + 2 * pitch;
  const fall = useMemo(
    () => ({
      "0%": { opacity: 0, transform: [{ translateY: -BEAM_LENGTH }] },
      "15%": { opacity: 1 },
      "85%": { opacity: 1 },
      "100%": { opacity: 0, transform: [{ translateY: end }] },
    }),
    [end],
  );
  if (width <= 0 || pitch <= 0) return null;
  const colours = isDark ? DARK : LIGHT;
  const play = running ? "running" : "paused";
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {PERIODS.map((period, i) => {
        const colour = colours[i] as string;
        const lane = i < 2 ? LANE_INSET : width - LANE_INSET;
        return (
          <Animated.View
            key={colour}
            style={[
              styles.beam,
              { left: lane - HALO / 2 },
              {
                animationName: fall,
                animationDuration: period,
                animationDelay: PHASES[i] ?? 0,
                animationIterationCount: "infinite",
                animationTimingFunction: cssEase.inOut,
                animationFillMode: "both",
                animationPlayState: play,
              },
            ]}
          >
            {contrast ? null : (
              <LinearGradient
                colors={beamStops(colour, { body: isDark ? 0.18 : 0.26, head: isDark ? 0.3 : 0.4 })}
                locations={STOPS}
                style={StyleSheet.absoluteFill}
              />
            )}
            <LinearGradient colors={beamStops(colour, { body: isDark ? 0.55 : 0.7, head: 1 })} locations={STOPS} style={styles.core} />
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  beam: { position: "absolute", top: 0, width: HALO, height: BEAM_LENGTH, borderRadius: HALO / 2, overflow: "hidden" },
  core: { position: "absolute", top: 0, bottom: 0, left: (HALO - CORE) / 2, width: CORE, borderRadius: CORE / 2 },
});
