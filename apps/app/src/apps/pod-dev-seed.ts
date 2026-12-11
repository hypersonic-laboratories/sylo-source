/**
 * Dev only (the sample-data build): `?seed=pod` (the `seed` parameter, handed in) on Manage apps, Apps, skills & souls and an item's page fills the registry with made, Hub, GitHub and file apps, skills and souls,
 * so every row and state can be looked at without a pod. It never runs in a shipped build (`__DEV__` and the sample data are both off there).
 */
import { useEffect } from "react";
import { MOCK } from "@/api/config";
import { seededRemote } from "./music/dev-seed";
import { setPodApps, setPodBuiltins, setPodOffered, setPodOthers } from "./pod-apps";
import { registryOf } from "./pod-bundles-sync";

const base = { subtitle: "x", version: 1, hash: "a".repeat(64), outside: false } as const;
const ITEMS = [
  { ...base, id: "usage", kind: "app", title: "Claude usage", source: "made", label: "Made by your Sylo" },
  { ...base, id: "eats", kind: "app", title: "Eats", source: "made", label: "Made by your Sylo" },
  { ...base, id: "habits", kind: "app", title: "Habits", source: "hub", label: "From the Hub" },
  { ...base, id: "trips", kind: "app", title: "Trips", source: "github", label: "github.com/example/trips" },
  { ...base, id: "brief", kind: "skill", title: "Morning brief", source: "hub", label: "From the Hub" },
  { ...base, id: "gentle", kind: "soul", title: "Gentle", source: "hub", label: "From the Hub", active: true },
  { ...base, id: "dry", kind: "soul", title: "Dry wit", source: "file", label: "A file" },
] as const;

/** Fills the registry for `?seed=pod`; says whether `?seed=music-remote` asks the Apps screen to show Music as a browser's companion sees it. */
export function useDevSeed(seed: string | undefined): boolean {
  useEffect(() => {
    if (!__DEV__ || !MOCK || seed !== "pod") return;
    const { apps, others } = registryOf({ type: "bundles", on: true, items: [...ITEMS] } as never);
    setPodOffered(true);
    setPodApps(apps);
    setPodOthers(others);
    setPodBuiltins(
      [
        { id: "plan-trip", title: "Plan a trip", subtitle: "Flights, stays and a day-by-day plan.", off: false, replaced: false },
        { id: "inbox-zero", title: "Clear the inbox", subtitle: "Sorts mail and drafts replies.", off: true, replaced: false },
        { id: "taxes", title: "Taxes", subtitle: "Gathers what a return needs.", off: false, replaced: true },
      ],
      true,
    );
  }, [seed]);
  return seededRemote(seed);
}
