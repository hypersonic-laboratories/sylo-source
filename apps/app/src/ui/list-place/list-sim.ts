/**
 * A list, simulated, for the tests of ./place-keeper.ts: no React Native, no clock, no randomness. It exists to put the same scenario to two policies and
 * see where the reading place ends up, because every defect this guards against is a matter of ORDER (native laid out before JavaScript heard, rows measured
 * over several frames in any order, a scroll event that arrives late) and none shows in a test of one function.
 *
 * The world. Rows have a height that is a function of the window's width and the text size. A header sits above the rows and has its own. The list has a
 * viewport, a padding, a scroll offset the native scroll view holds (`native.scroll`) and a belief the list keeps in JavaScript (`js.scroll`). They differ
 * whenever native moved first: its clamp (`scroll = min(scroll, max(0, content - viewport))`) runs the moment content or viewport shrinks, and the scroll
 * event that tells JavaScript arrives later (`latency`), or later still, or with a stale value, when a scenario says so. The row heights JavaScript knows
 * (`js.sizes`) are what the native content is made of (the list sizes its container from them) and they change only when a measurement arrives; the header,
 * the padding and the viewport change natively at once and JavaScript hears of each when the scenario says it does.
 *
 * Two policies run the same scenario:
 * - `today`: Legend List as patched on main. The place is captured when JavaScript hears the change, from what it believes then (and again at every
 *   further change); it is `{ key, offset }` with the header and padding in the offset; it is put back by a relative correction after each batch of
 *   measurements; any scroll event not explained by our own correction (more than 0.1 px, outside the 100 ms after one) is read as the person scrolling and
 *   ends the hold; a list read at its end is not held at all (Chat's follower moves it, on the last row's measurement only); a header change heard while
 *   scrolled past the header moves the scroll and the offset, a padding change does neither; and the trigger is the layout VALUE, so a change that went
 *   there and back is never heard.
 * - `keeper`: ./place-keeper.ts, driven as the hook will drive it: the place is sampled at rest, any change opens or extends a session, every layout pass
 *   re-applies the held place as an absolute target, and every scroll event of the native view while it is open is one more pass.
 */
import { type ChangeCause, createPlaceKeeper, intoAfter, type PlaceKeeper, type ReadingPlace } from "./place-keeper";

export type Env = { width: number; fontScale: number; viewport: number };

export type SimConfig = {
  rows: number;
  /** The height of a row at an environment; `seed` is the number in its key. */
  rowHeight: (seed: number, env: Env) => number;
  header: (env: Env) => number;
  padding: (env: Env) => number;
  /** The row height JavaScript assumes for a row it has not measured. */
  estimate: number;
  /** How long a native scroll event takes to reach JavaScript. */
  latency: number;
};

const BASE = 1600;

export const DEFAULT_ENV: Env = { width: BASE, fontScale: 1, viewport: 1200 };

export const DEFAULT_CONFIG: SimConfig = {
  rows: 60,
  // 70 to 129 px at the base width and text size; every ninth row is three times that (a long fact, a tall card)
  rowHeight: (seed, env) => Math.round((70 + ((seed * 37) % 60)) * (seed % 9 === 4 ? 3 : 1) * env.fontScale * (BASE / env.width)),
  header: (env) => Math.round(150 * env.fontScale * (BASE / env.width)),
  padding: () => 16,
  estimate: 100,
  latency: 16,
};

/** Legend List's own constants, as far as they matter here. */
const IGNORE_WINDOW_MS = 100;
const MIN_ADJUST = 0.5;
const SCROLL_EVENT_DELTA = 0.1;
const AT_END_PX = 2;
const FRAME_MS = 16;

export type PolicyName = "today" | "keeper";

/** What a policy does with each thing that happens. */
interface Policy {
  start(): void;
  onEpoch(valueChanged: boolean): void;
  onViewport(): void;
  onHeader(previous: number, next: number): void;
  onPadding(): void;
  onMeasure(keys: string[]): void;
  onData(): void;
  onScroll(value: number): void;
  gesture(): void;
  scrollRequest(): void;
  landed(): void;
  tick(): void;
}

export type ChangeHeard = {
  /** ms after the native change; null: never heard; undefined: the usual delay. */
  epoch?: number | null;
  viewport?: number | null;
  header?: number | null;
  padding?: number | null;
  /** The layout value JavaScript reads is not the one it last saw (false: the change went there and back, and JavaScript hears nothing). */
  valueChanged?: boolean;
  waves?: WaveOptions | null;
  waveStart?: number;
};

export type WaveOptions = {
  /** Rows measured per frame-sized step. */
  per?: number;
  /** Time between steps. */
  gap?: number;
  order?: "down" | "up" | "mixed";
  /** Only these keys are measured (default: all). */
  keys?: string[];
};

export class ListSim {
  readonly policyName: PolicyName;
  readonly config: SimConfig;
  now = 0;
  env: Env;
  keys: string[] = [];
  private readonly seeds = new Map<string, number>();
  /** What native holds. */
  readonly native = { scroll: 0, header: 0, padding: 0 };
  /** What the list knows in JavaScript. */
  readonly js = { scroll: 0, viewport: 0, header: 0, padding: 0, sizes: new Map<string, number>() };
  /** The scroll events the native view sent that JavaScript has not heard yet. */
  private readonly queue: Array<{ at: number; seq: number; run: () => void }> = [];
  private seq = 0;
  private readonly policy: Policy;
  private ignoreUntil = -1;
  private ignoredSome = false;
  /** The rows measured since JavaScript last heard of a layout change (Legend List's `sizesKnown`, which a change of the layout empties). */
  readonly measuredSince = new Set<string>();
  /** The keeper, when this is the keeper policy: tests read its state. */
  readonly keeper: PlaceKeeper | undefined;
  /** Every absolute offset JavaScript asked native to move to or by, for tests that read the story and not only the end. */
  readonly log: string[] = [];

  constructor(policy: PolicyName, config: Partial<SimConfig> = {}, env: Partial<Env> = {}) {
    this.policyName = policy;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.env = { ...DEFAULT_ENV, ...env };
    for (let i = 0; i < this.config.rows; i++) this.addRow(i, true);
    this.native.header = this.config.header(this.env);
    this.native.padding = this.config.padding(this.env);
    this.js.header = this.native.header;
    this.js.padding = this.native.padding;
    this.js.viewport = this.env.viewport;
    if (policy === "keeper") {
      const policyObject = new KeeperPolicy(this);
      this.keeper = policyObject.keeper;
      this.policy = policyObject;
    } else {
      this.policy = new TodayPolicy(this);
    }
  }

  // ---- geometry

  private addRow(seed: number, measured: boolean): string {
    const key = `r${seed}`;
    this.keys.push(key);
    this.seeds.set(key, seed);
    if (measured) this.js.sizes.set(key, this.config.rowHeight(seed, this.env));
    return key;
  }

  trueHeight(key: string): number {
    return this.config.rowHeight(this.seeds.get(key) ?? 0, this.env);
  }

  sizeOf(key: string): number {
    return this.js.sizes.get(key) ?? this.config.estimate;
  }

  hasKey(key: string): boolean {
    return this.seeds.has(key);
  }

  /** Where a row starts in JavaScript's positions: the rows above it, no header and no padding. */
  jsPos(key: string): number {
    let y = 0;
    for (const k of this.keys) {
      if (k === key) return y;
      y += this.sizeOf(k);
    }
    return y;
  }

  jsStart(): number {
    return this.js.header + this.js.padding;
  }

  jsContent(): number {
    return this.jsStart() + this.keys.reduce((sum, k) => sum + this.sizeOf(k), 0);
  }

  jsMax(): number {
    return Math.max(0, this.jsContent() - this.js.viewport);
  }

  nativeContent(): number {
    return this.native.header + this.native.padding + this.keys.reduce((sum, k) => sum + this.sizeOf(k), 0);
  }

  nativeMax(): number {
    return Math.max(0, this.nativeContent() - this.env.viewport);
  }

  jsAtEnd(): boolean {
    return this.js.scroll >= this.jsMax() - AT_END_PX;
  }

  /** The place of the list as JavaScript sees it now: the row at the top of the viewport, or the end. */
  readPlace(): ReadingPlace {
    if (this.jsAtEnd()) return { kind: "end" };
    const top = this.js.scroll - this.jsStart();
    // above the first row, in the header or the padding: an offset from the top of the content
    if (top < 0) return { kind: "top", offset: this.js.scroll };
    let y = 0;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i] as string;
      const size = this.sizeOf(key);
      if (y + size > top) {
        const place: ReadingPlace = { kind: "row", key, into: top - y, size };
        if (i > 0) place.before = this.keys[i - 1] as string;
        if (i < this.keys.length - 1) place.after = this.keys[i + 1] as string;
        return place;
      }
      y += size;
    }
    return { kind: "end" };
  }

  // ---- the truth, read at the end of a scenario (every row at its real height, native's own header and padding)

  /** Where a row starts in the scroll view: native's own header and padding, then the rows above at their real heights. */
  private trueTop(key: string): number {
    let y = this.native.header + this.native.padding;
    for (const k of this.keys) {
      if (k === key) return y;
      y += this.trueHeight(k);
    }
    return y;
  }

  /** px from the top of `key` to the top of the viewport, as native really lays it out now (header and padding are not part of it). */
  intoOf(key: string): number {
    return this.native.scroll - this.trueTop(key);
  }

  /** How far the end of the content is below the bottom of the viewport (0: the last row ends at the bottom). */
  gapToEnd(): number {
    const content = this.native.header + this.native.padding + this.keys.reduce((sum, k) => sum + this.trueHeight(k), 0);
    return content - this.native.scroll - this.env.viewport;
  }

  // ---- the scroll view

  private emit(): void {
    const value = this.native.scroll;
    this.at(this.now + this.config.latency, () => this.deliver(value));
  }

  /**
   * A scroll event reaches JavaScript. Legend List ignores the ones that arrive within 100 ms of its own correction (they are its own move coming back,
   * and the list's belief is already ahead of them), and when the window closes having ignored any, reads the scroll view's offset again.
   */
  private deliver(value: number): void {
    if (this.now < this.ignoreUntil) {
      this.ignoredSome = true;
      return;
    }
    this.policy.onScroll(value);
  }

  /** Native clamps the moment its content or viewport leaves the offset past the end, and tells JavaScript later. */
  private nativeClamp(): void {
    const max = this.nativeMax();
    if (this.native.scroll > max) {
      this.native.scroll = max;
      this.emit();
    }
  }

  /** Places the list before the scenario starts: the row at `key`, `into` px into it, JavaScript and native agreeing. Returns the place. */
  startAt(place: ReadingPlace): ReadingPlace {
    return this.startAtOffset(place.kind === "end" ? this.jsMax() : place.kind === "top" ? place.offset : this.jsStart() + this.jsPos(place.key) + place.into);
  }

  /** The same at a scroll offset, which is how a test says "60 px short of the end". */
  startAtOffset(offset: number): ReadingPlace {
    this.js.scroll = offset;
    this.native.scroll = offset;
    this.policy.start();
    return this.readPlace();
  }

  /** absorbNativeClamp: JavaScript lowers its belief to the end it knows of, as native will have lowered its offset. */
  absorbClamp(): void {
    this.js.scroll = Math.min(this.js.scroll, this.jsMax());
  }

  /** Legend List's requestAdjust: JavaScript moves its belief, absorbs the clamp it knows of, and asks native to move by what is left. */
  requestAdjust(diff: number): void {
    if (Math.abs(diff) <= SCROLL_EVENT_DELTA) return;
    const before = this.js.scroll;
    this.js.scroll = Math.min(Math.max(0, this.js.scroll + diff), this.jsMax());
    const moved = this.js.scroll - before;
    this.log.push(`t${this.now} adjust ${moved.toFixed(1)}`);
    if (Math.abs(moved) <= SCROLL_EVENT_DELTA) return;
    this.native.scroll = Math.max(0, this.native.scroll + moved);
    this.nativeClamp();
    this.emit();
    this.ignoreUntil = this.now + IGNORE_WINDOW_MS;
    this.at(this.ignoreUntil, () => {
      if (!this.ignoredSome || this.now < this.ignoreUntil) return;
      this.ignoredSome = false;
      this.policy.onScroll(this.native.scroll);
    });
  }

  /** The app scrolls to an offset (a jump): both agree at once. */
  scrollTo(offset: number): void {
    this.js.scroll = Math.min(Math.max(0, offset), this.jsMax());
    this.native.scroll = Math.min(this.js.scroll, this.nativeMax());
    this.emit();
  }

  // ---- what the scenario can make happen

  at(time: number, run: () => void): void {
    this.queue.push({ at: time, seq: this.seq++, run });
  }

  /** The system changes under the list: native lays out and clamps at once, and JavaScript hears nothing yet. */
  nativeChange(patch: Partial<Env> & { header?: number; padding?: number }): void {
    const { header, padding, ...env } = patch;
    this.env = { ...this.env, ...env };
    this.native.header = header ?? this.config.header(this.env);
    this.native.padding = padding ?? this.config.padding(this.env);
    this.nativeClamp();
  }

  /** JavaScript hears that the width or the text size changed (a layout-epoch count). */
  hearEpoch(valueChanged = true): void {
    this.measuredSince.clear();
    this.policy.onEpoch(valueChanged);
  }

  /** JavaScript hears the list's own size (handleLayout). */
  hearViewport(): void {
    this.js.viewport = this.env.viewport;
    this.policy.onViewport();
  }

  /** JavaScript hears the header's size (setHeaderSize). */
  hearHeader(): void {
    const previous = this.js.header;
    this.js.header = this.native.header;
    this.policy.onHeader(previous, this.js.header);
  }

  hearPadding(): void {
    this.js.padding = this.native.padding;
    this.policy.onPadding();
  }

  /** Some rows are measured at their height now, in one batch (one layout pass). */
  measure(keys: string[]): void {
    for (const key of keys) {
      if (!this.hasKey(key)) continue;
      this.js.sizes.set(key, this.trueHeight(key));
      this.measuredSince.add(key);
    }
    this.nativeClamp();
    this.policy.onMeasure(keys);
  }

  /**
   * clearCaches forgets what the rows measured and has every mounted row report its layout again (`triggerMountedContainerLayouts`): the rows near the
   * viewport are measured now, at the layout they are in, and the rest keep the sizes they had until their wave comes.
   */
  remeasureMounted(drawDistance = 500): void {
    const top = this.js.scroll - this.jsStart() - drawDistance;
    const bottom = top + this.js.viewport + 2 * drawDistance;
    let y = 0;
    for (const key of this.keys) {
      const size = this.sizeOf(key);
      if (y + size >= top && y <= bottom) {
        this.js.sizes.set(key, this.trueHeight(key));
        this.measuredSince.add(key);
      }
      y += size;
    }
  }

  /** Rows are measured over several steps, from `start`, in the order given: how a long list is re-measured as containers mount. */
  waves(start: number, options: WaveOptions = {}): void {
    const per = options.per ?? 6;
    const gap = options.gap ?? FRAME_MS;
    const keys = [...(options.keys ?? this.keys)];
    const order = options.order ?? "down";
    if (order === "up") keys.reverse();
    if (order === "mixed") {
      let seed = 7;
      for (let i = keys.length - 1; i > 0; i--) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        const j = seed % (i + 1);
        [keys[i], keys[j]] = [keys[j] as string, keys[i] as string];
      }
    }
    for (let i = 0; i * per < keys.length; i++) {
      const batch = keys.slice(i * per, (i + 1) * per);
      this.at(start + i * gap, () => this.measure(batch));
    }
  }

  /**
   * One system change as it reaches the list, in the order Android does it: native lays out at `at`, then (each after the delay given, or never with
   * null) JavaScript hears the epoch, the list's size, the header's size and the padding, and the rows are measured over several steps.
   */
  change(at: number, patch: Partial<Env> & { header?: number; padding?: number }, heard: ChangeHeard = {}): void {
    this.at(at, () => this.nativeChange(patch));
    const hear = (delay: number | null | undefined, fallback: number | null, run: () => void) => {
      const d = delay === undefined ? fallback : delay;
      if (d !== null) this.at(at + d, run);
    };
    hear(heard.epoch, 30, () => this.hearEpoch(heard.valueChanged ?? true));
    hear(heard.viewport, patch.viewport === undefined ? null : 40, () => this.hearViewport());
    hear(heard.header, 40, () => this.hearHeader());
    hear(heard.padding, patch.padding === undefined ? null : 40, () => this.hearPadding());
    if (heard.waves !== null) this.waves(at + (heard.waveStart ?? 50), heard.waves ?? {});
  }

  /** A scroll event that reaches JavaScript with a value (a late one, or one from before a later move). */
  scrollEvent(value: number): void {
    this.deliver(value);
  }

  /** The person drags to an offset and lets go. */
  drag(offset: number): void {
    this.policy.gesture();
    this.native.scroll = Math.min(Math.max(0, offset), this.nativeMax());
    this.js.scroll = this.native.scroll;
    this.policy.landed();
  }

  /** The app jumps to a row (scrollToIndex, or a send's jump to the latest). */
  jump(place: ReadingPlace): void {
    this.policy.scrollRequest();
    this.scrollTo(place.kind === "end" ? this.jsMax() : place.kind === "top" ? place.offset : this.jsStart() + this.jsPos(place.key) + place.into);
    this.policy.landed();
  }

  /** A row arrives at the end of the data (a message), unmeasured. */
  append(): string {
    const key = this.addRow(this.keys.length + 1000, false);
    this.policy.onData();
    return key;
  }

  remove(key: string): void {
    this.keys = this.keys.filter((k) => k !== key);
    this.seeds.delete(key);
    this.js.sizes.delete(key);
    this.nativeClamp();
    this.policy.onData();
  }

  // ---- running

  /** Runs the scenario's events in time order, a millisecond at a time, with a frame tick every 16 ms. */
  run(until: number): this {
    for (this.now = 0; this.now <= until; this.now++) {
      for (let guard = 0; ; guard++) {
        if (guard > 5000) throw new Error(`list-sim: events keep arriving at t=${this.now}`);
        const due = this.queue.filter((e) => e.at <= this.now).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
        if (!due) break;
        this.queue.splice(this.queue.indexOf(due), 1);
        due.run();
      }
      if (this.now % FRAME_MS === 0) this.policy.tick();
    }
    return this;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------

type Anchor = { key: string; offset: number };

class TodayPolicy implements Policy {
  private anchor: Anchor | null = null;
  /** The list's own place-keeping for a row that changes size (maintainVisibleContentPosition): the first row in view and where it was. */
  private stock: { key: string; pos: number } | null = null;
  /** Chat's follower: the list was read at its end, and it moves to the end on a last-row measurement. */
  private follow = false;

  private readonly s: ListSim;

  constructor(sim: ListSim) {
    this.s = sim;
  }

  start(): void {
    this.follow = this.s.jsAtEnd();
    this.refreshStock();
  }

  private refreshStock(): void {
    const place = this.s.readPlace();
    this.stock = place.kind === "row" ? { key: place.key, pos: this.s.jsPos(place.key) } : null;
  }

  /** Size MVCP: the row that was first in view stays where it was in the scroll space, whatever was measured above it. */
  private stockCorrect(): void {
    const stock = this.stock;
    if (!stock || !this.s.hasKey(stock.key)) return;
    this.s.absorbClamp();
    const diff = this.s.jsPos(stock.key) - stock.pos;
    if (Math.abs(diff) > SCROLL_EVENT_DELTA) this.s.requestAdjust(diff);
  }

  private capture(): Anchor | null {
    const place = this.s.readPlace();
    if (place.kind !== "row") return null;
    return { key: place.key, offset: this.s.js.scroll - this.s.jsPos(place.key) };
  }

  /** The trigger is the layout VALUE (width|text size) JavaScript reads: when it is the one it last saw, nothing is heard, however often it changed on the way. */
  onEpoch(valueChanged: boolean): void {
    if (!valueChanged) return;
    // the end is excluded (the follower owns it); anything else is captured from what JavaScript believes right now, replacing any earlier capture
    if (this.s.jsAtEnd()) {
      this.anchor = null;
      return;
    }
    this.anchor = this.capture();
  }

  private correct(): void {
    const a = this.anchor;
    if (!a) return;
    if (!this.s.hasKey(a.key)) {
      this.anchor = null;
      return;
    }
    this.s.absorbClamp();
    const target = Math.min(Math.max(0, this.s.jsPos(a.key) + a.offset), this.s.jsMax());
    const diff = target - this.s.js.scroll;
    if (Math.abs(diff) > MIN_ADJUST) this.s.requestAdjust(diff);
  }

  onViewport(): void {
    // Legend List only calculates again when the viewport grows, and holds nothing for it
  }

  onHeader(previous: number, next: number): void {
    const pastHeader = this.s.js.scroll >= this.s.js.padding + previous - MIN_ADJUST;
    if (!pastHeader || Math.abs(next - previous) <= MIN_ADJUST) return;
    this.s.requestAdjust(next - previous);
    if (this.anchor) this.anchor.offset += next - previous;
    this.refreshStock();
  }

  onPadding(): void {
    // a change of padding never touches the offset
  }

  onMeasure(keys: string[]): void {
    if (this.anchor) this.correct();
    else this.stockCorrect();
    this.refreshStock();
    const last = this.s.keys[this.s.keys.length - 1];
    if (this.follow && last !== undefined && keys.includes(last)) this.s.scrollTo(this.s.jsMax());
  }

  onData(): void {
    if (this.anchor && !this.s.hasKey(this.anchor.key)) this.anchor = null;
  }

  onScroll(value: number): void {
    if (Math.abs(value - this.s.js.scroll) > SCROLL_EVENT_DELTA) this.anchor = null;
    this.s.js.scroll = value;
    this.refreshStock();
  }

  gesture(): void {
    this.anchor = null;
    this.follow = false;
  }

  scrollRequest(): void {
    this.anchor = null;
    this.follow = false;
  }

  landed(): void {
    this.refreshStock();
  }

  tick(): void {}
}

class KeeperPolicy implements Policy {
  readonly keeper = createPlaceKeeper();

  private readonly s: ListSim;

  /** The row the place is in, as tall as it was when the place was read, until it is measured again at the new layout (then `factor` is how many times as tall). */
  private scale: { key: string; from: number | undefined; factor?: number } | null = null;

  constructor(sim: ListSim) {
    this.s = sim;
  }

  start(): void {
    this.keeper.sample(this.s.readPlace(), this.s.now);
  }

  /** One layout pass: the held place, as an absolute target, put back with a relative move from where JavaScript believes the list is. */
  private apply(): void {
    const held = this.keeper.pass(this.s.now);
    if (!held) return;
    this.s.absorbClamp();
    const place = this.keeper.resolve(held, (key) => this.s.hasKey(key));
    const scale = this.scale;
    if (scale && place.kind === "row" && scale.key === place.key && scale.factor === undefined && this.s.measuredSince.has(place.key)) {
      scale.factor = intoAfter(1, scale.from, this.s.sizeOf(place.key));
    }
    const into = place.kind === "row" ? place.into * (scale && scale.key === place.key ? (scale.factor ?? 1) : 1) : 0;
    const target = place.kind === "end" ? this.s.jsMax() : place.kind === "top" ? place.offset : this.s.jsPos(place.key) + into + this.s.jsStart();
    const diff = Math.min(Math.max(0, target), this.s.jsMax()) - this.s.js.scroll;
    this.s.log.push(
      `t${this.s.now} pass ${place.kind === "end" ? "end" : place.kind === "top" ? "top" : `${place.key} ${place.into.toFixed(0)}`} target ${target.toFixed(0)} scroll ${this.s.js.scroll.toFixed(0)} diff ${diff.toFixed(1)}`,
    );
    if (Math.abs(diff) > MIN_ADJUST) this.s.requestAdjust(diff);
  }

  private change(cause: ChangeCause): void {
    const { place } = this.keeper.change(cause, this.s.now);
    // a change of the layout itself: the row the place is in is measured again at the new size, and the place keeps its line in it
    if (cause === "epoch") {
      this.scale = place?.kind === "row" ? { key: place.key, from: place.size } : null;
      this.s.remeasureMounted();
    }
    this.apply();
  }

  onEpoch(): void {
    this.change("epoch");
  }

  onViewport(): void {
    this.change("viewport");
  }

  onHeader(): void {
    this.change("header");
  }

  onPadding(): void {
    this.change("padding");
  }

  onMeasure(): void {
    this.change("rows");
  }

  onData(): void {
    this.change("data");
  }

  onScroll(value: number): void {
    this.s.js.scroll = value;
    if (this.keeper.isOpen()) this.apply();
  }

  gesture(): void {
    this.scale = null;
    this.keeper.gesture();
  }

  scrollRequest(): void {
    this.scale = null;
    this.keeper.scrollRequest();
  }

  landed(): void {
    this.keeper.sample(this.s.readPlace(), this.s.now);
  }

  tick(): void {
    if (this.keeper.tick(this.s.now)) {
      this.scale = null;
      this.keeper.sample(this.s.readPlace(), this.s.now);
    }
  }
}
