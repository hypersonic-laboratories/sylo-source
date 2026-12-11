/**
 * The one switch between the filmed creatures (presence/media) and the drawn rig (presence/rig). Everyone reads it here.
 *
 *   const art = useCreatureArt();     // "filmed" | "drawn", live (the lab's switch re-renders every creature)
 *   if (creatureArt() === "filmed") …  // outside React
 *
 * The release says which (`RELEASE.creatureArt`). A dev build can set EXPO_PUBLIC_SYLO_CREATURE_ART=drawn|filmed for the whole build, and
 * the lab's live switch beats both while the app runs. Release builds read the release alone.
 */
import { Platform } from "react-native";
import { create } from "zustand";

import { RELEASE } from "../../release";
import { mediaOn } from "./plan";

export type CreatureArt = "filmed" | "drawn";

const isDev = typeof __DEV__ !== "undefined" && __DEV__;

function parse(value: string | undefined): CreatureArt | null {
  return value === "filmed" || value === "drawn" ? value : null;
}

/** The build's own choice: the release's, or a dev build's env over it. */
const BUILD: CreatureArt = (isDev ? parse(process.env.EXPO_PUBLIC_SYLO_CREATURE_ART) : null) ?? RELEASE.creatureArt;

const useOverride = create<{ art: CreatureArt | null }>(() => ({ art: null }));

/** The art every creature draws with, outside React. */
export function creatureArt(): CreatureArt {
  return (isDev ? useOverride.getState().art : null) ?? BUILD;
}

/** The art every creature draws with; re-renders when the lab flips it. */
export function useCreatureArt(): CreatureArt {
  const override = useOverride((s) => s.art);
  return (isDev ? override : null) ?? BUILD;
}

/** Dev only (the lab): draw every creature filmed or drawn until the app restarts; null goes back to the build's choice. */
export function setCreatureArtOverride(art: CreatureArt | null) {
  if (!isDev) return;
  useOverride.setState({ art });
}

/** The lab's switch reads which way it is set. */
export function useCreatureArtOverride(): CreatureArt | null {
  return useOverride((s) => s.art);
}

/** What a filmed creature sits on: its own transparent cut-out, or the theme's pill (`RELEASE.creatureMedia`). */
export type CreatureMedia = "clear" | "pill";

function parseMedia(value: string | undefined): CreatureMedia | null {
  return value === "clear" || value === "pill" ? value : null;
}

const BUILD_MEDIA: CreatureMedia = (isDev ? parseMedia(process.env.EXPO_PUBLIC_SYLO_CREATURE_MEDIA) : null) ?? RELEASE.creatureMedia;

const useMediaOverride = create<{ media: CreatureMedia | null }>(() => ({ media: null }));

/** The media every filmed creature draws with, outside React. */
export function creatureMedia(): CreatureMedia {
  return mediaOn(Platform.OS, (isDev ? useMediaOverride.getState().media : null) ?? BUILD_MEDIA);
}

/** The media every filmed creature draws with; re-renders when the lab flips it. */
export function useCreatureMedia(): CreatureMedia {
  const override = useMediaOverride((s) => s.media);
  return mediaOn(Platform.OS, (isDev ? override : null) ?? BUILD_MEDIA);
}

/** Dev only (the lab): clear or pill for every filmed creature until the app restarts; null goes back to the build's choice. */
export function setCreatureMediaOverride(media: CreatureMedia | null) {
  if (!isDev) return;
  useMediaOverride.setState({ media });
}

/** The lab's switch reads which way it is set. */
export function useCreatureMediaOverride(): CreatureMedia | null {
  return useMediaOverride((s) => s.media);
}
