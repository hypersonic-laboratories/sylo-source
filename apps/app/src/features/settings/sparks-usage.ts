/**
 * What this week's Sparks went on: the fixed categories your Sylo books every paid piece of work under (client protocol rules 931 to 934), in the
 * words a person reads, with the colour each draws in the bar, and the week's reading of them. The categories name the kind of work, never what
 * it was about. The sample-data build shows a fixed sample, and the screen says so.
 */
import { t } from "@lingui/core/macro";
import type { SparksRow } from "@sylo/protocol/client/frames";
import { create } from "zustand";

import type { Scheme } from "@/design";
import { kindColor } from "../mepedia/palette";
import type { Kind } from "../mepedia/types";

export type UsageRow = { category: SparksRow; sparks: number };
/** One Hub app's Sparks in the week: its id (the app's, which the person's record names) and whole Sparks. */
export type UsageApp = { app: string; sparks: number };

/**
 * What a person is told each row is, one short line each: the kind of work and nothing of its contents. `apps` is the work the apps added from the Hub did, whatever
 * kind it was; `connectors` is the person's connected accounts. The words keep the two apart: "Hub apps" and "Connected apps", and each line says whose they are.
 */
export function categoryWords(category: SparksRow): { label: string; line: string } {
  switch (category) {
    case "chat":
      return { label: t`Chat`, line: t`Replies and requests` };
    case "tasks":
      return { label: t`Background tasks`, line: t`Errands, routines, reminders` };
    case "uncensored":
      return { label: t`Uncensored`, line: t`Replies in Uncensored chats` };
    case "browser":
      return { label: t`Browser`, line: t`Browser time and tasks` };
    case "images":
      return { label: t`Images`, line: t`Pictures made for you` };
    case "video":
      return { label: t`Video`, line: t`Videos made for you` };
    case "calls":
      return { label: t`Phone calls`, line: t`Calls and their minutes` };
    case "mepedia":
      return { label: t`Mepedia`, line: t`Reading and writing pages` };
    case "imports":
      return { label: t`Imports`, line: t`Memories brought in` };
    case "feed":
      return { label: t`Feed`, line: t`Stories and pictures` };
    case "connectors":
      return { label: t`Connected apps`, line: t`Work through accounts you connected` };
    case "music":
      return { label: t`Music`, line: t`Songs your Sylo made for you` };
    case "apps":
      return { label: t`Hub apps`, line: t`Work done by apps you added` };
    case "other":
      return { label: t`Other`, line: t`Everything else` };
  }
}

/** The data-viz hue each category draws: Mepedia's own palette, so the two bars read as one family. `other` takes the quiet grey. */
const HUE: Record<Exclude<SparksRow, "apps" | "music" | "uncensored">, Kind | undefined> = {
  chat: "event",
  tasks: "project",
  browser: "org",
  images: "concept",
  video: "work",
  calls: "decision",
  mepedia: "person",
  imports: "place",
  feed: "interest",
  connectors: "pet",
  other: undefined,
};

/** The Hub apps' own colour, a slate blue (hsl 205, low saturation) that none of Mepedia's ten vivid kinds draws, light then dark. */
const APPS_HUE = { light: "#547B96", dark: "#84A8C2" } as const;

/** Music's own colour, a dusky rose that none of the ten kinds draws, light then dark. */
const MUSIC_HUE = { light: "#A8527F", dark: "#D58FB6" } as const;

/** Uncensored's own colour, a deep violet that none of the ten kinds draws, light then dark. */
const UNCENSORED_HUE = { light: "#6B5BA8", dark: "#A79BDB" } as const;

/** The colour of a row's slice and dot, or undefined for `other`, which takes the theme's tertiary grey. */
export function categoryColor(category: SparksRow, scheme: Scheme): string | undefined {
  if (category === "uncensored") return UNCENSORED_HUE[scheme];
  if (category === "apps") return APPS_HUE[scheme];
  if (category === "music") return MUSIC_HUE[scheme];
  const hue = HUE[category];
  return hue === undefined ? undefined : kindColor(hue, scheme);
}

/** What a row says of its share of the week: the words on screen and the words read aloud. */
export type UsageShare = { text: string; spoken: string };

/**
 * Each row's share of the week, as the exact share rounded to the nearest whole percent, so every percent shown is within 0.5 of the truth and is close to
 * the row's slice of the bar. A row under 1% reads "<1%" (never 0%, never 1% it did not earn), a row just under all of it reads ">99%" (never 100% unless it is
 * the whole week), and no points are moved from one row to another, so the
 * percents need not add to 100.
 */
export function sharesOf<T extends { readonly sparks: number }>(rows: readonly T[]): UsageShare[] {
  const total = rows.reduce((sum, row) => sum + row.sparks, 0);
  return rows.map((row) => {
    const exact = total > 0 ? (row.sparks / total) * 100 : 0;
    if (exact < 1) return { text: "<1%", spoken: t`under 1 percent` };
    // Rounding must not hand a row the whole week it did not use: just under 100% reads ">99%".
    if (exact < 100 && Math.round(exact) >= 100) return { text: ">99%", spoken: t`over 99 percent` };
    const whole = Math.round(exact);
    return { text: `${whole}%`, spoken: t`${whole} percent` };
  });
}

/** One line of the apps page: an app, its Sparks this week and its share of the apps' Sparks. */
export type AppUsageRow = { app: string; name: string; page: string | undefined; sparks: number; share: UsageShare };

/** The apps page's lines: the apps the answer names, in its order (largest first), each with its name, its Hub page where it has one, and its share of the apps' Sparks. */
export function appRowsOf(apps: readonly UsageApp[], face: (app: string) => { name: string; page: string | undefined }): AppUsageRow[] {
  const shares = sharesOf(apps);
  return apps.map((each, i) => ({ app: each.app, ...face(each.app), sparks: each.sparks, share: shares[i] ?? { text: "", spoken: "" } }));
}

export type UsageReading =
  /** Nothing asked yet. */
  | { state: "idle" }
  /** Asked, not answered yet. */
  | { state: "loading" }
  /** Your Sylo is older than the categories (or can't say), so the screen shows only the total. */
  | { state: "unsupported" }
  | { state: "ready"; used: number; rows: readonly UsageRow[]; apps: readonly UsageApp[] };

type UsageStore = {
  reading: UsageReading;
  set: (reading: UsageReading) => void;
  /** Sign-out: the last person's week by kind of work goes with them. */
  reset: () => void;
};

export const useUsageStore = create<UsageStore>()((set) => ({
  reading: { state: "idle" },
  set: (reading) => set({ reading }),
  reset: () => set({ reading: { state: "idle" } }),
}));

/** The sample-data build's Hub apps: what the apps row below is made of. */
export const SAMPLE_APPS: readonly UsageApp[] = [
  { app: "meeting-notes", sparks: 310_000 },
  { app: "podcast-clips", sparks: 140_000 },
  { app: "receipt-box", sparks: 50_000 },
];

/** The sample-data build's week: 5.2M Sparks, as the sample plan's, shared out as an ordinary week might be. */
export const SAMPLE_USAGE: readonly UsageRow[] = [
  { category: "chat", sparks: 1_900_000 },
  { category: "mepedia", sparks: 800_000 },
  { category: "browser", sparks: 600_000 },
  { category: "tasks", sparks: 600_000 },
  { category: "apps", sparks: SAMPLE_APPS.reduce((sum, each) => sum + each.sparks, 0) },
  { category: "images", sparks: 420_000 },
  { category: "calls", sparks: 260_000 },
  { category: "feed", sparks: 90_000 },
  { category: "connectors", sparks: 30_000 },
];
