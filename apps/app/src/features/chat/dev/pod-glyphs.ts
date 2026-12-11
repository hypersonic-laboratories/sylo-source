/**
 * `/chat?state=pod-glyphs`: five pod apps (each naming a glyph of the pack, the way a made app's manifest does) beside the built-in apps, two in the tab bar and three in the
 * sidebar, so the glyphs' size, weight and spacing can be read against the tab glyphs on a phone and a desktop. Only the sample-data build plays it.
 */
import { type AppEntry, placeAdded } from "@sylo/protocol/client/apps";
import { entriesOf, useLocalPlaces } from "@/apps/record";
import { setPodApps, setPodOffered } from "@/apps/registry";
import { podPackGlyphs, whenPodPack } from "@/design/glyphs/pod-glyph";
import type { DevStates } from "./types";

const APPS = [
  ["a-timer", "Timer", "timer"],
  ["a-usage", "Usage", "gauge"],
  ["a-habits", "Habits", "check-circle"],
  ["a-weather", "Weather", "cloud-rain"],
  ["a-journal", "Journal", "notebook"],
] as const;

export const DEV: DevStates = {
  "pod-glyphs": () => {
    setPodOffered(true);
    // listed once the glyph pack is in, as the sync lists them (usePodBundlesSync)
    whenPodPack(() => setPodApps(APPS.map(([id, name, glyph]) => ({ id, name, kind: "view", source: { kind: "own" }, glyphs: podPackGlyphs(glyph) }))));
    // the bar keeps Main chat, Things and Feed and takes the first two apps; the rest of the built-ins and the other apps are in the sidebar
    const bar = new Set(["chat", "tasks", "feed"]);
    const base: AppEntry[] = entriesOf(undefined).map((entry) => ({ ...entry, place: bar.has(entry.app) ? ("tab" as const) : ("sidebar" as const) }));
    useLocalPlaces.getState().set(APPS.reduce<AppEntry[]>((entries, [id]) => placeAdded(entries, id, 5), base));
  },
};
