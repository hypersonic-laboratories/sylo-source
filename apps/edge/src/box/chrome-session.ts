// The edge's half of the session with a paired Chrome, kept in the object's storage so a restart of the object does not end it (the browser-box spec, the
// session record). The extension keeps its half for as long as its worker lives: the same worker comes back with the same `start` and lists its views. What the
// edge knew of that worker (its views and who holds each, the windows its tasks work in, what the Chrome speaks) was memory only, so an object that restarted
// under the same worker treated every view the worker listed as an orphan and closed it. One record per Chrome, by its link's host id.
//
// A view of the record is the view itself, and a held one is the person's lease on the browser: the phone's connections and the Chrome's link
// only attach to it and detach from it (`phoneAway`, `chromeAway`), so no order of their losses decides the hold. What the Chrome should have, every view with its
// holder and shape and every live window, is told to it whole (`desired`) at each admission and after each end, so nothing is owed and no close can be lost.
//
// All reads and writes are synchronous (`Kept` is the object's key-value store), so every decision here is made in one turn and cannot be torn by a restart.
// Sockets, timers and the sealed relay stay in memory and are rebuilt from the record.
import { type Desired, MAX_DESIRED } from "@sylo/protocol/box/desired";
import type { ViewEndReason } from "@sylo/protocol/client/frames";
import type { Kept } from "./life.ts";

/** Why a view of the person's Chrome ended, as the session knows it: what the app is told is chosen from this (`wireReason`). */
export type EndWhy = "person" | "task_ended" | "window_gone" | "chrome_exit" | "expired" | "refused";

/** One view the edge offered a device, and who holds the browser from it: with the person holding, their lease. */
export interface SessionView {
  readonly runId: string;
  /** The window it shows; none says the browser's first window. */
  readonly window?: string;
  readonly holder: "person" | "sylo";
  /** The phone's viewport as `WxH`, from its last `view_open`, which the Chrome lays the page out for. */
  readonly shape?: string;
  /** Since when (ms) no phone is attached to it; none while one is. */
  readonly phoneAway?: number;
  /** Since when (ms) the Chrome's link it was served on has been away; none while it stands. */
  readonly chromeAway?: number;
  /** A browser under a web grant opened it: never a device's lease, whoever holds it, so no phone of the person's is offered it again. */
  readonly viaGrant?: true;
}

/** A live task's claim on a window: a task that ended has none, and the window is not in the desired state. */
export interface SessionWindow {
  /** The window's name; null is the first window (`w1`), which a call without `window` works in. */
  readonly window: string | null;
}

export interface ChromeSession {
  /** The worker admitted last. */
  readonly start: string;
  /** It keeps the answer to each call by its id. */
  readonly calls: boolean;
  /** It resumes views and reads the edge's `resumed` list (it said `resumes` at admission): an extension that does not is served as before. */
  readonly resumes?: true;
  /** It applies the edge's desired state (it said `desired` at admission): one that does not is told no state and is asked to close what ends, as before. */
  readonly desired?: true;
  /** How many desired states the edge has told this Chrome: each carries the next, so the extension knows which is newest. It rises through a restart of the edge. */
  readonly seq?: number;
  /** When it was last admitted: a record of a Chrome not admitted for `STALE_MS` is dropped. */
  readonly seen?: number;
  /** The browser-box minor it said at the bridge's hello: a hint, refreshed at each hello. */
  readonly minor?: number;
  readonly views: { readonly [viewId: string]: SessionView };
  readonly windows: { readonly [runId: string]: SessionWindow };
  /** The first window is gone in this start: no task is given it again. */
  readonly firstGone?: true;
  /** Why the last views ended, newest last. */
  readonly whys?: readonly { readonly view: string; readonly why: EndWhy; readonly at: number }[];
}

/** How many reasons are remembered. */
export const MAX_WHYS = 20;
/** The most views one Chrome's record holds (the browser lists at most this many). */
const MAX_VIEWS = 64;
/** The most paired Chromes whose records are kept; the one admitted longest ago goes first. */
const MAX_HOSTS = 32;
/** A record of a Chrome not admitted for this long (thirty days) is dropped: its grant is gone or it is never coming back. */
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const INDEX_KEY = "chrome.sessions";
const key = (host: string): string => `chrome.session.${host}`;

/** What the edge learns at an admission, and decides from the record. */
export interface AdmitInput {
  readonly start: string;
  readonly calls: boolean;
  /** Whether the extension said it resumes views (`resumes` in its admission). */
  readonly resumes: boolean;
  /** Whether the extension said it applies the desired state (`desired` in its admission). */
  readonly desired?: boolean;
  /** The views the extension lists; none when it listed none at all (an extension that keeps no views). */
  readonly listed: readonly string[] | undefined;
  /** The windows the extension lists; none when it listed none at all (an extension that does not say): the claims of a worker that has gone are then dropped, not carried. */
  readonly windows?: readonly string[] | undefined;
  readonly now: number;
}

/** A view of the record that an admission ended, and why: its lease, if it was one, is over. */
export interface GoneView {
  readonly id: string;
  readonly view: SessionView;
  readonly why: EndWhy;
}

export interface Admission {
  /** The same worker came back to an extension that resumes: its record is kept and served again. */
  readonly resumed: boolean;
  /** Listed views the record has. */
  readonly keep: readonly string[];
  /** Views the record had that the extension no longer lists, or that belong to another worker: over, and told so (the person's hold of one is handed back). */
  readonly gone: readonly GoneView[];
}

/**
 * The decision at an admission, and the record after it. Pure.
 *
 * - the same `start`: the record is kept, and so are its windows; only `calls` is refreshed. Each listed view the record has is served again; one the extension no
 *   longer lists is over (`expired`: its run goes on, and the phone asks again). What it lists that the record lacks is left out of the desired state, which closes it. Only an extension that resumes
 *   is told what was resumed and the desired state (`resumed`).
 * - a new `start` (a real Chrome or worker exit): the views of the old worker are dropped, with no call to a worker that is gone (they end as `chrome_exit`). The windows of live tasks are carried over (`Windows.reconcile` then filters them by the browser's own list) and so is the
 *   minor, as a hint.
 */
export function decide(prev: ChromeSession | undefined, input: AdmitInput): { readonly next: ChromeSession; readonly admission: Admission } {
  const same = prev !== undefined && prev.start === input.start;
  const resumed = same && input.resumes;
  const listed = input.listed ?? [];
  // (the same worker keeps the views it lists, whether or not it says it resumes: an older extension's views paused through a blink as they always did)
  const had: ChromeSession["views"] = same ? prev.views : {};
  const keep = listed.filter((id) => id in had);
  const views: { [viewId: string]: SessionView } = Object.fromEntries(keep.map((id) => [id, had[id] as SessionView]));
  // (a view the same worker no longer lists is over, but its run goes on: the phone asks again for the run's window, `expired`)
  const why: EndWhy = same ? "expired" : "chrome_exit";
  const gone = Object.entries(prev?.views ?? {})
    .filter(([id]) => !(id in views))
    .map(([id, view]) => ({ id, view, why }));
  const whys = [...(prev?.whys ?? []), ...gone.map((each) => ({ view: each.id, why, at: input.now }))].slice(-MAX_WHYS);
  const next = afterAdmit(prev, input, { views, whys });
  return { next, admission: { resumed, keep, gone } };
}

/** The record after an admission: what the worker carries over, with the views and the reasons already decided. */
function afterAdmit(
  prev: ChromeSession | undefined,
  input: AdmitInput,
  parts: Pick<ChromeSession, "views"> & { readonly whys: NonNullable<ChromeSession["whys"]> },
): ChromeSession {
  const { views, whys } = parts;
  const same = prev !== undefined && prev.start === input.start;
  // A new worker keeps the claims of the windows it lists, and none when it lists none: the first window's mark is a start's own.
  const windows = Object.fromEntries(Object.entries(liveClaims(prev?.windows ?? {})).filter(([, claim]) => same || carried(claim, input.windows)));
  return {
    start: input.start,
    calls: input.calls,
    seen: input.now,
    ...(input.resumes ? { resumes: true as const } : {}),
    ...(input.desired === true ? { desired: true as const } : {}),
    ...(prev?.seq === undefined ? {} : { seq: prev.seq }),
    ...(prev?.minor === undefined ? {} : { minor: prev.minor }),
    views,
    windows,
    ...(same && prev.firstGone === true ? { firstGone: true as const } : {}),
    ...(whys.length === 0 ? {} : { whys }),
  };
}

/** Whether the claim of a worker that has gone is carried to the new one: the window is one the new worker lists. */
function carried(claim: SessionWindow, listed: readonly string[] | undefined): boolean {
  return listed?.includes(claim.window ?? "w1") === true;
}

/** The live claims of a record: one an earlier edge marked ended (a close it still owed) is no claim, and the desired state closes its window. */
function liveClaims(windows: { readonly [runId: string]: SessionWindow }): { [runId: string]: SessionWindow } {
  return Object.fromEntries(
    Object.entries(windows).flatMap(([runId, claim]) => ((claim as { readonly run?: unknown }).run === "ended" ? [] : [[runId, { window: claim.window }]])),
  );
}

/** Since when nobody has attached to the view: the phone or the Chrome, whichever went first; none while both are there. */
export function awaySince(view: SessionView): number | undefined {
  const times = [view.phoneAway, view.chromeAway].filter((each): each is number => each !== undefined);
  return times.length === 0 ? undefined : Math.min(...times);
}

const SHAPE = /^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/;
const WINDOW_ID = /^[A-Za-z0-9_-]{1,96}$/;

function isSession(value: unknown): value is ChromeSession {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Partial<Record<keyof ChromeSession, unknown>>;
  return (
    typeof record.start === "string" &&
    typeof record.calls === "boolean" &&
    typeof record.views === "object" &&
    record.views !== null &&
    typeof record.windows === "object" &&
    record.windows !== null
  );
}

/**
 * The wire reason a view's end is told to the device (client protocol 1.152 names `window_gone` and `chrome_exit`; the codec writes them as `ended` and
 * `expired` to a connection that is older).
 */
export function wireReason(why: EndWhy): ViewEndReason {
  switch (why) {
    case "person":
      return "closed";
    case "window_gone":
    case "chrome_exit":
    case "expired":
      return why;
    default:
      return "ended";
  }
}

/** The sessions of the paired Chromes, one record each in the object's storage. */
export class ChromeSessions {
  readonly #kept: Kept;
  /** The windows being opened now, by Chrome: memory only, as the call it brackets is. */
  readonly #opening = new Map<string, number>();
  /** Whether the run waits on the person now (a question, a sign-in, a payment, a hand-over of the browser); undefined says the edge cannot tell yet. */
  readonly #asking: ((runId: string) => boolean | undefined) | undefined;
  /** The asking windows each Chrome was last told (memory only: an admission restates them), so a change is told once and an unchanged recompute tells nothing. */
  readonly #asksTold = new Map<string, string>();

  constructor(kept: Kept, options: { readonly asking?: (runId: string) => boolean | undefined } = {}) {
    this.#kept = kept;
    this.#asking = options.asking;
  }

  get(host: string): ChromeSession | undefined {
    const value = this.#kept.get(key(host));
    return isSession(value) ? value : undefined;
  }

  /** The links that have a record, so an object that restarted finds them. */
  hosts(): readonly string[] {
    const value = this.#kept.get(INDEX_KEY);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  }

  /** The decision at an admission, and the record written from it before anything is told to the extension. */
  admit(host: string, input: AdmitInput): Admission {
    const { next, admission } = decide(this.get(host), input);
    this.#put(host, next);
    this.#prune(host, input.now);
    return admission;
  }

  /** The link is over for good (unlinked, the grant ended): nothing of it is kept. */
  forget(host: string): void {
    this.#asksTold.delete(host);
    this.#kept.delete(key(host));
    this.#kept.put(
      INDEX_KEY,
      this.hosts().filter((id) => id !== host),
    );
  }

  /** The records of Chromes not admitted for thirty days go, and the ones admitted longest ago past `MAX_HOSTS`: the admitted one is never among them. */
  #prune(admitted: string, now: number): void {
    const others = this.hosts()
      .filter((id) => id !== admitted)
      .map((id) => ({ id, seen: this.get(id)?.seen }));
    for (const each of others) {
      if (each.seen !== undefined && now - each.seen > STALE_MS) {
        this.forget(each.id);
      }
    }
    const left = others.filter((each) => this.hosts().includes(each.id)).sort((a, b) => (a.seen ?? 0) - (b.seen ?? 0));
    for (const each of left.slice(0, Math.max(0, left.length + 1 - MAX_HOSTS))) {
      this.forget(each.id);
    }
  }

  /** Whether the record keeps as many views as it can: another would not be recorded, and a blip of the link would release it. */
  full(host: string): boolean {
    return Object.keys(this.get(host)?.views ?? {}).length >= MAX_VIEWS;
  }

  start(host: string): string | undefined {
    return this.get(host)?.start;
  }

  /** The worker last admitted for the link, connected or not: its `start` and whether it answers a repeated call id from what it kept. */
  worker(host: string): { readonly start: string; readonly calls: boolean } | undefined {
    const record = this.get(host);
    return record === undefined ? undefined : { start: record.start, calls: record.calls };
  }

  /** Whether the worker admitted last resumes views. */
  resumes(host: string): boolean {
    return this.get(host)?.resumes === true;
  }

  /** Whether the worker admitted last applies the desired state; one that does not is asked to close what ends, call by call. */
  desires(host: string): boolean {
    return this.get(host)?.desired === true;
  }

  minor(host: string): number | undefined {
    return this.get(host)?.minor;
  }

  setMinor(host: string, minor: number): void {
    this.#update(host, (record) => (record.minor === minor ? record : { ...record, minor }));
  }

  /** A view was offered for a run in a window. */
  openView(host: string, id: string, view: SessionView): void {
    this.#update(host, (record) => {
      if (Object.keys(record.views).length >= MAX_VIEWS && !(id in record.views)) {
        return record;
      }
      return { ...record, views: { ...record.views, [id]: view } };
    });
  }

  /**
   * Who holds the view. A take of a view took the browser from every other view it covers, so writing the person as a holder writes those as Sylo's: every other view
   * of that Chrome for one that holds one view at a time; with `perWindow` (its answer told the holders per window), only the other views of the same window (the first
   * window, for a view opened on none, is a window of its own). Holding one window never lets go of another: no state the Chrome is told lists two holders of a window.
   */
  holder(host: string, id: string, holder: SessionView["holder"], perWindow = false): void {
    this.#update(host, (record) => {
      const taken = record.views[id];
      const covers = (view: SessionView): boolean => !perWindow || view.window === taken?.window;
      const holderOf = (each: string, view: SessionView): SessionView["holder"] => {
        if (each === id) {
          return holder;
        }
        return holder === "person" && covers(view) ? "sylo" : view.holder;
      };
      const views = Object.fromEntries(
        Object.entries(record.views).map(([each, view]) => {
          const next = holderOf(each, view);
          return [each, view.holder === next ? view : { ...view, holder: next }];
        }),
      );
      return id in record.views && Object.entries(views).some(([each, view]) => view !== record.views[each]) ? { ...record, views } : record;
    });
  }

  /** The view's run works in another window now (the one place that changes it: a window opened again): the view, and a hold of it, go with the run. */
  moveView(host: string, id: string, window: string | undefined): void {
    this.#view(host, id, (view) => {
      if (view.window === window) {
        return view;
      }
      const { window: _old, ...rest } = view;
      return window === undefined ? rest : { ...rest, window };
    });
  }

  /** The phone's viewport for the view, from its latest `view_open`. */
  shape(host: string, id: string, shape: string | undefined): void {
    this.#view(host, id, (view) => (shape === undefined || view.shape === shape ? view : { ...view, shape }));
  }

  /** No phone is attached to the view since `since` (the earliest is kept); none says one is attached again. */
  phoneAway(host: string, id: string, since: number | undefined): void {
    this.#view(host, id, (view) => away(view, "phoneAway", since));
  }

  /** The Chrome's link under `start` went away at `since`, for every view of its record (the earliest is kept); none says it is back. */
  chromeAway(host: string, start: string, since: number | undefined): void {
    this.#update(host, (record) => {
      if (record.start !== start) {
        return record;
      }
      const views = Object.fromEntries(Object.entries(record.views).map(([id, view]) => [id, away(view, "chromeAway", since)]));
      return Object.entries(views).every(([id, view]) => view === record.views[id]) ? record : { ...record, views };
    });
  }

  /** A view ended, and why: its lease, if it was one, is over. Nothing is owed the extension: the desired state no longer lists it. */
  end(host: string, id: string, why: EndWhy, now: number): void {
    this.#update(host, (record) => {
      if (!(id in record.views)) {
        return record;
      }
      const { [id]: _view, ...views } = record.views;
      // (the first reason a view ended for is kept: a later end of the same view, from this side of the link, tells nothing new)
      const known = (record.whys ?? []).some((each) => each.view === id);
      const whys = known ? (record.whys ?? []) : [...(record.whys ?? []), { view: id, why, at: now }].slice(-MAX_WHYS);
      return { ...record, views, whys };
    });
  }

  /**
   * The held view of the run in the Chrome its task works in: the person's lease, which a phone that asks for the run's view again is offered. A view a browser under a
   * web grant opened is no lease, and neither is a view of another Chrome than the one that holds the run's window claim.
   */
  leaseOf(runId: string): { readonly host: string; readonly id: string; readonly view: SessionView } | undefined {
    const claimed = this.claimedAt(runId);
    for (const host of this.hosts()) {
      if (claimed !== undefined && claimed !== host) {
        continue;
      }
      for (const [id, view] of Object.entries(this.get(host)?.views ?? {})) {
        if (view.runId === runId && view.holder === "person" && view.viaGrant !== true) {
          return { host, id, view };
        }
      }
    }
    return undefined;
  }

  /** The view of the record with this id, in whichever Chrome's record. */
  viewOf(id: string): { readonly host: string; readonly view: SessionView } | undefined {
    for (const host of this.hosts()) {
      const view = this.get(host)?.views[id];
      if (view !== undefined) {
        return { host, view };
      }
    }
    return undefined;
  }

  /**
   * What the Chrome should have, from its record alone: every view with its holder and shape, and the windows of live tasks (`listed`, at an admission, keeps only the
   * windows the browser says it has, as `Windows.reconcile` will). The extension closes whatever else of Sylo's it has.
   */
  desired(host: string, listed?: readonly string[]): Desired {
    // (each state told is the next in the count: written before it is read back, so two told at once never share one)
    this.#update(host, (kept) => ({ ...kept, seq: (kept.seq ?? 0) + 1 }));
    const record = this.get(host);
    const views = Object.entries(record?.views ?? {}).map(([id, view]) => ({
      id,
      holder: view.holder,
      ...(view.shape !== undefined && SHAPE.test(view.shape) ? { shape: view.shape } : {}),
      // (no phone attached: the Chrome sends no pictures that nothing could show)
      ...(view.phoneAway === undefined ? {} : { attached: false as const }),
    }));
    const claims = Object.entries(liveClaims(record?.windows ?? {}));
    const names = claims.map(([, claim]) => claim.window ?? "w1");
    const windows = [...new Set(names)]
      .filter((name) => listed === undefined || listed.includes(name))
      .filter((name) => WINDOW_ID.test(name))
      .slice(0, MAX_DESIRED);
    const asking = this.#askingWindows(claims, windows);
    // (a state that says none leaves the Chrome holding what it had: the next one that can say is owed, even if it is "nobody")
    if (asking === undefined) {
      this.#asksTold.delete(host);
    } else {
      this.#asksTold.set(host, asking.join(","));
    }
    return {
      ...(record?.seq === undefined ? {} : { seq: record.seq }),
      views: views.slice(0, MAX_DESIRED),
      // (a name that is no id would make the whole state unreadable to an older reader: it is never listed)
      windows,
      ...(asking === undefined ? {} : { asking }),
    };
  }

  /**
   * The listed windows whose live task waits on the person, sorted. None (the member is left out, and the extension keeps what it had) when this edge was given no
   * way to tell, or cannot tell for a run yet: an unknown answer is never read as "not asking", which would hand a tab back from under a person working in it.
   */
  #askingWindows(claims: readonly (readonly [string, SessionWindow])[], windows: readonly string[]): readonly string[] | undefined {
    if (this.#asking === undefined) {
      return undefined;
    }
    const asked = new Set<string>();
    for (const [runId, claim] of claims) {
      const answer = this.#asking(runId);
      if (answer === undefined) {
        return undefined;
      }
      if (answer) {
        asked.add(claim.window ?? "w1");
      }
    }
    return windows.filter((name) => asked.has(name)).sort();
  }

  /**
   * Whether the Chrome `host` should be told a state now because the windows whose task waits on the person are not the ones it was last told (a state told at an
   * admission counts). A Chrome last told no word on it (a state sent while this edge could not tell, or none yet) is owed the first that can say, even an empty one: the
   * extension keeps what it had until then. False while this edge cannot tell.
   */
  asksChanged(host: string): boolean {
    const claims = Object.entries(liveClaims(this.get(host)?.windows ?? {}));
    const windows = [...new Set(claims.map(([, claim]) => claim.window ?? "w1"))].filter((name) => WINDOW_ID.test(name)).slice(0, MAX_DESIRED);
    const asking = this.#askingWindows(claims, windows);
    return asking !== undefined && asking.join(",") !== this.#asksTold.get(host);
  }

  /** Why the view ended last, when the record remembers. */
  whyEnded(host: string, id: string): EndWhy | undefined {
    return [...(this.get(host)?.whys ?? [])].reverse().find((each) => each.view === id)?.why;
  }

  /** The Chrome whose record holds a claim of the run, when one does. */
  claimedAt(runId: string): string | undefined {
    return this.hosts().find((host) => runId in (this.get(host)?.windows ?? {}));
  }

  /** Whether a window is being opened in the Chrome now (a `window_new` is out, its claim not yet written): no state is told it meanwhile, as it would not list the window. */
  opening(host: string): boolean {
    return (this.#opening.get(host) ?? 0) > 0;
  }

  /**
   * A change to the Chrome `host` is under way that a desired state told now would not list (a window being opened, a hand-over of the browser out): none is told until
   * the returned function is called. Counted, so changes may overlap.
   */
  hold(host: string): () => void {
    this.#opening.set(host, (this.#opening.get(host) ?? 0) + 1);
    let over = false;
    return () => {
      if (!over) {
        over = true;
        this.#opening.set(host, Math.max(0, (this.#opening.get(host) ?? 1) - 1));
      }
    };
  }

  /** The windows of one Chrome, as `Windows` keeps them. */
  windows(host: () => string | undefined): WindowStore {
    return {
      opening: () => {
        const at = host();
        return at === undefined ? () => undefined : this.hold(at);
      },
      read: () => {
        const record = this.#at(host());
        return record === undefined
          ? undefined
          : { start: record.start, windows: liveClaims(record.windows), ...(record.firstGone === true ? { firstGone: true as const } : {}) };
      },
      write: (state) => {
        const at = host();
        const holding = state !== undefined && (Object.keys(state.windows).length > 0 || state.firstGone === true);
        if (at === undefined || this.get(at) === undefined) {
          // A claim with nowhere to be kept is no claim: the task would be given the window twice. It is refused, not dropped.
          if (holding) {
            throw new Error("the windows of the person's Chrome have no session record to be kept in");
          }
          return;
        }
        this.#update(at, (record) => {
          const { firstGone: _first, ...rest } = record;
          return { ...rest, windows: state?.windows ?? {}, ...(state?.firstGone === true ? { firstGone: true as const } : {}) };
        });
      },
    };
  }

  #at(host: string | undefined): ChromeSession | undefined {
    return host === undefined ? undefined : this.get(host);
  }

  #view(host: string, id: string, change: (view: SessionView) => SessionView): void {
    this.#update(host, (record) => {
      const view = record.views[id];
      if (view === undefined) {
        return record;
      }
      const next = change(view);
      return next === view ? record : { ...record, views: { ...record.views, [id]: next } };
    });
  }

  #update(host: string, change: (record: ChromeSession) => ChromeSession): void {
    const record = this.get(host);
    if (record === undefined) {
      return;
    }
    const next = change(record);
    if (next !== record) {
      this.#put(host, next);
    }
  }

  #put(host: string, record: ChromeSession): void {
    this.#kept.put(key(host), record);
    const hosts = this.hosts();
    if (!hosts.includes(host)) {
      this.#kept.put(INDEX_KEY, [...hosts, host]);
    }
  }
}

/** A view's `phoneAway` or `chromeAway` set from `since` (the earliest kept) or cleared. */
function away(view: SessionView, side: "phoneAway" | "chromeAway", since: number | undefined): SessionView {
  if (since === undefined) {
    if (view[side] === undefined) {
      return view;
    }
    const { [side]: _gone, ...rest } = view;
    return rest;
  }
  return view[side] !== undefined ? view : { ...view, [side]: since };
}

/** What `Windows` keeps of a browser's windows, wherever it is stored. */
export interface WindowState {
  readonly start: string;
  readonly windows: { readonly [runId: string]: SessionWindow };
  readonly firstGone?: true;
}

export interface WindowStore {
  /** A window is being opened: the returned function says its opening is over. A store that tells the Chrome states holds them back meanwhile. */
  opening?(): () => void;
  /** The windows the record has, under the start of the worker it was made for. */
  read(): WindowState | undefined;
  write(state: WindowState | undefined): void;
}
