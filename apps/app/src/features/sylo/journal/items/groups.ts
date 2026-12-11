/**
 * The groups an item's work came from, as the Journal's charts and legends draw them: Chat, Tasks, Routines, Remote, Apps, Imports and Calls, each its own
 * hue, and Other, which is the one grey (client protocol, rule 1048 counts a day's items by group and, inside Apps, by hub app). A chart names the groups that matter
 * for the period it shows (at least 6% of it, at most six) and folds the rest into Other, which opens to say what is in it.
 *
 * Hues are the Journal's own tokens, one for light and one for dark, chosen so no two groups share a family and grey belongs to Other alone.
 */
import { t } from "@lingui/core/macro";
import { groupOf, type ItemGroup, itemGroups, type JournalItemWire, MAX_DAY_APPS } from "@sylo/protocol/client/journal-items";

export type { ItemGroup };
export type Counts = Partial<Record<ItemGroup, number>>;
export type StackId = ItemGroup | "other";
/** What a day, a part or a period holds of the Apps group, by hub app (`a-` and the app's id), the busiest few: the wire's `apps`. */
export type AppCounts = Readonly<Record<string, number>>;

export type GroupLook = {
  readonly id: StackId;
  readonly name: string;
  /** The group as one item says it ("Task"), where `name` is the plural a chart says. */
  readonly one: string;
  /** One word in a legend chip. */
  readonly short: string;
  readonly light: string;
  readonly dark: string;
  /** What a screen reader says after a count ("3 from chat"). */
  readonly from: string;
  readonly icon: { readonly ios: string; readonly android: string; readonly web: string };
};
const ic = (ios: string, material: string) => ({ ios, android: material, web: material });

export const GROUPS: readonly GroupLook[] = [
  {
    id: "chat",
    get name() {
      return t`Chat`;
    },
    get one() {
      return t`Chat`;
    },
    get short() {
      return t`Chat`;
    },
    light: "#2F7EC0",
    dark: "#5FA8E8",
    from: "chat",
    icon: ic("bubble.left", "chat_bubble"),
  },
  {
    id: "tasks",
    get name() {
      return t`Tasks`;
    },
    get one() {
      return t`Task`;
    },
    get short() {
      return t`Tasks`;
    },
    light: "#2E9D6B",
    dark: "#43C187",
    from: "tasks",
    icon: ic("checklist", "checklist"),
  },
  {
    id: "remote",
    get name() {
      return t`Code`;
    },
    get one() {
      return t`Code`;
    },
    get short() {
      return t`Code`;
    },
    light: "#A56EDC",
    dark: "#C9AAF5",
    from: "Code",
    icon: ic("desktopcomputer", "desktop_windows"),
  },
  {
    id: "routine",
    get name() {
      return t`Routines`;
    },
    get one() {
      return t`Routine`;
    },
    get short() {
      return t`Routines`;
    },
    light: "#372FB0",
    dark: "#8087FF",
    from: "routines",
    icon: ic("clock.arrow.circlepath", "update"),
  },
  {
    id: "app",
    get name() {
      return t`Apps`;
    },
    get one() {
      return t`App`;
    },
    get short() {
      return t`Apps`;
    },
    light: "#E08A12",
    dark: "#FAAD40",
    from: "apps",
    icon: ic("square.grid.2x2", "apps"),
  },
  {
    id: "import",
    get name() {
      return t`Imports`;
    },
    get one() {
      return t`Import`;
    },
    get short() {
      return t`Imports`;
    },
    light: "#12A39B",
    dark: "#3CCBC2",
    from: "imports",
    icon: ic("square.and.arrow.down", "download"),
  },
  {
    id: "call",
    get name() {
      return t`Calls`;
    },
    get one() {
      return t`Call`;
    },
    get short() {
      return t`Calls`;
    },
    light: "#D8512D",
    dark: "#FF7F52",
    from: "calls",
    icon: ic("phone", "call"),
  },
  {
    id: "other",
    get name() {
      return t`Other`;
    },
    get one() {
      return t`Other`;
    },
    get short() {
      return t`Other`;
    },
    light: "#A9A69F",
    dark: "#7A7873",
    from: "other",
    icon: ic("ellipsis", "more_horiz"),
  },
];
export const GROUP_BY: Readonly<Record<StackId, GroupLook>> = Object.fromEntries(GROUPS.map((g) => [g.id, g])) as Record<StackId, GroupLook>;

export const countOf = (counts: Counts, id: ItemGroup): number => counts[id] ?? 0;
export const totalOf = (counts: Counts): number => itemGroups.reduce((sum, id) => sum + countOf(counts, id), 0);
export function sumCounts(list: readonly Counts[]): Counts {
  const out: Partial<Record<ItemGroup, number>> = {};
  for (const c of list) for (const id of itemGroups) if (c[id]) out[id] = (out[id] ?? 0) + (c[id] ?? 0);
  return out;
}
export const groupOfItem = (item: Pick<JournalItemWire, "source">): ItemGroup => groupOf(item.source?.app);

/** What a bar or a tile holds, by group. An item counts once, however many times it repeated. */
export function countItems(items: readonly Pick<JournalItemWire, "source">[]): Counts {
  const out: Partial<Record<ItemGroup, number>> = {};
  for (const item of items) {
    const id = groupOfItem(item);
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

/** The hub apps' work in a list of items, by app (items of any other group say nothing here). */
export function countApps(items: readonly Pick<JournalItemWire, "source">[]): AppCounts {
  const out: Record<string, number> = {};
  for (const item of items) {
    const app = item.source?.app;
    if (app !== undefined && groupOf(app) === "app") out[app] = (out[app] ?? 0) + 1;
  }
  return out;
}

/** The busiest few apps, as the wire names them at most (`MAX_DAY_APPS`). */
export function busiestApps(apps: AppCounts, keep = MAX_DAY_APPS): AppCounts {
  return Object.fromEntries(
    Object.entries(apps)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, keep),
  );
}

/** App counts added together. */
export function sumApps(list: readonly (AppCounts | undefined)[]): AppCounts {
  const out: Record<string, number> = {};
  for (const apps of list) for (const [id, n] of Object.entries(apps ?? {})) out[id] = (out[id] ?? 0) + n;
  return out;
}

/** The apps named in the Apps group, busiest first (ties by id), and how much of the group they leave unnamed (each day names only its busiest few). */
export function namedApps(
  apps: AppCounts,
  appGroupTotal: number,
): { readonly list: readonly { readonly id: string; readonly n: number }[]; readonly rest: number } {
  const list = Object.entries(apps)
    .map(([id, n]) => ({ id, n }))
    .filter((a) => a.n > 0)
    .sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
  return { list, rest: Math.max(0, appGroupTotal - list.reduce((sum, a) => sum + a.n, 0)) };
}

/** One slice of a stack and its legend: a group, or Other with the groups it folds. */
export type Slice = { readonly id: StackId; readonly n: number; readonly members?: readonly ItemGroup[] };

/**
 * The slices a period is drawn in, biggest first with Other last: every group that holds at least `floor` of the period's items, at most `keep` of
 * them; the rest fold into Other (a lone small group keeps its own name, there is nothing to fold it with).
 */
export function slicesOf(totals: Counts, keep = 6, floor = 0.06): Slice[] {
  const ranked = itemGroups.filter((id) => countOf(totals, id) > 0).sort((a, b) => countOf(totals, b) - countOf(totals, a));
  const all = ranked.reduce((sum, id) => sum + countOf(totals, id), 0) || 1;
  const named = ranked.filter((id, i) => i < keep && countOf(totals, id) / all >= floor);
  const rest = ranked.filter((id) => !named.includes(id));
  if (rest.length <= 1) return ranked.map((id) => ({ id, n: countOf(totals, id) }));
  return [...named.map((id) => ({ id, n: countOf(totals, id) })), { id: "other", n: rest.reduce((sum, id) => sum + countOf(totals, id), 0), members: rest }];
}

/** The stacking order, bottom to top: the registry's order, Other on top. */
export const stackOrder = (slices: readonly Slice[]): Slice[] => [
  ...slices.filter((s) => s.id !== "other").sort((a, b) => GROUPS.findIndex((g) => g.id === a.id) - GROUPS.findIndex((g) => g.id === b.id)),
  ...slices.filter((s) => s.id === "other"),
];
export const countIn = (counts: Counts, slice: Slice): number =>
  slice.members ? slice.members.reduce((sum, id) => sum + countOf(counts, id), 0) : slice.id === "other" ? 0 : countOf(counts, slice.id);
