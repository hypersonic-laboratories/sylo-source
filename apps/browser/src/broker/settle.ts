// When a page has settled after an action, and what the action did to it (the browser-box spec, rules 32 and 40, change `eyes-and-hands`): read from a probe
// in a world of the broker's own (no `Runtime.enable`, rule 39) and from Chrome's network events, never from the page's own scripts.

/** How long the DOM and the network stay quiet before a page counts as settled. */
export const QUIET_MS = 80;
/** The longest the box waits after an action, and after a look or an action whose document is still loading. */
export const ACTION_CAP_MS = 800;
export const LOAD_CAP_MS = 3000;
/** A request out longer than this is a long poll or a beacon, which never ends on its own: it does not hold the page unsettled. */
export const FRESH_REQUEST_MS = 1500;
/** A style change counts once on its element within this time, so an animation goes quiet while a menu shown by its style is a change. */
export const STYLE_REPEAT_MS = 200;
/** The world the probe runs in. */
export const SETTLE_WORLD = "sylo-settle";

/** The kinds of request that never end by themselves, or that nothing waits on: never counted as the page's work. */
const OPEN_ENDED: ReadonlySet<string> = new Set(["WebSocket", "EventSource", "Media", "Ping", "Manifest", "CSPViolationReport"]);
/** The page events that say a navigation of the main frame is asked for before its request goes out, and those that say it was dropped or is over. */
// biome-ignore lint/security/noSecrets: DevTools event names, no secret.
const ASKS: ReadonlySet<string> = new Set(["Page.frameRequestedNavigation", "Page.frameScheduledNavigation"]);
const ASK_ENDS: ReadonlySet<string> = new Set(["Page.frameClearedScheduledNavigation", "Page.frameStoppedLoading"]);
/** How long a request the box never heard end is kept at most: Chrome may drop the event of a request whose document went. */
const FORGET_MS = 60_000;

// The probe, in the settle world of a tab's main frame: its first run in a document starts the observer, and each run answers the DOM's quiet, the document's
// state and address, the changes counted (same-origin frames' too) and a number drawn once per document.
export const PROBE_SCRIPT = `(() => {
  const g = globalThis;
  const watch = (win, counted) => {
    let doc;
    try { doc = win.document; } catch { return; }
    if (!doc || doc.__syloSettle === true) { return; }
    Object.defineProperty(doc, "__syloSettle", { value: true });
    if (counted) { g.__syloLast = performance.now(); g.__syloCount += 1; }
    const styled = new WeakMap();
    new MutationObserver((records) => {
      const now = performance.now();
      let real = false;
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.oldValue === record.target.getAttributeNS(record.attributeNamespace, record.attributeName)) { continue; }
          if (record.attributeName === "style") {
            const before = styled.get(record.target);
            styled.set(record.target, now);
            if (before !== undefined && now - before <= ${STYLE_REPEAT_MS}) { continue; }
          }
        }
        real = true;
      }
      if (real) { g.__syloLast = now; g.__syloCount += 1; }
    }).observe(doc, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
    for (const type of ["input", "change", "scroll"]) {
      win.addEventListener(type, () => { g.__syloLast = performance.now(); g.__syloCount += 1; }, true);
    }
  };
  const first = g.__syloDoc === undefined;
  if (first) {
    g.__syloDoc = Math.random();
    g.__syloCount = 0;
    g.__syloLast = performance.now();
    watch(window, false);
  }
  const frames = (win, depth) => {
    if (depth > 3) { return; }
    for (let at = 0; at < win.frames.length; at += 1) {
      let frame;
      try { frame = win.frames[at]; if (!frame.document) { continue; } } catch { continue; }
      watch(frame, !first);
      frames(frame, depth + 1);
    }
  };
  frames(window, 0);
  return [performance.now() - g.__syloLast, document.readyState, location.href, g.__syloCount, g.__syloDoc];
})()`;

/** What the probe answered. */
export interface Probe {
  /** Milliseconds since the last change the observer counted. */
  readonly idle: number;
  readonly ready: string;
  readonly url: string;
  /** Changes counted in this document. */
  readonly count: number;
  /** The document's own number. */
  readonly doc: number;
}

/** The probe's answer read, or none for one that isn't its shape (a probe that could not run). */
export function readProbe(value: unknown): Probe | undefined {
  if (!Array.isArray(value) || value.length !== 5) {
    return undefined;
  }
  const [idle, ready, url, count, doc] = value as unknown[];
  return typeof idle === "number" && typeof ready === "string" && typeof url === "string" && typeof count === "number" && typeof doc === "number"
    ? { idle, ready, url, count, doc }
    : undefined;
}

/**
 * The requests a tab's page has out, from Chrome's network events for the tab's session: each request by its id with when it started, and when the
 * network last did something. A request of the main frame's document is a navigation in flight, whatever its age.
 */
export class Requests {
  readonly #out = new Map<string, { readonly at: number; readonly document: boolean }>();
  #last = 0;
  /** When the main frame was last asked to navigate (a form's submission, a script's), until its document's request goes out or the ask is dropped. */
  #asked: number | undefined;

  /** A network event of the tab's session, or a page event of its main frame that asks for or drops a navigation. Answers whether it was one. */
  event(method: string, params: Readonly<Record<string, unknown>>, mainFrame: string, now: number): boolean {
    if (ASKS.has(method) || ASK_ENDS.has(method)) {
      if (params.frameId !== mainFrame) {
        return false;
      }
      this.#asked = ASKS.has(method) ? now : undefined;
      return true;
    }
    return this.#network(method, params, mainFrame, now);
  }

  #network(method: string, params: Readonly<Record<string, unknown>>, mainFrame: string, now: number): boolean {
    const id = typeof params.requestId === "string" ? params.requestId : undefined;
    if (id === undefined) {
      return false;
    }
    if (method === "Network.requestWillBeSent") {
      const type = typeof params.type === "string" ? params.type : "";
      const document = type === "Document" && params.frameId === mainFrame;
      if (document) {
        this.#asked = undefined;
      }
      if (!OPEN_ENDED.has(type)) {
        this.#out.set(id, { at: now, document });
        this.#last = now;
      }
      return true;
    }
    if (method === "Network.responseReceived" && this.#out.get(id)?.document === true) {
      // A document's response is in: the new page is committing, and its own requests and parsing say the rest.
      this.#out.delete(id);
      this.#last = now;
      return true;
    }
    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      this.#out.delete(id);
      this.#last = now;
      return true;
    }
    return false;
  }

  /** Whether the network still holds the page: a navigation in flight, a request younger than `FRESH_REQUEST_MS`, or anything within the quiet time. */
  busy(now: number): boolean {
    let busy = now - this.#last < QUIET_MS;
    for (const [id, request] of this.#out) {
      if (now - request.at > FORGET_MS) {
        this.#out.delete(id);
      } else if (request.document || now - request.at < FRESH_REQUEST_MS) {
        busy = true;
      }
    }
    return busy;
  }

  /** Whether a navigation of the main frame is in flight: asked for and its request not yet out (for a while), or its document asked for and not yet answered. */
  navigating(now: number): boolean {
    if (this.#asked !== undefined && now - this.#asked < FRESH_REQUEST_MS) {
      return true;
    }
    for (const request of this.#out.values()) {
      if (request.document && now - request.at <= FORGET_MS) {
        return true;
      }
    }
    return false;
  }
}

/** Where a settle stands after one look. */
export type SettleStep = "settled" | "wait" | "capped";

/** One look of a settle (rule 40): settled, or waiting until the cap, which a loading document or a navigation in flight lengthens to `LOAD_CAP_MS`. */
export function settleStep(input: {
  readonly probe: Probe | undefined;
  readonly busy: boolean;
  readonly navigating: boolean;
  readonly now: number;
  readonly started: number;
  readonly since: number;
  readonly cap: number;
  readonly stopAt: number;
}): SettleStep {
  const { probe, busy, navigating, now, started, since, cap, stopAt } = input;
  const loading = navigating || probe === undefined || probe.ready === "loading";
  if (!loading && !busy) {
    const idle = Math.min(probe.idle, since === 0 ? probe.idle : now - since);
    if (idle >= QUIET_MS) {
      return "settled";
    }
  }
  const limit = Math.min(started + (loading ? Math.max(cap, LOAD_CAP_MS) : cap), stopAt);
  return now >= limit ? "capped" : "wait";
}

/** Whether a settle that stopped waiting stopped while the page was loading (rule 32's `The page is still loading.`): a DOM that alone kept moving is as loaded as it gets. */
export function stillLoading(probe: Probe | undefined, busy: boolean, navigating: boolean): boolean {
  return navigating || busy || probe === undefined || probe.ready === "loading";
}

/** What an action did to the page (rule 32): went to another page or document, changed the one it was on, or changed nothing the box can see. */
export type Outcome = "navigated" | "changed" | "none" | "loading";

/** A tab's page as one probe saw it, with the tab it is of. */
export interface Seen {
  readonly tab: string;
  readonly probe: Probe;
}

/** The document number of a look read from the accessibility tree, the probe being unable to run there: it names no document. */
export const TREE_DOC = -1;

// Two looks compared on the fields both have: a document or a count only between looks of the same kind (both probed, or both read from the tree), never a
// probe's number against the tree's; undefined when one of each saw the same tab and address.
export function compared(before: Seen, after: Seen): "navigated" | "changed" | "none" | undefined {
  if (before.tab !== after.tab || before.probe.url !== after.probe.url) {
    return "navigated";
  }
  const tree = before.probe.doc === TREE_DOC;
  if (tree !== (after.probe.doc === TREE_DOC)) {
    return undefined;
  }
  if (before.probe.doc !== after.probe.doc) {
    return "navigated";
  }
  return after.probe.count !== before.probe.count ? "changed" : "none";
}

/** The outcome of an action, from the page before it and after it settled (`compared`); a navigation still in flight when the wait ended is `loading`. */
export function outcomeOf(before: Seen | undefined, after: Seen | undefined, navigating: boolean): Outcome | undefined {
  const seen = before === undefined || after === undefined ? undefined : compared(before, after);
  if (seen === "navigated") {
    return seen;
  }
  return navigating ? "loading" : seen;
}
