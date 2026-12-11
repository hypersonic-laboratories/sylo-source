/**
 * Fog (web twin): no CanvasKit on this route, so the frost is CSS — a blurred, noisy
 * layer over the words — and the wipe becomes tap-to-reveal: a tap lifts the fog for 3 s, then it
 * rolls back over 900 ms. Same props and timing as Fog.native.tsx.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { Pressable, type PressableProps } from "react-native";
import Animated from "react-native-reanimated";
import { useLanguageUpdates } from "@/i18n/updates";
import { cssEase } from "../design/motion";
import { FOG, type FogProps } from "./Fog.types";

export function Fog({ width, height, radius = 0, base, mist, revealed = false, resetKey = 0, onVisibleChange, script = null, style }: FogProps) {
  useLanguageUpdates();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = open || revealed;
  const last = useRef(shown);

  useEffect(() => {
    if (last.current !== shown) onVisibleChange?.(shown);
    last.current = shown;
  }, [shown, onVisibleChange]);

  // a new resetKey rolls the fog back over the words: the state follows the prop as it renders, the
  // pending lift's timer is cleared after
  const [seenReset, setSeenReset] = useState(resetKey);
  if (resetKey !== seenReset) {
    setSeenReset(resetKey);
    if (resetKey) setOpen(false);
  }
  useEffect(() => {
    if (resetKey && timer.current) clearTimeout(timer.current);
  }, [resetKey]);

  const reveal = () => {
    if (timer.current) clearTimeout(timer.current);
    setOpen(true);
    timer.current = setTimeout(() => setOpen(false), FOG.hold);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (!__DEV__ || script !== "wipe") return;
    const t = setTimeout(reveal, 600);
    return () => clearTimeout(t);
  }, [script]);

  return (
    <Pressable
      onPress={reveal}
      accessibilityRole="button"
      accessibilityLabel={shown ? t`Words showing` : t`Show the words for a few seconds`}
      style={[{ width, height, borderRadius: radius, overflow: "hidden" }, style] as PressableProps["style"]}
    >
      <Animated.View
        style={{
          width,
          height,
          opacity: shown ? 0 : 1,
          transitionProperty: "opacity",
          transitionDuration: shown ? 200 : FOG.refog,
          transitionTimingFunction: cssEase.out,
          backgroundColor: base,
          // why: radial mist blobs over the base read as frost without a canvas
          backgroundImage: `radial-gradient(60% 40% at 30% 30%, ${mist} 0%, transparent 70%), radial-gradient(50% 45% at 75% 70%, ${mist} 0%, transparent 70%)`,
        }}
      />
    </Pressable>
  );
}
