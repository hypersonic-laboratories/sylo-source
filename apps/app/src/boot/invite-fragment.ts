// An invite link opened in the web build (`/i#…` or `/g#…`, the people spec, rules 21 to 23): its fragment is the invite's secret, so it is taken
// out of the address before the router exists. The router would otherwise read it (useLinking's first state reads pathname + search + hash),
// put it in the route's params (`#`), write it into the tab's saved history (`sylo.memoryHistory`, the patched createMemoryHistory) and put it
// back in the address on its first replace. So the web's entry (./start.web.ts) calls `takeInviteFragment` first thing:
//
// - a person's invite (`/i#…`): the fragment is held in memory, in one slot on the global object, for the invite screen to take once
//   (features/people/invite-link.ts `takeOpenedInvite`); a slot nobody took goes after HELD_MS;
// - a group's (`/g#…`): nothing is kept (rule 23: nothing after its `#` is read), only that it was one;
// - either way the address loses its fragment at once, with the router's own history state kept as it was;
// - and any saved history entry from before this that carries a fragment on an invite route is scrubbed.
//
// This file imports nothing: it runs on the page's critical path (boot/entry-graph.guard.test.ts).

/** The routes an invite link opens, as features/people/invite-link.ts names them. */
const ROUTES = ["/i", "/g"] as const;
/** How long a person's invite waits for its screen before it goes: a link opened is shown at once, or never. */
export const HELD_MS = 30_000;
/** The patched createMemoryHistory's key in the tab's session storage (patches/expo-router@57.0.24.patch). */
export const HISTORY_KEY = "sylo.memoryHistory";
/** The one global slot the held invite is in. */
export const SLOT = Symbol.for("sylo.entryInvite");

export interface EntryInvite {
  readonly route: (typeof ROUTES)[number];
  /** The fragment, `#` and all, for a person's invite; none for a group's. */
  readonly fragment?: string;
}

export interface EntryWindow {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string };
  readonly history: { readonly state: unknown; replaceState(data: unknown, unused: string, url: string): void };
  readonly sessionStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined;
}

type Holder = { [SLOT]?: EntryInvite | undefined };

/** Whether a saved path is an invite route carrying anything after its `#`. */
function carriesFragment(path: unknown): boolean {
  return typeof path === "string" && ROUTES.some((route) => path.startsWith(`${route}#`) || (path.startsWith(`${route}?`) && path.includes("#")));
}

/** Takes an invite link's fragment out of the address and the tab's saved history, holding a person's invite for its screen. */
export function takeInviteFragment(win: EntryWindow, holder: object = globalThis, later: (run: () => void, ms: number) => unknown = setTimeout): void {
  scrubSaved(win);
  const { pathname, search, hash } = win.location;
  const route = ROUTES.find((each) => each === pathname);
  if (route === undefined || hash === "" || hash === "#") {
    return;
  }
  const held: EntryInvite = route === "/i" ? { route, fragment: hash } : { route };
  (holder as Holder)[SLOT] = held;
  // the router's own state for this entry stays: only the address changes
  win.history.replaceState(win.history.state, "", `${pathname}${search}`);
  later(() => {
    if ((holder as Holder)[SLOT] === held) {
      (holder as Holder)[SLOT] = undefined;
    }
  }, HELD_MS);
}

/** The invite held for its screen, once: a second call gives nothing. */
export function takeEntryInvite(holder: object = globalThis): EntryInvite | undefined {
  const held = (holder as Holder)[SLOT];
  (holder as Holder)[SLOT] = undefined;
  return held;
}

/** Drops the saved history entries an earlier build wrote with an invite's fragment in them. */
function scrubSaved(win: EntryWindow): void {
  try {
    const raw = win.sessionStorage?.getItem(HISTORY_KEY);
    if (raw === null || raw === undefined || !raw.includes("#")) {
      return;
    }
    const saved = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(saved.items)) {
      return;
    }
    const items = saved.items as { path?: unknown; state?: unknown }[];
    const clean = items.filter((item) => !carriesFragment(item?.path) && !JSON.stringify(item?.state ?? null).includes('"#"'));
    if (clean.length !== items.length) {
      win.sessionStorage?.setItem(HISTORY_KEY, JSON.stringify({ ...saved, items: clean }));
    }
  } catch {
    // storage refused or not ours to read: nothing to scrub
  }
}
