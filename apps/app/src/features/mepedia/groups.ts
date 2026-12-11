/**
 * The five groups the chips and the index use: ten kinds would be a legend nobody reads. Plain data, so what is worked out from the
 * pages (pages/view.ts) can use it without the colours beside it (palette.ts, which hands these on).
 */
import { t } from "@lingui/core/macro";

import { isGuide } from "./guides";
import type { Kind } from "./types";

export type Group = "people" | "places" | "plans" | "work" | "interests" | "guides";
export const GROUPS: { id: Group; label: string; kinds: Kind[] }[] = [
  {
    id: "people",
    get label() {
      return t`People`;
    },
    kinds: ["person", "pet"],
  },
  {
    id: "places",
    get label() {
      return t`Places`;
    },
    kinds: ["place"],
  },
  {
    id: "plans",
    get label() {
      return t`Plans`;
    },
    kinds: ["event", "project", "decision"],
  },
  {
    id: "work",
    get label() {
      return t`Work`;
    },
    kinds: ["work", "org"],
  },
  {
    id: "interests",
    get label() {
      return t`Interests`;
    },
    kinds: ["interest", "concept"],
  },
  // the built-in reference articles (what a Sylo is, what a pod is) are concepts to the store, but they are the product's and not the person's
  {
    id: "guides",
    get label() {
      return t`Guides`;
    },
    kinds: ["concept"],
  },
];

export function groupOf(page: { readonly kind: Kind; readonly name: string }): Group {
  if (isGuide(page)) return "guides";
  return GROUPS.find((g) => g.id !== "guides" && g.kinds.includes(page.kind))!.id;
}
