// A picture of a tab and a press in it never overlap. Chrome takes a picture (`Page.captureScreenshot`, with a clip or without) of a tab Sylo draws scaled down
// (display.ts: `Emulation.setDeviceMetricsOverride` with a `scale`) by setting that scale aside for as long as the picture takes, and a pointer event that
// arrives meanwhile is read in the page's own CSS pixels instead of the drawn ones `toDrawnSpace` turned it into: it lands at the scale times where it was
// aimed, above and left of the control. A live view takes pictures back to back while the page moves (a card field's caret blinking is enough), so a press
// made while a view watched the tab landed somewhere else nearly every time; with no view, never. Measured in headless Chrome: a tab drawn at 0.7, pictures
// back to back, a press at the control's drawn middle reached it 0 times in 12; with this gate, 40 in 40 (pay-diag-2, 2026-11-01). A phone-shaped view's own
// viewport has no scale, and a screencast sets nothing aside: neither is affected.
//
// So, for each tab: a pointer event waits for the pictures being taken, and from the moment it asks no new picture starts until it has answered; a press
// holds pictures back until its release (or a short while, for a release that never comes), and so does a write of the tab's drawn size (`hold`); a picture
// waits for all. The last look and the mark are made in one synchronous step, so neither side slips in between, and a pointer event waits `timeoutMs` at most
// and then fails rather than land somewhere else.

import { MAX_HOLD_SECONDS } from "@sylo/protocol/box/ops";

/** The longest a press of the person's own (a drag on the phone's picture) keeps pictures back with no release. */
export const PERSON_DOWN_MS = 3000;
/**
 * The same for one of Sylo's: its release follows within a finger's hold, or a press held down (`click_at` with `hold`, the browser-box spec, rule 184) for at
 * most its longest hold, and the box sends it even when the call is cancelled; a second more covers the release's own way here.
 */
export const SYLO_DOWN_MS = MAX_HOLD_SECONDS * 1000 + 1000;

/** The one pointer command the guard lets through (guard.ts admits no other `Input.*` that carries a position). */
const POINTER_METHOD = "Input.dispatchMouseEvent";

type Kind = "picture" | "point" | "down" | "up";

/** What a command is to the gate: a picture, a pointer event (one that puts the button down or lets it up), or nothing the gate looks at. */
export function kindOf(method: string, params: Record<string, unknown>): Kind | undefined {
  if (method === "Page.captureScreenshot") {
    return "picture";
  }
  if (method !== POINTER_METHOD) {
    return undefined;
  }
  if (params.type === "mousePressed") {
    return "down";
  }
  return params.type === "mouseReleased" ? "up" : "point";
}

/** A promise and what settles it. */
function opened(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** What holds pictures of one tab back, and the pictures being taken of it. */
interface TabGate {
  /** Pointer events that have asked and not yet answered. */
  pointers: number;
  /** The button is down: a press answered, its release not yet. */
  down: ReturnType<typeof setTimeout> | undefined;
  /** Writes to the tab's drawn size under way (`hold`): no new picture starts until each has ended. */
  fits: number;
  /** Settled each time nothing holds pictures back any more. */
  free: { readonly promise: Promise<void>; readonly resolve: () => void };
  readonly pictures: Map<Promise<void>, () => void>;
}

export interface GateOptions {
  /** The person's own input (the phone's picture), not Sylo's. */
  readonly person?: boolean;
  /** How long a pointer event may wait for a picture being taken. */
  readonly timeoutMs?: number;
}

export class PictureGate {
  readonly #tabs = new Map<number, TabGate>();
  readonly #personDownMs: number;
  readonly #syloDownMs: number;

  constructor(downMs: { readonly person?: number; readonly sylo?: number } = {}) {
    this.#personDownMs = downMs.person ?? PERSON_DOWN_MS;
    this.#syloDownMs = downMs.sylo ?? SYLO_DOWN_MS;
  }

  /**
   * Waits until `method` may go to the tab and marks what it starts. Call it before anything else looks at the command, and call what it returns as soon as
   * Chrome has answered the command (`ok` false when it failed or was never sent). A pointer event that waited `timeoutMs` throws, and was not marked.
   */
  async before(tab: number, method: string, params: Record<string, unknown>, options: GateOptions = {}): Promise<(ok: boolean) => void> {
    const kind = kindOf(method, params);
    if (kind === undefined) {
      return () => undefined;
    }
    const gate = this.#gate(tab);
    if (kind === "picture") {
      while (this.#holding(gate)) {
        await gate.free.promise;
        this.#still(tab, gate, method);
      }
      // (no await between the last look and the mark)
      return this.#picture(gate);
    }
    // From here no new picture starts; one being taken is waited for.
    gate.pointers += 1;
    let answered = false;
    const answer = (ok: boolean): void => {
      if (answered) {
        return;
      }
      answered = true;
      gate.pointers = Math.max(0, gate.pointers - 1);
      if (kind === "down" && ok) {
        this.#markDown(gate, options.person === true ? this.#personDownMs : this.#syloDownMs);
      } else if (kind === "up") {
        clearTimeout(gate.down);
        gate.down = undefined;
      }
      this.#release(gate);
    };
    const until = Date.now() + (options.timeoutMs ?? Number.POSITIVE_INFINITY);
    while (gate.pictures.size > 0) {
      const taken = await this.#taken(gate, until - Date.now());
      if (this.#tabs.get(tab) !== gate) {
        answer(false);
      }
      this.#still(tab, gate, method);
      if (!taken && gate.pictures.size > 0) {
        answer(false);
        throw new Error(`${method}: a picture of the tab did not finish`);
      }
    }
    return answer;
  }

  /**
   * No new picture of the tab starts until `work` (a write of its drawn size) has settled, or `ceilingMs` has passed. A picture Chrome is taking sets the drawn
   * size aside and puts it back when it ends, over whatever was written meanwhile, so a write is not made with a picture beginning or running beside it.
   */
  hold(tab: number, work: Promise<unknown>, ceilingMs: number): void {
    const gate = this.#gate(tab);
    gate.fits += 1;
    let over = false;
    const end = (): void => {
      if (over) {
        return;
      }
      over = true;
      clearTimeout(ceiling);
      gate.fits = Math.max(0, gate.fits - 1);
      this.#release(gate);
    };
    const ceiling = setTimeout(end, ceilingMs);
    void work.then(end, end);
  }

  /** The tab is gone or the debugger left it: nothing of it holds anything back. */
  forget(tab: number): void {
    const gate = this.#tabs.get(tab);
    if (gate === undefined) {
      return;
    }
    this.#tabs.delete(tab);
    clearTimeout(gate.down);
    gate.down = undefined;
    gate.pointers = 0;
    gate.fits = 0;
    for (const resolve of gate.pictures.values()) {
      resolve();
    }
    gate.pictures.clear();
    gate.free.resolve();
  }

  // A command that waited while the tab was forgotten (gone, or the debugger left it) goes no further: what it waited on is not the tab's any more.
  #still(tab: number, gate: TabGate, method: string): void {
    if (this.#tabs.get(tab) !== gate) {
      throw new Error(`${method}: the tab was let go of`);
    }
  }

  // Whether the pictures being taken now all finished within `ms`.
  async #taken(gate: TabGate, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = Number.isFinite(ms)
      ? new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, ms));
        })
      : new Promise<boolean>(() => undefined);
    try {
      return await Promise.race([Promise.allSettled([...gate.pictures.keys()]).then(() => true), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  #gate(tab: number): TabGate {
    let gate = this.#tabs.get(tab);
    if (gate === undefined) {
      gate = { pointers: 0, fits: 0, down: undefined, free: opened(), pictures: new Map() };
      this.#tabs.set(tab, gate);
    }
    return gate;
  }

  #holding(gate: TabGate): boolean {
    return gate.pointers > 0 || gate.fits > 0 || gate.down !== undefined;
  }

  #picture(gate: TabGate): (ok: boolean) => void {
    const taken = opened();
    gate.pictures.set(taken.promise, taken.resolve);
    return () => {
      gate.pictures.delete(taken.promise);
      taken.resolve();
    };
  }

  #markDown(gate: TabGate, ms: number): void {
    clearTimeout(gate.down);
    const timer = setTimeout(() => {
      if (gate.down === timer) {
        gate.down = undefined;
        this.#release(gate);
      }
    }, ms);
    gate.down = timer;
  }

  // The pictures waiting go once nothing holds them back.
  #release(gate: TabGate): void {
    if (this.#holding(gate)) {
      return;
    }
    const free = gate.free;
    gate.free = opened();
    free.resolve();
  }
}

/**
 * The person's input was aimed at a page the tab has since left (a new document committed after the picture they tapped was taken): it was not sent. The view
 * tells the phone `stale`, and the person taps again on the picture of the page that is there now.
 */
export class StaleInput extends Error {
  constructor(method: string) {
    super(`${method}: the page changed since the picture this was aimed at`);
    this.name = "StaleInput";
  }
}
