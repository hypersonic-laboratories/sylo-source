/**
 * Your Sylo's pod at the top of its page. When Customize picks another look the new creature is mounted under the old one (so it greets as it
 * appears), and the old one is taken away only once the new one's picture is on screen, with a short fade: a remount alone leaves the bare disc
 * on screen for a few frames while the new still loads, and a still held under it could not hide that on Android.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase } from "@/design/motion";
import { useReducedMotion } from "@/design/useReducedMotion";
import { SyloPresence } from "@/presence";
import type { ShapeId } from "@/presence/plush/shapes";
import type { Species } from "@/presence/store";
import { useOnboarding } from "@/state/onboarding";

import { arrive, type Held, settled, swept } from "./handover";

type Look = { character: string; species: Species; bot: ShapeId | null; greet: boolean };

/**
 * How long the old creature takes to fade once the new one is drawn. Android cuts: a video's texture view under a parent that is partly transparent draws
 * near black (see fadeMs in presence/media/plan.ts), which would put the dark disc back for the length of the fade.
 */
const FADE_MS = Platform.OS === "android" ? 0 : 120;
/** A new creature that never reports its picture (a still that failed to load) stops holding the old one up after this long. */
const GIVE_UP_MS = 800;

export function PodHandover({ character, greet, size }: { character: string; greet: boolean; size: number }) {
  const species = useOnboarding((s) => s.species);
  const bot = useOnboarding((s) => s.bot);
  const reduced = useReducedMotion();
  const [committed, setHeld] = useState<Held<Look>[]>(() => [{ id: 0, look: { character, species, bot, greet }, leaving: false }]);
  // A look that is not the newest held yet is added to what is drawn in this very render (so it mounts with the choice, already asked to greet), then
  // kept in state by the layout effect below; its id is the one it will have then, so the creature is never remounted between the two.
  const arriving = committed[0]?.look.character !== character;
  const held = arriving ? arrive(committed, (committed[0]?.id ?? 0) + 1, { character, species, bot, greet }) : committed;
  useLayoutEffect(() => {
    if (arriving) setHeld(held);
  }, [arriving, held]);

  // two frames after the picture loads, so it is composited under the old creature before that goes
  const onDrawn = useCallback((id: number) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setHeld((h) => settled(h, id))));
  }, []);

  const newest = held[0];
  const waiting = held.length > 1 && newest !== undefined && !held.slice(1).some((h) => h.leaving);
  const newestId = newest?.id;
  useEffect(() => {
    if (!waiting || newestId === undefined) return;
    const t = setTimeout(() => setHeld((h) => settled(h, newestId)), GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [waiting, newestId]);

  const leaving = held.some((h) => h.leaving);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setHeld(swept), reduced || FADE_MS === 0 ? 0 : FADE_MS + 40);
    return () => clearTimeout(t);
  }, [leaving, reduced]);

  return (
    <View style={{ width: size, height: size }}>
      {held.map((h, i) => (
        <Animated.View
          key={h.id}
          pointerEvents="none"
          accessibilityElementsHidden={i > 0}
          importantForAccessibility={i > 0 ? "no-hide-descendants" : "auto"}
          style={[
            StyleSheet.absoluteFill,
            {
              opacity: h.leaving ? 0 : 1,
              transitionProperty: "opacity",
              transitionDuration: reduced ? 0 : FADE_MS,
              transitionTimingFunction: cssEase.swap,
            },
          ]}
        >
          {/* live, so it greets and then blends into its state's clip; PodPulse stays the one moving light (`moving`). Each one holds its own look: the store's has moved on */}
          <SyloPresence
            size={size}
            live
            moving={false}
            species={h.look.species}
            bot={h.look.bot}
            greet={h.look.greet}
            onDrawn={i === 0 ? () => onDrawn(h.id) : undefined}
          />
        </Animated.View>
      ))}
    </View>
  );
}
