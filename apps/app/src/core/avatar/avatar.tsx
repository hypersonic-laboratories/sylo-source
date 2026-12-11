import { t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { useVideoPlayer, VideoView } from "expo-video";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Image, StyleSheet, View } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { CLIP_ASSETS } from "./assets.ts";
import {
  type AvatarModel,
  type Clip,
  clipEnded,
  clipFor,
  FADE_MS,
  initialAvatar,
  isOneShot,
  type Mood,
  nextChangeAt,
  type Overlay,
  setTarget,
  settle,
  wave,
} from "./machine.ts";

/** How long the wave's still shows when motion is reduced and the clip doesn't play. */
const STILL_WAVE_MS = 1500;
/** The longest a one-shot clip may take before the avatar moves on without it: the clips run about five seconds. */
const ONE_SHOT_LIMIT_MS = 7000;

/** What a screen reader says of the being: its name and what it is doing, one sentence per state so each language orders them its own way. */
function moodLabel(mood: Mood, who: string): string {
  switch (mood) {
    case "idle":
      return t`${who}, here`;
    case "thinking":
      return t`${who}, thinking`;
    case "working":
      return t`${who}, working`;
    case "making":
      return t`${who}, making something`;
    case "needs-you":
      return t`${who}, waiting for you`;
    case "sleeping":
    case "offline":
      return t`${who}, asleep`;
  }
}

export interface AvatarProps {
  readonly mood: Mood;
  readonly size: number;
  /** Plays the greeting once, over the state's clip: the first time the person meets their Sylo. */
  readonly shouldWave?: boolean;
  readonly onWaved?: () => void;
  /** The name the person gave their Sylo, for screen readers. */
  readonly name?: string;
}

/** The hedgehog, following your Sylo's presence: a looping clip per state, cross-faded when the state changes. */
export function Avatar({ mood, size, shouldWave = false, onWaved, name }: AvatarProps) {
  useLanguage();
  const { colors } = useTheme();
  const isReducedMotion = useReducedMotion();
  const [model, setModel] = useState<AvatarModel>(() => {
    const initial = initialAvatar(clipFor(mood), Date.now());
    return shouldWave ? wave(initial) : initial;
  });

  useEffect(() => {
    setModel((current) => setTarget(current, clipFor(mood), Date.now()));
  }, [mood]);

  useEffect(() => {
    const at = nextChangeAt(model);
    if (at === undefined) {
      return;
    }
    const timer = setTimeout(() => setModel((current) => settle(current, Date.now())), Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [model]);

  const ended = useCallback(
    (clip: Clip | Overlay): void => {
      setModel((current) => clipEnded(current, clip, Date.now()));
      if (clip === "wave") {
        onWaved?.();
      }
    },
    [onWaved],
  );

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={moodLabel(mood, name ?? t`your Sylo`)}
      style={[styles.frame, { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.hedgehogGround }]}
    >
      {model.previous === undefined ? null : <ClipLayer key={`${model.previous}:previous`} clip={model.previous} isStill={isReducedMotion} onEnd={ended} />}
      <FadeIn key={`${model.shown}:${model.since}`} isInstant={model.previous === undefined}>
        <ClipLayer clip={model.shown} isStill={isReducedMotion} onEnd={ended} />
      </FadeIn>
      {model.overlay === undefined ? null : (
        <FadeIn key="overlay" isInstant={false}>
          <ClipLayer clip={model.overlay} isStill={isReducedMotion} onEnd={ended} />
        </FadeIn>
      )}
    </View>
  );
}

function FadeIn({ isInstant, children }: { readonly isInstant: boolean; readonly children: ReactNode }) {
  const opacity = useRef(new Animated.Value(isInstant ? 1 : 0)).current;
  useEffect(() => {
    if (!isInstant) {
      Animated.timing(opacity, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
    }
  }, [isInstant, opacity]);
  return <Animated.View style={[StyleSheet.absoluteFill, { opacity }]}>{children}</Animated.View>;
}

interface ClipLayerProps {
  readonly clip: Clip | Overlay;
  readonly isStill: boolean;
  readonly onEnd: (clip: Clip | Overlay) => void;
}

/** One clip: its still underneath, and its video over it once it plays. A clip with no video, or with motion reduced, is the still alone. */
function ClipLayer({ clip, isStill, onEnd }: ClipLayerProps) {
  const asset = CLIP_ASSETS[clip];
  const isOnce = clip === "wave" || isOneShot(clip);
  const shouldPlay = asset.video !== undefined && !isStill;

  useEffect(() => {
    if (shouldPlay || !isOnce) {
      return;
    }
    const timer = setTimeout(() => onEnd(clip), clip === "wave" ? STILL_WAVE_MS : 0);
    return () => clearTimeout(timer);
  }, [clip, isOnce, onEnd, shouldPlay]);

  return (
    <View style={StyleSheet.absoluteFill}>
      <Image source={asset.poster} style={styles.fill} resizeMode="cover" accessible={false} />
      {shouldPlay && asset.video !== undefined ? <ClipVideo source={asset.video} isLooping={!isOnce} onEnd={() => onEnd(clip)} /> : null}
    </View>
  );
}

function ClipVideo({ source, isLooping, onEnd }: { readonly source: number; readonly isLooping: boolean; readonly onEnd: () => void }) {
  const player = useVideoPlayer(source, (created) => {
    created.loop = isLooping;
    // The clips have no sound, but browsers let a page start a video by itself only when it's muted.
    created.muted = true;
  });
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  useEffect(() => {
    const subscription = player.addListener("playToEnd", () => onEndRef.current());
    // Started once the view is mounted: on the web the player has no element to play in before that.
    player.play();
    // A one-shot that never plays to its end (a decoder that refuses it) must not hold the avatar on it.
    const fallback = isLooping ? undefined : setTimeout(() => onEndRef.current(), ONE_SHOT_LIMIT_MS);
    return () => {
      subscription.remove();
      clearTimeout(fallback);
    };
  }, [player, isLooping]);
  return <VideoView player={player} style={styles.fill} contentFit="cover" nativeControls={false} />;
}

function useReducedMotion(): boolean {
  const [isReduced, setReduced] = useState(false);
  useEffect(() => {
    let isLive = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (isLive) {
          setReduced(value);
        }
      },
      () => undefined,
    );
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      isLive = false;
      subscription.remove();
    };
  }, []);
  return isReduced;
}

const styles = StyleSheet.create({
  frame: { overflow: "hidden", position: "relative" },
  fill: { width: "100%", height: "100%" },
});
