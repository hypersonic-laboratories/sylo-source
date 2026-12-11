// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: a test rig, not product code
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// The six cases. Each run has a pass condition that comes back DIFFERENT if the product is broken, every number it rests on is recorded, and a run that
// throws is a FAIL with its reason (never a skipped run). The page's own log of the taps it received, and Chrome's own list of windows, are the judges.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ViewHandle, ViewState } from "../../../app/src/core/browser/views.ts";
import type { Browser, BrowserOptions } from "./browser-rig.ts";
import { pixelsOf } from "./cdp.ts";
import type { Edge } from "./stack.ts";
import type { CutProxy } from "./proxy.ts";
import type { Phone, Shot, Viewer } from "./phone.ts";
import type { AppKind, Site } from "./site.ts";
import { log, now, scrub, sleep, since, until, writeJson } from "./util.ts";
import { newId } from "../../../app/src/core/platform/random.ts";
import { isLive, pictureDim, takesTouches } from "../../../app/src/features/chat/browser/live/waiting.ts";
import { HANDOVER_CASES } from "./handover-cases.ts";
import { REAL_MODEL_CASES } from "./case32.ts";

export interface Ctx {
  readonly phone: Phone;
  readonly site: Site;
  readonly edge: Edge;
  browser: Browser;
  /** Stops the Chrome there is, and starts a fresh one (a new profile, a new pairing of the extension) with the phone approving it; it becomes `browser`. */
  fresh(options: BrowserOptions): Promise<Browser>;
  readonly proxies: { readonly phone: CutProxy; readonly ext: CutProxy };
  readonly out: string;
}

export interface RunResult {
  readonly case: number;
  readonly run: number;
  readonly pass: boolean;
  readonly ms: number;
  readonly failures: string[];
  readonly numbers: Record<string, unknown>;
}

/** What a run collects as it goes: its facts, and the failures that make it FAIL. */
export class Run {
  readonly failures: string[] = [];
  readonly numbers: Record<string, unknown> = {};
  readonly started = now();
  readonly dir: string;
  readonly ctx: Ctx;
  readonly n: number;
  readonly r: number;
  readonly edgeFrom: number;
  readonly runsFrom: number;
  constructor(ctx: Ctx, n: number, r: number, edgeFrom: number) {
    this.runsFrom = ctx.phone.runIds.length;
    this.ctx = ctx;
    this.n = n;
    this.r = r;
    this.edgeFrom = edgeFrom;
    this.dir = join(ctx.out, "evidence", `case${n}-run${r}`);
    mkdirSync(this.dir, { recursive: true });
  }
  check(name: string, ok: boolean, value?: unknown): boolean {
    this.numbers[name] = value ?? ok;
    if (!ok) {
      this.failures.push(`${name}${value === undefined ? "" : ` = ${JSON.stringify(value)}`}`);
    }
    return ok;
  }
  save(name: string, content: string | Uint8Array): void {
    writeFileSync(join(this.dir, name), typeof content === "string" ? scrub(content) : content);
  }
  finish(): RunResult {
    // the edge's own lines of this run, scrubbed: what it said of views and links while the run went
    const lines = this.ctx.edge
      .logSince(this.edgeFrom)
      .split("\n")
      .filter((line) => /box\.(view|task|link)|Durable Object|run\.end|orphans/.test(line))
      .slice(-400);
    this.save("edge-lines.txt", lines.join("\n"));
    // what the phone knew of each task this run started: the view's own state (scalars only, never a picture), the events it heard, how many pictures came
    for (const [k, runId] of this.ctx.phone.runIds.slice(this.runsFrom).entries()) {
      const state = (this.ctx.phone.stateOf(runId) ?? {}) as unknown as Record<string, unknown>;
      const scalars = Object.fromEntries(Object.entries(state).filter(([, value]) => value === undefined || ["string", "number", "boolean"].includes(typeof value)));
      const kept = this.ctx.phone.pictures.get(runId);
      this.save(
        `phone-task${k}.json`,
        JSON.stringify({ state: scalars, pictures: kept === undefined ? 0 : kept.count, firstAt: kept?.first?.t, events: this.ctx.phone.viewEvents.filter((event) => event.run === runId || event.run === undefined).slice(-60) }, null, 1),
      );
    }
    const result: RunResult = { case: this.n, run: this.r, pass: this.failures.length === 0, ms: since(this.started), failures: this.failures, numbers: this.numbers };
    writeJson(join(this.dir, "result.json"), result);
    return result;
  }
}

const label = (n: number, r: number, k = 0): string => `c${n}r${r}t${k}`;

/** A waiting task, started the real way: a chat message, a scripted model, `sylo task start --open --in chrome --url <page>`. Returns once its page has loaded. */
async function startWaiting(ctx: Ctx, page: string, where: { readonly thread?: string } = {}): Promise<string> {
  const runId = await ctx.phone.say(`RIG open ${ctx.site.url(page)}`, where);
  await until(`the page ${page} loaded in Chrome`, () => ctx.site.target(page), 60_000, 100);
  return runId;
}

/** How many starts each driven task's page needed (the first one the tidying of Chrome's windows left no tab for), by page. */
const driveStarts = new Map<string, number>();

/** A driven task: the scripted model opens the page and then sits in `sylo browser wait --seconds 30` calls. */
async function startDriven(ctx: Ctx, page: string, where: { readonly thread?: string } = {}): Promise<string> {
  // once more when its first command found nothing to open a tab in (Chrome has just had windows closed under the extension: the rig's own tidying)
  for (let attempt = 1; ; attempt += 1) {
    const runId = await ctx.phone.say(`RIG drive ${ctx.site.url(page)}`, where);
    const loaded = await until(`the page ${page} loaded in Chrome`, () => ctx.site.target(page), 25_000, 100).catch(() => undefined);
    if (loaded !== undefined) {
      driveStarts.set(page, attempt);
      return runId;
    }
    log(`driven task ${runId.slice(0, 6)} did not open its page (attempt ${attempt})`);
    if (attempt >= 4) {
      throw new Error(`the page ${page} loaded in Chrome: not after ${attempt} starts`);
    }
    ctx.phone.stop(runId);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
    await sleep(1500);
  }
}

async function firstShot(ctx: Ctx, runId: string, ms = 30_000): Promise<Shot | undefined> {
  return until("a first picture", () => ctx.phone.pictures.get(runId)?.first, ms, 25).catch(() => undefined);
}

/** The person takes control: asked, and the time until the phone's own view says it holds. Undefined when it never did. */
async function take(ctx: Ctx, runId: string, handle: ViewHandle, ms = 20_000): Promise<number | undefined> {
  const t0 = now();
  handle.take();
  return ctx.phone
    .waitState("control given", runId, (state) => state.holdsControl, ms)
    .then(() => since(t0))
    .catch(() => undefined);
}

/** What the phone's own view says when a tap did not land: a picture marked stale (the extension's guard dropped it, or the phone's was old), the link away, or neither (then the tap went astray elsewhere). */
function tapWhy(
  ctx: Ctx,
  runId: string,
  stateOf: (runId: string) => ViewState | undefined = (id) => ctx.phone.stateOf(id),
): { stale: boolean | null; away: boolean | null; phase: string | null; holds: boolean | null } {
  const state = stateOf(runId);
  return { stale: state?.stale ?? null, away: state?.away ?? null, phase: state?.phase ?? null, holds: state?.holdsControl ?? null };
}

/** `n` taps on the page's Go button, each read from the page's layout at that moment; a tap lands when the page logs it at the place aimed at. */
async function tapAndCount(
  ctx: Ctx,
  page: string,
  runId: string,
  handle: ViewHandle,
  n: number,
  stateOf: (runId: string) => ViewState | undefined = (id) => ctx.phone.stateOf(id),
  spot?: { readonly id: string; readonly kind: AppKind },
): Promise<{ landed: number; sent: number; taps: unknown[] }> {
  let landed = 0;
  const taps: unknown[] = [];
  // a finger takes a moment to go from the button that gave it the browser to the page: the first tap comes 300 ms after the hold is the phone's
  await sleep(300);
  for (let i = 0; i < n; i += 1) {
    // the screen takes a touch only over a live picture the person holds (the app's `takesTouches`): a finger is not counted as lost for a moment the screen showed it was not ready
    const ready = await until("the screen takes touches", () => stateOf(runId) !== undefined && takesTouches(stateOf(runId) as never, undefined), 8_000, 25).catch(() => undefined);
    if (ready === undefined) {
      taps.push({ i, error: "the screen took no touch for 8 s", whyLost: tapWhy(ctx, runId, stateOf) });
      continue;
    }
    const target = ctx.site.target(page, spot?.id ?? "go", spot?.kind);
    if (target === undefined) {
      taps.push({ i, error: "no layout" });
      continue;
    }
    const before = ctx.site.tapsOf(page).length;
    const t0 = now();
    ctx.phone.tap(handle, target.x, target.y);
    const heard = await until("the page logged the tap", () => ctx.site.tapsOf(page).slice(before).find((tap) => tap.target === (spot?.id ?? "go") && (spot === undefined || tap.kind === spot.kind)), 3_000, 25).catch(() => undefined);
    const ok = heard !== undefined && Math.abs(heard.x - target.x) <= 6 && Math.abs(heard.y - target.y) <= 6;
    if (ok) {
      landed += 1;
    }
    taps.push({ i, aimed: [target.x, target.y], got: heard === undefined ? null : [Math.round(heard.x), Math.round(heard.y)], ms: heard === undefined ? null : heard.at - t0, ok, runId: runId.slice(0, 6), ...(ok ? {} : { whyLost: { ...tapWhy(ctx, runId, stateOf), pageHeard: ctx.site.tapsOf(page).slice(before).map((tap) => ({ target: tap.target, x: Math.round(tap.x), y: Math.round(tap.y), inner: tap.inner, ms: tap.at - t0 })), pageEvents: ctx.site.eventsOf(page, t0 - 300, t0), pageNow: ctx.site.lastLayoutOf(page) } }) });
    await sleep(120);
  }
  return { landed, sent: n, taps };
}

/** The run's end: hand back if holding, let go of the view, Stop, and wait for the task to be over. */
async function cleanUp(ctx: Ctx, runId: string | undefined, handles: ViewHandle[]): Promise<void> {
  if (runId === undefined) {
    return;
  }
  try {
    ctx.phone.handBack(runId);
  } catch {
    // nothing held
  }
  for (const handle of handles) {
    try {
      handle.release();
    } catch {
      // already let go
    }
  }
  ctx.phone.stop(runId);
  await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
  await sleep(1500);
}

async function pagePixels(ctx: Ctx, shot: Shot): Promise<{ blue: boolean; r: number; g: number; b: number; white: number }> {
  const px = await pixelsOf(ctx.browser.chrome.cdp, ctx.browser.helper, shot.jpeg);
  return { blue: px.b > px.r + 60 && px.b > px.g + 30, r: Math.round(px.r), g: Math.round(px.g), b: Math.round(px.b), white: Number(px.white.toFixed(3)) };
}

const within5 = (a: number, b: number): boolean => Math.abs(a / b - 1) <= 0.05;

/** The one page size of a Sylo task tab (chrome-watch PR-A): the cloud browser's own 1280x800 CSS pixels, whatever the phone's stage, a view, a take or the window does. */
export const PAGE = Object.freeze({ width: 1280, height: 800 });
const pageAspect = PAGE.width / PAGE.height;

// ---- case 1: a waiting task's view -------------------------------------------------------------------------------------------------------------

async function case1(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(1, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    await pageIsFixed(run, page, "before watching");
    const opened = now();
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    const shot = await firstShot(ctx, runId);
    if (!run.check("first picture arrived", shot !== undefined)) {
      return;
    }
    const first = shot as Shot;
    run.numbers.firstPictureMs = first.t - opened;
    run.save("first-picture.jpg", first.jpeg);
    const px = await pagePixels(ctx, first);
    run.check("first picture shows the page (blue field with white heading)", px.blue && px.white > 0.003, px);
    const aspect = first.width / first.height;
    run.check("first picture is the page's own shape (aspect within 5% of 1280x800), not the phone stage's", within5(aspect, pageAspect), { picture: [first.width, first.height], aspect: Number(aspect.toFixed(3)), page: Number(pageAspect.toFixed(3)) });
    await pageIsFixed(run, page, "while watching");
    const given = await take(ctx, runId, handle);
    run.check("control is given", given !== undefined, given);
    if (given !== undefined) {
      const taps = await tapAndCount(ctx, page, runId, handle, 5);
      run.check("5 of 5 taps land on the page", taps.landed === 5, taps);
      await pageIsFixed(run, page, "after taking and tapping");
    }
    ctx.phone.handBack(runId);
    handle.release();
    await sleep(1500);
    await pageIsFixed(run, page, "after handing back and closing the view");
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 2: five tasks in a row, Stop each ----------------------------------------------------------------------------------------------------

async function case2(run: Run): Promise<void> {
  const { ctx } = run;
  const left: number[] = [];
  for (let k = 0; k < 5; k += 1) {
    const page = label(2, run.r, k);
    const runId = await startWaiting(ctx, page);
    const handles: ViewHandle[] = [];
    try {
      handles.push(ctx.phone.watch(runId));
      await firstShot(ctx, runId, 20_000);
    } finally {
      ctx.phone.stop(runId);
      for (const handle of handles) {
        handle.release();
      }
    }
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
    // Chrome's own list, given up to 10 s to settle: the windows Sylo opened that are still there
    const windows = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 10_000, 500).catch(() => ctx.browser.syloWindows());
    left.push(windows.length);
    run.numbers[`windowsAfterStop${k + 1}`] = windows;
    log(`case 2 run ${run.r} task ${k + 1}: ${windows.length} Sylo window(s) left`);
  }
  run.check("Chrome's window list is back to baseline after every Stop (0 windows left each time)", left.every((count) => count === 0), left);
}

// ---- case 3: a held view through 3 real Durable Object restarts --------------------------------------------------------------------------------

async function case3(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(3, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const given = await take(ctx, runId, handle);
    if (!run.check("control is given before the restarts", given !== undefined, given)) {
      return;
    }
    const before = (await tapAndCount(ctx, page, runId, handle, 2)).landed;
    run.check("2 of 2 taps land before the restarts", before === 2, before);
    const viewsBefore = ctx.phone.viewIdsOf(runId);
    run.check("one view id before the restarts", viewsBefore.length === 1, viewsBefore.length);
    for (let n = 1; n <= 3; n += 1) {
      const mark = now();
      const resetMs = await ctx.edge.reset();
      run.numbers[`reset${n}Ms`] = resetMs;
      const back = await ctx.phone
        .waitState(`the hold after restart ${n}`, runId, (state) => state.holdsControl && state.phase === "live", 60_000)
        .then(() => since(mark))
        .catch(() => undefined);
      run.check(`restart ${n}: the same hold is back at the phone`, back !== undefined, back);
      const ended = ctx.phone.endsOf(runId, mark);
      const newViews = ctx.phone.viewIdsOf(runId).filter((id) => !viewsBefore.includes(id)).length;
      run.check(`restart ${n}: the same view id comes back, and no end but the connection's own loss is told`, newViews === 0 && ended.length === 0, { newViewIds: newViews, viewEnds: ended });
      run.check(`restart ${n}: the run is not ended`, ctx.phone.tasks.get(runId)?.ended === undefined);
      if (back !== undefined) {
        const taps = await tapAndCount(ctx, page, runId, handle, 3);
        run.check(`restart ${n}: 3 of 3 taps land`, taps.landed === 3, taps);
      }
    }
    run.numbers.viewIdsSeen = ctx.phone.viewIdsOf(runId).length;
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 4: 10 take / hand back cycles while the task sits in a 30 s wait -------------------------------------------------------------------------

async function case4(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(4, run.r);
  const runId = await startDriven(ctx, page);
  run.numbers.startsNeeded = driveStarts.get(page) ?? 1;
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    // the model opened the page, and goes on to its first `wait --seconds 30`: the cycles start once it is inside one
    await sleep(3000);
    const cycles: unknown[] = [];
    for (let c = 1; c <= 10; c += 1) {
      const t0 = now();
      const given = await take(ctx, runId, handle, 8_000);
      let landed = 0;
      if (given !== undefined) {
        landed = (await tapAndCount(ctx, page, runId, handle, 1)).landed;
      }
      const tBack = now();
      ctx.phone.handBack(runId);
      const handed = await ctx.phone
        .waitState("handed back", runId, (state) => !state.holdsControl && !state.wantsControl, 8_000)
        .then(() => since(tBack))
        .catch(() => undefined);
      const total = since(t0);
      cycles.push({ cycle: c, takeMs: given ?? null, tapLanded: landed === 1, handBackMs: handed ?? null, cycleMs: total });
      if (given === undefined || handed === undefined) {
        // a wedged view: let go of it so the next cycle starts from a known place
        handle.giveBack();
        await sleep(1000);
      }
      await sleep(250);
    }
    run.numbers.cycles = cycles;
    const slow = (cycles as { cycleMs: number }[]).filter((cycle) => cycle.cycleMs >= 2000).length;
    const lost = (cycles as { tapLanded: boolean }[]).filter((cycle) => !cycle.tapLanded).length;
    run.check("every cycle (take, tap, hand back) completes in under 2 s", slow === 0, { slowCycles: slow, of: 10 });
    run.check("no tap is lost", lost === 0, { lostTaps: lost, of: 10 });
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 5: the phone is backgrounded 45 s while holding ------------------------------------------------------------------------------------------

async function case5(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(5, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const given = await take(ctx, runId, handle);
    if (!run.check("control is given before the background", given !== undefined, given)) {
      return;
    }
    run.check("a tap lands before the background", (await tapAndCount(ctx, page, runId, handle, 1)).landed === 1);
    ctx.phone.background(handles);
    log(`case 5 run ${run.r}: the phone is in the background`);
    await sleep(45_000);
    ctx.phone.foreground();
    await until("the chat synced again", () => ctx.phone.state.isSynced, 60_000, 100).catch(() => undefined);
    ctx.phone.forgetPictures(runId);
    const back = ctx.phone.watch(runId);
    handles.push(back);
    // what the person sees a few seconds after coming back
    await sleep(8_000);
    const state = ctx.phone.stateOf(runId);
    const task = ctx.phone.tasks.get(runId);
    const serverHeld = task?.control !== undefined;
    const holds = state?.holdsControl === true;
    const told = task?.handedBack !== undefined || state?.endedBecause !== undefined || task?.ended !== undefined;
    run.numbers.afterReturn = { phase: state?.phase, holdsControl: holds, wantsControl: state?.wantsControl, endedBecause: state?.endedBecause ?? null, serverHolds: serverHeld, told };
    run.check("on return: still holding, or told in the app's own words (never a silent Take control over a held run)", holds || (!serverHeld && told), { holds, serverHeld, told });
    if (holds) {
      run.check("on return, a tap lands", (await tapAndCount(ctx, page, runId, back, 1)).landed === 1);
    }
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 6: a 40 s outage (both links cut) and a real object reset while holding ------------------------------------------------------------------

async function case6(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(6, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const given = await take(ctx, runId, handle);
    if (!run.check("control is given before the outage", given !== undefined, given)) {
      return;
    }
    run.check("2 of 2 taps land before the outage", (await tapAndCount(ctx, page, runId, handle, 2)).landed === 2);
    const viewsBefore = ctx.phone.viewIdsOf(runId);
    const cutAt = now();
    ctx.proxies.phone.cut();
    ctx.proxies.ext.cut();
    log(`case 6 run ${run.r}: the network is cut (both links)`);
    await sleep(8_000);
    run.numbers.resetMs = await ctx.edge.reset();
    await sleep(Math.max(0, 40_000 - since(cutAt)));
    ctx.proxies.phone.restore();
    ctx.proxies.ext.restore();
    log(`case 6 run ${run.r}: the network is back after ${since(cutAt)} ms`);
    const restoredAt = now();
    const back = await ctx.phone
      .waitState("the hold after the outage", runId, (state) => state.holdsControl && state.phase === "live", 90_000)
      .then(() => since(restoredAt))
      .catch(() => undefined);
    run.check("same hold afterwards (the phone holds, live)", back !== undefined, back);
  if (back === undefined) {
    // what the phone showed, once for each change, and what its sockets and the edge told it: the evidence of a hold that did not come back
    const trace = input.sampled.filter((each, i) => i === 0 || each.shape !== input.sampled[i - 1]?.shape).map((each) => `${each.t}:${each.shape}`);
    run.numbers.phoneTrace = trace.slice(0, 60);
    run.numbers.phoneEvents = ctx.phone.viewEvents.filter((event) => event.t >= input.cutAt).slice(0, 60);
  }
    const newViews = ctx.phone.viewIdsOf(runId).filter((id) => !viewsBefore.includes(id)).length;
    const ended = ctx.phone.endsOf(runId, cutAt);
    run.check("same view id comes back, and no end but the connection's own loss is told", newViews === 0 && ended.length === 0, { newViewIds: newViews, viewEnds: ended });
    run.check("the run is not ended", ctx.phone.tasks.get(runId)?.ended === undefined);
    if (back !== undefined) {
      const taps = await tapAndCount(ctx, page, runId, handle, 3);
      run.check("3 of 3 taps land after the outage", taps.landed === 3, taps);
    }
  } finally {
    ctx.proxies.phone.restore();
    ctx.proxies.ext.restore();
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 7: two tasks at once, the second from a side chat ------------------------------------------------------------------------------------

async function case7(run: Run): Promise<void> {
  const { ctx } = run;
  const pageA = label(7, run.r, 0);
  const pageB = label(7, run.r, 1);
  const handles: ViewHandle[] = [];
  let a: string | undefined;
  let b: string | undefined;
  try {
    a = await startWaiting(ctx, pageA);
    // the second ask is made in a side chat, so it starts a task of its own and steers none
    b = await startWaiting(ctx, pageB, { thread: newId() });
    run.check("the second ask started a task of its own", b !== a);
    const both = await ctx.browser.syloWindows();
    run.numbers.windowsWithTwoTasks = both;
    run.check("Chrome has two Sylo windows, one for each task", both.length === 2, both.length);
    for (const [name, runId] of [["second", b], ["first", a]] as const) {
      ctx.phone.forgetPictures(runId);
      const handle = ctx.phone.watch(runId);
      handles.push(handle);
      const shot = await firstShot(ctx, runId);
      if (!run.check(`${name} task: a first picture arrived`, shot !== undefined)) {
        return;
      }
      const first = shot as Shot;
      run.save(`first-${name}.jpg`, first.jpeg);
      const px = await pagePixels(ctx, first);
      const aspect = first.width / first.height;
      run.check(`${name} task: its picture is the page, in the page's own shape (aspect within 5% of 1280x800), without Chrome's own tab strip`, px.blue && within5(aspect, pageAspect), { px, picture: [first.width, first.height] });
      handle.release();
    }
    // Stop the first: the second goes on in its own window, and its view still draws
    ctx.phone.stop(a);
    await until("the first task over", () => ctx.phone.tasks.get(a as string)?.ended, 25_000, 100).catch(() => undefined);
    await sleep(1500);
    // (the box's first window is kept until the last task is over, by design: it is the first task's, and a second task's window is never it)
    await sleep(2000);
    const after = await ctx.browser.syloWindows();
    run.numbers.windowsAfterFirstStop = after;
    run.check("stopping the first task leaves the second's window open: at least one window is left, and no more than the two there were", after.length >= 1 && after.length <= 2, after.length);
    run.check("the second task is not ended", ctx.phone.tasks.get(b)?.ended === undefined);
    ctx.phone.forgetPictures(b);
    const again = ctx.phone.watch(b);
    handles.push(again);
    const shot = await firstShot(ctx, b);
    run.check("the second task's view still draws after the first was stopped", shot !== undefined);
    if (shot !== undefined) {
      const given = await take(ctx, b, again);
      run.check("the second task: control is given", given !== undefined, given);
      if (given !== undefined) {
        const taps = await tapAndCount(ctx, pageB, b, again, 3);
        run.check("the second task: 3 of 3 taps land", taps.landed === 3, taps);
      }
    }
  } finally {
    await cleanUp(ctx, b, handles);
    if (a !== undefined) {
      ctx.phone.stop(a);
    }
    const windows = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 10_000, 500).catch(() => ctx.browser.syloWindows());
    run.numbers.windowsAfterBothStops = windows;
    run.check("Chrome is back to baseline after both Stops", windows.length === 0, windows.length);
  }
}

// ---- case 8: the phone's own link to a held view drops by itself ---------------------------------------------------------------------------------

async function case8(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(8, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const given = await take(ctx, runId, handle);
    if (!run.check("control is given before the drop", given !== undefined, given)) {
      return;
    }
    run.check("2 of 2 taps land before the drop", (await tapAndCount(ctx, page, runId, handle, 2)).landed === 2);
    const viewsBefore = ctx.phone.viewIdsOf(runId);
    // sample what the screen would say every 100 ms from the drop on: a lost screen that still holds is the defect
    const seen: { t: number; phase: string; holds: boolean; because: string | null; retrying: boolean }[] = [];
    const sampler = setInterval(() => {
      const state = ctx.phone.stateOf(runId);
      if (state !== undefined) {
        seen.push({ t: since(cutAt), phase: state.phase, holds: state.holdsControl === true, because: state.endedBecause ?? null, retrying: state.retrying === true });
      }
    }, 100);
    const cutAt = now();
    const dropped = ctx.proxies.phone.dropPath("/view");
    run.numbers.viewLinksDropped = dropped;
    log(`case 8 run ${run.r}: the phone's view link is dropped by itself (${dropped} connection(s))`);
    run.check("a view link was there to drop", dropped >= 1, dropped);
    // the drop is first seen by the phone (the screen leaves live, reconnecting); only then is the way back waited for, so a hold that never left is not counted as back
    const noticed = await ctx.phone
      .waitState("the drop is seen", runId, (state) => state.phase !== "live" || state.retrying === true, 10_000)
      .then(() => since(cutAt))
      .catch(() => undefined);
    run.numbers.dropNoticedMs = noticed ?? null;
    run.check("the phone saw its link drop", noticed !== undefined, noticed);
    const back = await ctx.phone
      .waitState("the hold after the drop", runId, (state) => state.holdsControl && state.phase === "live" && state.firstFrame && state.retrying !== true, 30_000)
      .then(() => since(cutAt))
      .catch(() => undefined);
    clearInterval(sampler);
    run.numbers.screenAfterDrop = seen.filter((_, i) => i % 5 === 0).slice(0, 40);
    run.check("the same hold is back at the phone, live", back !== undefined, back);
    const lostScreens = seen.filter((each) => each.phase === "ended" && !each.retrying);
    run.check("the screen never says lost while the person holds (no ended screen without a retry)", lostScreens.length === 0, lostScreens.slice(0, 3));
    run.check("the hold never fell at the phone", seen.every((each) => each.holds), seen.filter((each) => !each.holds).slice(0, 3));
    run.check("the task still says the person holds it", ctx.phone.tasks.get(runId)?.control !== undefined);
    const ended = ctx.phone.endsOf(runId, cutAt);
    const newViews = ctx.phone.viewIdsOf(runId).filter((id) => !viewsBefore.includes(id)).length;
    run.check("the same view id comes back, and no end is told but the link's own loss", newViews === 0 && ended.length === 0, { newViewIds: newViews, viewEnds: ended });
    if (back !== undefined) {
      const taps = await tapAndCount(ctx, page, runId, handle, 3);
      run.check("3 of 3 taps land after the drop", taps.landed === 3, taps);
    }
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

/** Case 9 (F2): the person holds the first task while a second is asked for in a side chat: the second is never put in the first's window, whenever it is given its own. */
async function case9(run: Run): Promise<void> {
  const { ctx } = run;
  const pageA = label(9, run.r, 0);
  const pageB = label(9, run.r, 1);
  const handles: ViewHandle[] = [];
  let a: string | undefined;
  let b: string | undefined;
  try {
    a = await startWaiting(ctx, pageA);
    const handleA = ctx.phone.watch(a);
    handles.push(handleA);
    await firstShot(ctx, a);
    const given = await take(ctx, a, handleA);
    if (!run.check("control of the first task is given", given !== undefined, given)) {
      return;
    }
    // the second ask, from a side chat, while the person holds the first
    b = await ctx.phone.say(`RIG open ${ctx.site.url(pageB)}`, { thread: newId() });
    run.check("the second ask started a task of its own", b !== a);
    const early = await until(`the page ${pageB} loaded while the first is held`, () => ctx.site.target(pageB), 20_000, 100).catch(() => undefined);
    const whileHeld = await ctx.browser.syloWindows();
    run.numbers.windowsWhileHeld = whileHeld;
    run.numbers.secondLoadedWhileHeld = early !== undefined;
    run.check("while the person holds the first, the second never shares the first's window", early === undefined || whileHeld.length === 2, whileHeld.length);
    ctx.phone.handBack(a);
    await until(`the page ${pageB} loaded`, () => ctx.site.target(pageB), 60_000, 100);
    const both = await ctx.browser.syloWindows();
    run.numbers.windowsAfterHandBack = both;
    run.check("Chrome has two Sylo windows, one for each task", both.length === 2, both.length);
    ctx.phone.forgetPictures(b);
    const handleB = ctx.phone.watch(b);
    handles.push(handleB);
    const shot = await firstShot(ctx, b);
    if (run.check("the second task: a first picture arrived", shot !== undefined)) {
      const first = shot as Shot;
      const px = await pagePixels(ctx, first);
      run.check("the second task's picture is the page, in the page's own shape, without Chrome's own tab strip", px.blue && within5(first.width / first.height, pageAspect), { px, picture: [first.width, first.height] });
    }
  } finally {
    await cleanUp(ctx, b, handles);
    if (a !== undefined) {
      ctx.phone.stop(a);
    }
    const windows = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 10_000, 500).catch(() => ctx.browser.syloWindows());
    run.check("Chrome is back to baseline after both Stops", windows.length === 0, windows.length);
  }
}

// ---- case 10 (D4): the first task after a FRESH pairing of the Chrome, stage by stage, against the same task on the same pairing ---------------------

interface Stamped {
  readonly at: number;
  readonly event: Record<string, unknown>;
}

/** The edge's own JSON lines since `from` (a byte offset), each with the wall clock the rig read it at (stack.ts stamps every line). */
function edgeEvents(ctx: Ctx, from: number): Stamped[] {
  const out: Stamped[] = [];
  for (const line of ctx.edge.logSince(from).split("\n")) {
    const match = /^@(\d+) .*?(\{.*\})\s*$/.exec(line);
    if (match === null) {
      continue;
    }
    try {
      out.push({ at: Number(match[1]), event: JSON.parse(match[2] as string) as Record<string, unknown> });
    } catch {
      // a line that is not one of the edge's
    }
  }
  return out;
}

/** The scripted model's own notes (each time it was asked, and what it answered), with the time they were written. */
function modelNotes(ctx: Ctx): { at: number; key: string }[] {
  const file = join(ctx.edge.stack.run, "model-script-calls.jsonl");
  if (!existsSync(file)) {
    return [];
  }
  const out: { at: number; key: string }[] = [];
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    try {
      const note = JSON.parse(line) as { t: string; key: string };
      out.push({ at: Date.parse(note.t), key: note.key });
    } catch {
      // not a note
    }
  }
  return out;
}

/** The extension worker's console lines (ISO time, JSON event) since `from` ms; empty when the worker's console is not watched. */
function extensionEvents(file: string | undefined, from: number): Stamped[] {
  if (file === undefined || !existsSync(file)) {
    return [];
  }
  const out: Stamped[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^\[([^\]]+)\] info (\{.*\})$/.exec(line);
    if (match === null) {
      continue;
    }
    const at = Date.parse(match[1] as string);
    if (at >= from) {
      try {
        out.push({ at, event: JSON.parse(match[2] as string) as Record<string, unknown> });
      } catch {
        // truncated line
      }
    }
  }
  return out;
}

/** One driven task, started by a chat message the real way, timed from the message to the first picture; its stages are placed on the rig's clock. */
async function timedTask(run: Run, k: number, page: string): Promise<void> {
  const { ctx } = run;
  const p = `t${k}_`;
  const edgeFrom = ctx.edge.logSize();
  const t0 = now();
  let runId: string | undefined;
  const handles: ViewHandle[] = [];
  try {
    runId = await ctx.phone.say(`RIG drive ${ctx.site.url(page)}`);
    const tRun = now();
    run.numbers[`${p}sayToRunMs`] = tRun - t0;
    handles.push(ctx.phone.watch(runId));
    const loaded = await until(`the page ${page} loaded in Chrome`, () => ctx.site.target(page), 120_000, 20).catch(() => undefined);
    const tPage = now();
    run.check(`task ${k}: the page loaded in Chrome`, loaded !== undefined);
    const shot = await firstShot(ctx, runId, 60_000);
    run.check(`task ${k}: a first picture arrived`, shot !== undefined);
    const tShot = shot?.t;
    if (loaded !== undefined) {
      run.numbers[`${p}sayToPageMs`] = tPage - t0;
    }
    if (tShot !== undefined) {
      run.numbers[`${p}sayToShotMs`] = tShot - t0;
      run.numbers[`${p}pageToShotMs`] = tShot - tPage;
    }
    // placed on one clock: what the edge said, what the scripted model was asked, what the extension logged
    const events = edgeEvents(ctx, edgeFrom);
    const started = events.find((each) => each.event.event === "box.task" && each.event.step === "started");
    const first = events.find((each) => each.event.event === "box.task" && each.event.step === "first_command");
    const calls = events.filter((each) => each.event.event === "box.call" && each.at >= (started?.at ?? t0));
    const call = calls[0];
    const waited = events.find((each) => each.event.event === "box.link" && each.event.result === "start_waited");
    const notes = modelNotes(ctx).filter((each) => each.at >= t0 - 50);
    const chatModel = notes.find((each) => each.key === "chat-drive");
    const browserModel = notes.find((each) => each.key === "browser-open");
    if (chatModel !== undefined) {
      run.numbers[`${p}sayToChatModelMs`] = chatModel.at - t0;
    }
    if (started !== undefined) {
      run.numbers[`${p}runToStartedMs`] = started.at - tRun;
      if (browserModel !== undefined) {
        run.numbers[`${p}startedToBrowserModelMs`] = browserModel.at - started.at;
      }
    }
    if (first !== undefined) {
      run.numbers[`${p}firstCommandMs`] = Number(first.event.first_command_ms);
      run.numbers[`${p}firstCommandBoxMs`] = first.event.box_ms === undefined ? null : Number(first.event.box_ms);
      run.numbers[`${p}firstCommandOp`] = String(first.event.op);
    }
    if (call !== undefined && started !== undefined) {
      run.numbers[`${p}startedToFirstCallMs`] = call.at - Number(call.event.duration_ms ?? 0) - started.at;
      run.numbers[`${p}firstCallOp`] = String(call.event.op);
      run.numbers[`${p}firstCallDurationMs`] = Number(call.event.duration_ms ?? 0);
      run.numbers[`${p}firstCallWaitedMs`] = Number(call.event.waited_ms ?? 0);
      if (loaded !== undefined) {
        run.numbers[`${p}firstCallToPageMs`] = tPage - call.at;
      }
    }
    run.numbers[`${p}startWaitedMs`] = waited === undefined ? 0 : Number(waited.event.waitedMs);
    const ext = extensionEvents(ctx.browser.consoleFile, t0).find((each) => each.event.event === "box.call");
    if (ext !== undefined) {
      run.numbers[`${p}extFirstCallMs`] = ext.at - Number(ext.event.duration_ms ?? 0) - t0;
    }
    run.save(`task${k}-edge-events.json`, JSON.stringify({ t0, tRun, tPage, tShot, events: events.map((each) => ({ dt: each.at - t0, ...each.event })), model: notes.map((each) => ({ dt: each.at - t0, key: each.key })) }, null, 1));
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

/** D4: for each run a fresh Chrome profile and a fresh pairing of the extension, then a driven task as soon as the popup says Connected (or after an idle gap, so the worker can sleep), then a second task on the same pairing. */
async function case10(run: Run): Promise<void> {
  const { ctx } = run;
  const gaps = (process.env.RIG_GAPS ?? "0,0,0,0,20,20,45,45").split(",").map((each) => Number(each.trim()));
  const gap = gaps[(run.r - 1) % gaps.length] ?? 0;
  run.numbers.gapSec = gap;
  const browser = await ctx.fresh({ consoleName: `extension-console-c10r${run.r}.log`, watch: gap < 30 });
  const m = browser.marks;
  const at = (key: string): number => m[key] ?? Number.NaN;
  run.numbers.pairLaunchToWorkerMs = at("workerUp") - at("start");
  run.numbers.pairWorkerToCodeMs = at("code") - at("workerUp");
  run.numbers.pairCodeToApprovedMs = at("approved") - at("code");
  run.numbers.pairApprovedToConnectedMs = at("connected") - at("approved");
  run.numbers.pairTotalMs = at("connected") - at("start");
  // the edge's first admission of a browser link after the phone approved, and the extension's own `opened`
  const admitted = edgeEvents(ctx, run.edgeFrom).find((each) => each.event.event === "box.link" && each.event.result === "admitted" && each.at >= at("approveStart"));
  if (admitted !== undefined) {
    run.numbers.pairApprovedToAdmittedMs = admitted.at - at("approved");
  }
  const opened = extensionEvents(browser.consoleFile, at("approveStart")).find((each) => each.event.event === "box.connection" && each.event.result === "opened");
  if (opened !== undefined) {
    run.numbers.pairApprovedToExtOpenedMs = opened.at - at("approved");
  }
  if (gap > 0) {
    await sleep(gap * 1000);
  }
  run.numbers.workerAlive = await browser.workerAlive();
  await timedTask(run, 1, label(10, run.r, 0));
  await sleep(1500);
  await timedTask(run, 2, label(10, run.r, 1));
  // the pairing's own stages, kept with the run
  run.save("pairing-marks.json", JSON.stringify({ ...m, gapSec: gap }, null, 1));
}

// ---- the hold survives every order of connection loss; the window survives a bounce and a Stop ---------------------------------

/** What the phone's own view says, sampled every 100 ms from `from`: the hold, the phase, whether the screen was told Chrome is missing, and why the view ended when the screen says so (a view that is reconnecting or asked for again says "reconnecting", not its end). */
interface Sample {
  readonly t: number;
  /** The phone's state in one word, for a trace when a case fails. */
  readonly shape?: string;
  readonly phase: string;
  readonly holds: boolean;
  readonly chrome: boolean;
  readonly ended: string | null;
  readonly taskHeld: boolean;
}

function sampleView(ctx: Ctx, runId: string, from: number): { readonly samples: Sample[]; stop(): void } {
  const samples: Sample[] = [];
  const timer = setInterval(() => {
    const state = ctx.phone.stateOf(runId);
    if (state !== undefined) {
      samples.push({ t: since(from), shape: `${state.phase}${state.reconnecting === true ? "+reconnecting" : ""}${state.retrying === true ? "+retrying" : ""}${state.away === true ? "+away" : ""}${state.firstFrame ? "+frame" : ""}`, phase: state.phase, holds: state.holdsControl === true, chrome: state.chrome !== undefined, ended: state.reconnecting === true || state.retrying === true ? null : (state.endedBecause ?? null), taskHeld: ctx.phone.tasks.get(runId)?.control !== undefined });
    }
  }, 100);
  return { samples, stop: () => clearInterval(timer) };
}

/** The Chrome tab that shows page `page`, from Chrome's own target list. */
async function tabOf(ctx: Ctx, page: string): Promise<string | undefined> {
  const mark = `r=${encodeURIComponent(page)}`;
  return (await ctx.browser.chrome.cdp.targets()).find((each) => each.type === "page" && each.url.includes(mark))?.targetId;
}

/** The tab's page size as Chrome reports it: the visual viewport (`Page.getLayoutMetrics`) and the page's own `innerWidth x innerHeight x devicePixelRatio`, and whether both are the one page size (1280x800 at 1). */
async function shapeOf(ctx: Ctx, page: string): Promise<{ width: number; height: number; inner: string; fixed: boolean } | undefined> {
  const tab = await tabOf(ctx, page);
  if (tab === undefined) {
    return undefined;
  }
  const { width, height } = await ctx.browser.chrome.cdp.layoutOf(tab);
  const inner = String(await ctx.browser.chrome.cdp.evalIn(tab, "innerWidth + 'x' + innerHeight + '@' + devicePixelRatio").catch(() => "?"));
  return { width, height, inner, fixed: Math.round(width) === PAGE.width && Math.round(height) === PAGE.height && inner === `${PAGE.width}x${PAGE.height}@1` };
}

/** The tab's page is the one page size now: a check named `when`. */
async function pageIsFixed(run: Run, page: string, when: string): Promise<boolean> {
  const size = await shapeOf(run.ctx, page);
  return run.check(`the tab's page is ${PAGE.width}x${PAGE.height} ${when}`, size?.fixed === true, size ?? null);
}

/** The checks every outage-while-holding case makes once the network is back: the same hold, the same view, nothing told as ended, taps land, the picture is the page's shape and the tab's page is 1280x800. */
async function holdAfterOutage(run: Run, input: { readonly page: string; readonly runId: string; readonly handle: ViewHandle; readonly viewsBefore: string[]; readonly cutAt: number; readonly restoredAt: number; readonly sampled: Sample[]; readonly settleMs?: number }): Promise<void> {
  const { ctx } = run;
  const { page, runId, handle } = input;
  const back = await ctx.phone
    .waitState("the hold after the outage", runId, (state) => state.holdsControl && state.phase === "live", 90_000)
    .then(() => since(input.restoredAt))
    .catch(() => undefined);
  run.check("same hold afterwards (the phone holds, live)", back !== undefined, back);
  const newViews = ctx.phone.viewIdsOf(runId).filter((id) => !input.viewsBefore.includes(id)).length;
  const ended = ctx.phone.endsOf(runId, input.cutAt);
  run.check("the same view id comes back, and no end but the connection's own loss is told", newViews === 0 && ended.length === 0, { newViewIds: newViews, viewEnds: ended });
  run.check("the run is not ended", ctx.phone.tasks.get(runId)?.ended === undefined);
  const lost = input.sampled.filter((each) => !each.holds);
  run.check("the hold never fell at the phone (no Take control, at any sample)", lost.length === 0, lost.slice(0, 3));
  const header = input.sampled.filter((each) => !each.taskHeld);
  run.check("the task says the person holds it at every sample (the header and the hold agree)", header.length === 0, header.slice(0, 3));
  const missing = input.sampled.filter((each) => each.chrome || each.ended !== null);
  run.check("the screen never says Chrome is missing or the view ended while the person holds", missing.length === 0, missing.slice(0, 3));
  if (back === undefined) {
    return;
  }
  const taps = await tapAndCount(ctx, page, runId, handle, 5);
  run.check("5 of 5 taps land after the outage", taps.landed === 5, taps);
  // the picture that comes after the outage is the page's own shape, and the tab's page is the one page size, now and again later
  const picture = await until("a picture after the outage", () => {
    const last = ctx.phone.pictures.get(runId)?.last;
    return last !== undefined && last.t > input.restoredAt ? last : undefined;
  }, 30_000, 50).catch(() => undefined);
  if (run.check("a picture came after the outage", picture !== undefined) && picture !== undefined) {
    const aspect = picture.width / picture.height;
    run.check("the picture after the outage is the page's own shape (aspect within 5% of 1280x800)", within5(aspect, pageAspect), { picture: [picture.width, picture.height], aspect: Number(aspect.toFixed(3)) });
  }
  await pageIsFixed(run, page, "after the outage");
  await sleep(input.settleMs ?? 30_000);
  await pageIsFixed(run, page, "still, 30 s later");
  const more = await tapAndCount(ctx, page, runId, handle, 2);
  run.check("2 more taps land 30 s later", more.landed === 2, more);
}

// ---- case 6b: case 6 with the cut order swapped: the extension's link goes first, the phone's 2 s later ---------------------------------------------

async function case6b(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(61, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  let sampler: ReturnType<typeof sampleView> | undefined;
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const given = await take(ctx, runId, handle);
    if (!run.check("control is given before the outage", given !== undefined, given)) {
      return;
    }
    run.check("2 of 2 taps land before the outage", (await tapAndCount(ctx, page, runId, handle, 2)).landed === 2);
    const viewsBefore = ctx.phone.viewIdsOf(runId);
    const cutAt = now();
    sampler = sampleView(ctx, runId, cutAt);
    // Chrome's link first: the edge sees the browser go away while the phone's view is still joined; the phone's link follows 2 s later
    ctx.proxies.ext.cut();
    await sleep(2_000);
    ctx.proxies.phone.cut();
    log(`case 6b run ${run.r}: the extension's link was cut, then the phone's 2 s later`);
    await sleep(12_000);
    ctx.proxies.ext.restore();
    ctx.proxies.phone.restore();
    const restoredAt = now();
    log(`case 6b run ${run.r}: both links are back after ${since(cutAt)} ms`);
    await holdAfterOutage(run, { page, runId, handle, viewsBefore, cutAt, restoredAt, sampled: sampler.samples, settleMs: 5_000 });
  } finally {
    sampler?.stop();
    ctx.proxies.phone.restore();
    ctx.proxies.ext.restore();
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 11: both links go silent while holding, for 20, 75 and 150 s ---------------------------------------------------------------------------

async function case11(run: Run): Promise<void> {
  const { ctx } = run;
  const freezes = (process.env.RIG_FREEZES ?? "20,75,150").split(",").map((each) => Number(each.trim())).filter((each) => each > 0);
  for (const [k, seconds] of freezes.entries()) {
    const page = label(11, run.r, k);
    const runId = await startWaiting(ctx, page);
    const handles: ViewHandle[] = [];
    let sampler: ReturnType<typeof sampleView> | undefined;
    const before = run.failures.length;
    try {
      await pageIsFixed(run, page, `before watching (${seconds} s)`);
      const handle = ctx.phone.watch(runId);
      handles.push(handle);
      const first = await firstShot(ctx, runId);
      if (first !== undefined) {
        run.check(`${seconds} s: the first picture is the page's own shape (aspect within 5% of 1280x800)`, within5(first.width / first.height, pageAspect), { picture: [first.width, first.height] });
      }
      const given = await take(ctx, runId, handle);
      if (!run.check(`${seconds} s: control is given before the freeze`, given !== undefined, given)) {
        continue;
      }
      await pageIsFixed(run, page, `while holding, before the freeze (${seconds} s)`);
      run.check(`${seconds} s: 2 of 2 taps land before the freeze`, (await tapAndCount(ctx, page, runId, handle, 2)).landed === 2);
      const viewsBefore = ctx.phone.viewIdsOf(runId);
      const cutAt = now();
      sampler = sampleView(ctx, runId, cutAt);
      ctx.proxies.phone.freeze();
      ctx.proxies.ext.freeze();
      log(`case 11 run ${run.r}: both links frozen for ${seconds} s`);
      await sleep(seconds * 1000);
      ctx.proxies.phone.thaw();
      ctx.proxies.ext.thaw();
      const restoredAt = now();
      log(`case 11 run ${run.r}: both links thawed after ${since(cutAt)} ms`);
      const scoped = new Run(ctx, 11, run.r, run.edgeFrom);
      await holdAfterOutage(scoped, { page, runId, handle, viewsBefore, cutAt, restoredAt, sampled: sampler.samples });
      for (const failure of scoped.failures) {
        run.failures.push(`${seconds} s: ${failure}`);
      }
      Object.assign(run.numbers, Object.fromEntries(Object.entries(scoped.numbers).map(([key, value]) => [`f${seconds}: ${key}`, value])));
    } finally {
      sampler?.stop();
      ctx.proxies.phone.thaw();
      ctx.proxies.ext.thaw();
      await cleanUp(ctx, runId, handles);
    }
    run.numbers[`f${seconds}_failed`] = run.failures.length > before;
  }
}

// ---- cases 12 and 13: the extension's link bounces, then the task is stopped (12) or ends by itself (13): Chrome's windows are back to baseline ---------

/** The link is reset every 1.5 s for 21 s and left down. */
async function bounce(ctx: Ctx): Promise<void> {
  const t0 = now();
  while (since(t0) < 21_000) {
    ctx.proxies.ext.cut();
    await sleep(750);
    ctx.proxies.ext.restore();
    await sleep(750);
  }
  ctx.proxies.ext.cut();
}

/** After the link is back, Chrome's windows that Sylo made are all gone within 30 s. */
async function windowsGoneAfterLinkBack(run: Run, what: string): Promise<void> {
  const { ctx } = run;
  ctx.proxies.ext.restore();
  const backAt = now();
  const left = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 30_000, 500).catch(() => ctx.browser.syloWindows());
  run.numbers.windowsLeft = left;
  run.numbers.windowsGoneMs = left.length === 0 ? since(backAt) : null;
  run.check(`${what}: Chrome's windows are back to baseline within 30 s of the link's return`, left.length === 0, left.length);
}

async function case12(run: Run): Promise<void> {
  const { ctx } = run;
  const variant = run.r % 2 === 1 ? "plain" : "object reset between Stop and the link's return";
  run.numbers.variant = variant;
  const page = label(12, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    handles.push(ctx.phone.watch(runId));
    await firstShot(ctx, runId);
    run.check("the task has its window", (await ctx.browser.syloWindows()).length >= 1);
    await bounce(ctx);
    log(`case 12 run ${run.r}: bounced for 21 s, link down; Stop`);
    ctx.phone.stop(runId);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
    run.check("the task is over", ctx.phone.tasks.get(runId)?.ended !== undefined);
    if (run.r % 2 === 0) {
      run.numbers.resetMs = await ctx.edge.reset();
    }
    await sleep(1_000);
    await windowsGoneAfterLinkBack(run, `Stop with the link down (${variant})`);
  } finally {
    ctx.proxies.ext.restore();
    for (const handle of handles) {
      handle.release();
    }
  }
}

async function case13(run: Run): Promise<void> {
  const { ctx } = run;
  const variant = run.r % 2 === 1 ? "plain" : "object reset between the end and the link's return";
  run.numbers.variant = variant;
  const page = label(13, run.r);
  const runId = await ctx.phone.say(`RIG driveend ${ctx.site.url(page)}`);
  const handles: ViewHandle[] = [];
  try {
    await until(`the page ${page} loaded in Chrome`, () => ctx.site.target(page), 60_000, 100);
    run.check("the task has its window", (await ctx.browser.syloWindows()).length >= 1);
    await bounce(ctx);
    log(`case 13 run ${run.r}: bounced for 21 s, link down; waiting for the task to end by itself`);
    await until("the task over by itself", () => ctx.phone.tasks.get(runId)?.ended, 120_000, 200).catch(() => undefined);
    run.check("the task ended by itself", ctx.phone.tasks.get(runId)?.ended !== undefined);
    if (run.r % 2 === 0) {
      run.numbers.resetMs = await ctx.edge.reset();
    }
    await sleep(1_000);
    await windowsGoneAfterLinkBack(run, `task end with the link down (${variant})`);
  } finally {
    ctx.proxies.ext.restore();
    ctx.phone.stop(runId);
    for (const handle of handles) {
      handle.release();
    }
  }
}


// ---- case 14 (viewer-build-13): after a link return the view says Live within 3 s, stays undimmed, and every tap made after Live lands --------------

/** What the screen decides from the phone's own view state: the Live pill, the dim over the picture, and whether the picture takes the person's touches. */
function screenOf(ctx: Ctx, runId: string): { live: boolean; dim: string | null; touches: boolean; phase: string | null } {
  const state = ctx.phone.stateOf(runId);
  if (state === undefined) {
    return { live: false, dim: null, touches: false, phase: null };
  }
  return { live: isLive(state, undefined), dim: pictureDim(state) ?? null, touches: takesTouches(state, undefined), phase: state.phase };
}

/** The faults of case 14, each a different way a link returns: both links frozen then thawed, the phone's link cut and restored, the extension's link cut and restored. */
const FAULTS14 = ["freeze20", "freeze75", "phone-cut8", "ext-cut8"] as const;
// how soon after the link returns the screen says Live: 3 s where the phone's own connection survived, longer where it had to make a link again
const BOUND_MS: Record<string, number> = { freeze20: 3_000, "ext-cut8": 3_000, freeze75: 5_000, "phone-cut8": 12_000 };

async function case14(run: Run): Promise<void> {
  const { ctx } = run;
  const wanted = (process.env.RIG_FAULTS14 ?? FAULTS14.join(",")).split(",").map((each) => each.trim()).filter((each) => each !== "");
  for (const [k, fault] of wanted.entries()) {
    const page = label(14, run.r, k);
    const runId = await startWaiting(ctx, page);
    const handles: ViewHandle[] = [];
    const before = run.failures.length;
    try {
      const handle = ctx.phone.watch(runId);
      handles.push(handle);
      await firstShot(ctx, runId);
      const given = await take(ctx, runId, handle);
      if (!run.check(`${fault}: control is given before the fault`, given !== undefined, given)) {
        continue;
      }
      run.check(`${fault}: 2 of 2 taps land before the fault`, (await tapAndCount(ctx, page, runId, handle, 2)).landed === 2);
      const seconds = fault.startsWith("freeze") ? Number(fault.slice(6)) : 8;
      if (fault.startsWith("freeze")) {
        ctx.proxies.phone.freeze();
        ctx.proxies.ext.freeze();
      } else if (fault === "phone-cut8") {
        ctx.proxies.phone.cut();
      } else {
        ctx.proxies.ext.cut();
      }
      log(`case 14 run ${run.r}: ${fault}`);
      await sleep(seconds * 1000);
      if (fault.startsWith("freeze")) {
        ctx.proxies.phone.thaw();
        ctx.proxies.ext.thaw();
      } else if (fault === "phone-cut8") {
        ctx.proxies.phone.restore();
      } else {
        ctx.proxies.ext.restore();
      }
      const restoredAt = now();
      // the screen as the person sees it, every 50 ms: the first moment it says Live and takes touches, then whether it ever dims again
      const trace: { t: number; live: boolean; dim: string | null; touches: boolean; phase: string | null }[] = [];
      let liveAt: number | undefined;
      let dimmedAfter = 0;
      const sampler = setInterval(() => {
        const screen = screenOf(ctx, runId);
        trace.push({ t: since(restoredAt), ...screen });
        if (liveAt === undefined && screen.live) {
          liveAt = since(restoredAt);
        } else if (liveAt !== undefined && (screen.dim !== null || !screen.live)) {
          dimmedAfter += 1;
        }
      }, 50);
      try {
        await until("the screen says Live", () => liveAt !== undefined, 20_000, 25).catch(() => undefined);
        run.numbers[`${fault}: liveAfterMs`] = liveAt ?? null;
        // within 3 s where the phone's own connection survived (the extension's link cut, a short freeze); a link the phone had to make again (a long freeze, its own link cut) is the
        // phone's reconnect, bounded here at 5 s and 12 s, and the picture is never dimmed under a Live pill that is not there
        const bound = BOUND_MS[fault] ?? 12_000;
        run.check(`${fault}: the screen says Live and takes touches within ${bound / 1000} s of the link's return`, liveAt !== undefined && liveAt <= bound, liveAt ?? "never");
        if (liveAt !== undefined) {
          // every tap the person makes after the screen says Live lands, one after the other, and the picture is never dimmed again meanwhile
          const taps = await tapAndCount(ctx, page, runId, handle, 5);
          run.check(`${fault}: 5 of 5 taps made after Live land`, taps.landed === 5, taps);
          await sleep(4_000);
          run.check(`${fault}: no dim or lost Live for 4 s after Live`, dimmedAfter === 0, { samples: dimmedAfter });
        }
      } finally {
        clearInterval(sampler);
      }
      if (run.failures.length > before) {
        run.numbers[`${fault}: trace`] = trace.filter((each, i) => i === 0 || `${each.live}${each.dim}${each.touches}${each.phase}` !== `${trace[i - 1]?.live}${trace[i - 1]?.dim}${trace[i - 1]?.touches}${trace[i - 1]?.phase}`).slice(0, 60);
      }
    } finally {
      ctx.proxies.phone.thaw();
      ctx.proxies.ext.thaw();
      ctx.proxies.phone.restore();
      ctx.proxies.ext.restore();
      await cleanUp(ctx, runId, handles);
    }
  }
}

// ---- case 15: Watch while the task is inside a slow page open -------------------------------------------------------------------------------------

/** How long the slow page's server takes to answer; the task's `open` of it is in Chrome's hands that long (and a little more while the page settles). */
const SLOW_MS = Number(process.env.RIG_SLOW_MS ?? 24_000);

/**
 * A driven task whose second command opens a page that is slow to answer, in a new tab (`new`: Chrome has no picture of a tab whose page has not committed, so the
 * view is offered at once and the picture is the page's when it commits) or in the tab it has (`nav`: the page it was on stays in front). Returns once that request has
 * reached the site, so the task is inside the open.
 */
async function startSlow(ctx: Ctx, page: string, variant: "new" | "nav"): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const runId = await ctx.phone.say(`RIG driveslow${variant === "nav" ? "nav" : ""} ${ctx.site.url(page)} ${ctx.site.slowUrl(`${page}s`, SLOW_MS)}`);
    const asked = await until(`the slow page ${page}s asked for`, () => ctx.site.slowAsked.get(`${page}s`), 40_000, 50).catch(() => undefined);
    if (asked !== undefined) {
      return runId;
    }
    log(`slow task ${runId.slice(0, 6)} never reached its slow page (attempt ${attempt})`);
    if (attempt >= 4) {
      throw new Error(`the slow page ${page}s was asked for: not after ${attempt} starts`);
    }
    ctx.phone.stop(runId);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
    await sleep(1500);
  }
}

async function case15(run: Run): Promise<void> {
  for (const variant of ["new", "nav"] as const) {
    await slowOpen(run, variant);
  }
}

async function slowOpen(run: Run, variant: "new" | "nav"): Promise<void> {
  const { ctx } = run;
  const page = label(15, run.r, variant === "new" ? 0 : 1);
  const runId = await startSlow(ctx, page, variant);
  const handles: ViewHandle[] = [];
  const name = (text: string): string => `${variant}: ${text}`;
  try {
    const asked = ctx.site.slowAsked.get(`${page}s`) ?? now();
    const insideAtWatch = now() - asked;
    run.numbers[name("watchedAfterSlowAskedMs")] = insideAtWatch;
    // the person taps Watch while the task is inside the open
    const t0 = now();
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    let offeredAt: number | undefined;
    let liveAt: number | undefined;
    const sampler = setInterval(() => {
      const screen = screenOf(ctx, runId);
      if (offeredAt === undefined && (screen.phase === "connecting" || screen.phase === "live")) {
        offeredAt = since(t0);
      }
      if (liveAt === undefined && screen.live) {
        liveAt = since(t0);
      }
    }, 50);
    try {
      await until("the screen says Live", () => liveAt !== undefined, variant === "nav" ? 12_000 : SLOW_MS + 20_000, 25).catch(() => undefined);
    } finally {
      clearInterval(sampler);
    }
    run.numbers[name("offeredAfterMs")] = offeredAt ?? null;
    run.numbers[name("liveAfterMs")] = liveAt ?? null;
    run.check(name("the task was still inside its slow open when Watch was pressed"), insideAtWatch < SLOW_MS - 3_000, insideAtWatch);
    run.check(name("the view is offered within 3 s while the task is inside its slow open"), offeredAt !== undefined && offeredAt <= 3_000, offeredAt ?? "never");
    run.check(name("the view was never refused chrome_offline"), !ctx.phone.viewEvents.some((event) => event.run === runId && JSON.stringify(event).includes("chrome_offline")));
    if (variant === "nav") {
      // the page the task was on stays in front: its picture is live within 3 s while the open runs
      run.check(name("Watch says Live within 3 s while the task is inside its slow open"), liveAt !== undefined && liveAt <= 3_000, liveAt ?? "never");
    } else {
      // Chrome has no picture of a tab whose page has not committed: the picture is the page's, within 3 s of its commit
      const answered = await until("the slow page answered", () => ctx.site.slowAnswered.get(`${page}s`), SLOW_MS + 30_000, 50);
      await until("the screen says Live", () => liveAt !== undefined || screenOf(ctx, runId).live, 10_000, 25).catch(() => undefined);
      const after = (liveAt === undefined ? now() : t0 + liveAt) - answered;
      run.numbers[name("liveAfterCommitMs")] = liveAt === undefined ? null : after;
      run.check(name("the screen says Live within 3 s of the page's commit"), liveAt !== undefined && after <= 3_000, liveAt === undefined ? "never" : after);
    }
    await until("the slow page loaded", () => ctx.site.target(`${page}s`), SLOW_MS + 30_000, 100);
    const again = await take(ctx, runId, handle, 8_000);
    run.check(name("Take control is given once the open has ended"), again !== undefined, again ?? "never");
    if (again !== undefined) {
      const taps = await tapAndCount(ctx, `${page}s`, runId, handle, 3);
      run.check(name("3 of 3 taps land on the page the task opened"), taps.landed === 3, taps);
    }
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 16: a build swapped under a task is waited for ------------------------------------------------------------------------------------------

/** How many minutes the task is held across a new build on disk before it is ended and the reload is looked for (the worker looks once a minute). */
const DEFER_MIN = Number(process.env.RIG_DEFER_MIN ?? 3);

async function case16(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(16, run.r);
  const runId = await startDriven(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    await ctx.browser.workerEval("globalThis.__rigMarker = 16");
    // another build lands on disk, as ext-autoupdate writes it: the folder is complete and `build.json` is written last
    const file = join(ctx.browser.extensionDir, "build.json");
    const built = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const fresh = { ...built, id: "f".repeat(24) };
    writeFileSync(file, `${JSON.stringify(fresh, null, 2)}\n`);
    const swappedAt = now();
    log(`case 16 run ${run.r}: new build written, the task holds its window for ${DEFER_MIN} min`);
    const alive = async (): Promise<boolean> => (await ctx.browser.workerEval("globalThis.__rigMarker === 16").catch(() => false)) === true;
    let reloadedAt: number | undefined;
    while (since(swappedAt) < DEFER_MIN * 60_000) {
      await sleep(5_000);
      if (reloadedAt === undefined && !(await alive())) {
        reloadedAt = since(swappedAt);
      }
    }
    run.numbers.reloadedWhileHoldingMs = reloadedAt ?? null;
    run.check(`the worker is not reloaded for ${DEFER_MIN} min while the task holds its window`, reloadedAt === undefined, reloadedAt);
    const consoleText = ctx.browser.consoleFile === undefined ? "" : readFileSync(ctx.browser.consoleFile, "utf8");
    run.numbers.deferredLines = (consoleText.match(/selfReload.{0,8}deferred/g) ?? []).length;
    run.check("the worker said it deferred the reload", Number(run.numbers.deferredLines) >= 1, run.numbers.deferredLines);
    const state = ctx.phone.stateOf(runId);
    run.check("the task is still running and its view is live", state !== undefined && screenOf(ctx, runId).live, screenOf(ctx, runId));
    const taps = await take(ctx, runId, handle, 8_000).then((given) => (given === undefined ? undefined : tapAndCount(ctx, page, runId, handle, 2)));
    run.check("Take control works across the new build and 2 of 2 taps land", taps !== undefined && taps.landed === 2, taps ?? "never");
  } finally {
    await cleanUp(ctx, runId, handles);
  }
  // the task is over and no window is held: the next look at the build on disk reloads the worker (a look each minute)
  const letGoAt = now();
  log(`case 16 run ${run.r}: the task is over; Sylo windows left: ${(await ctx.browser.syloWindows()).length}`);
  const waitS = Number(process.env.RIG_RELOAD_WAIT_S ?? 150);
  const gone = await until("the worker reloaded once the task let go", async () => ((await ctx.browser.workerEval("globalThis.__rigMarker === 16").catch(() => false)) === true ? undefined : true), waitS * 1000, 3_000).catch(() => undefined);
  run.numbers.reloadedAfterLetGoMs = gone === undefined ? null : since(letGoAt);
  run.check(`the worker reloads within ${waitS} s of the task letting go of its window`, gone !== undefined, run.numbers.reloadedAfterLetGoMs);
}

// ---- case 17: the tabs of the task's window, listed to the phone and chosen from it --------------------------------------------------------------

/** What the phone's view lists of the window's tabs, as (title, current) in order. */
const tabsOf = (ctx: Ctx, runId: string): { id: string; title: string; current: boolean }[] =>
  (ctx.phone.stateOf(runId)?.tabs ?? []).map((tab) => ({ id: tab.id, title: tab.title, current: tab.current }));

async function case17(run: Run): Promise<void> {
  const { ctx } = run;
  const [a, b] = [label(17, run.r, 0), label(17, run.r, 1)];
  const runId = await ctx.phone.say(`RIG drivetabs ${ctx.site.url(a)} ${ctx.site.url(b)}`);
  const handles: ViewHandle[] = [];
  try {
    await until("both pages loaded in Chrome", () => (ctx.site.target(a) !== undefined && ctx.site.target(b) !== undefined ? true : undefined), 40_000, 100);
    const handle = ctx.phone.watch(runId);
    handles.push(handle);
    await firstShot(ctx, runId);
    const t0 = now();
    const listed = await until("two tabs listed", () => (tabsOf(ctx, runId).length === 2 ? tabsOf(ctx, runId) : undefined), 15_000, 50).catch(() => undefined);
    run.numbers.tabsListedMs = listed === undefined ? null : since(t0);
    run.check("the phone is told the window has exactly the task's two tabs, each by its page's title", listed !== undefined && listed[0]?.title.includes(a) === true && listed[1]?.title.includes(b) === true, listed ?? tabsOf(ctx, runId));
    run.check("the second is the one in front, and the picture is of it", listed?.[1]?.current === true && listed[0]?.current === false, listed);
    // none of the person's own tabs: the list holds only tabs of the task's pages
    run.check("no tab of the person's own is listed", (ctx.phone.stateOf(runId)?.tabs ?? []).every((tab) => tab.host === "shop.example.com"), ctx.phone.stateOf(runId)?.tabs);
    // watching: the choice waits for the person's hands, then is made
    const first = listed?.[0]?.id;
    if (first === undefined) {
      return;
    }
    const chosenAt = now();
    handle.chooseTab(first);
    run.check("a choice made while only watching sends nothing: the tab in front is still the second", tabsOf(ctx, runId)[1]?.current === true, tabsOf(ctx, runId));
    const given = await take(ctx, runId, handle);
    run.check("control is given", given !== undefined, given);
    const moved = await until("the first tab in front", () => (tabsOf(ctx, runId)[0]?.current === true ? true : undefined), 10_000, 50).catch(() => undefined);
    run.numbers.chooseToFrontMs = moved === undefined ? null : since(chosenAt);
    run.check("the tab chosen while watching is in front once the browser is the person's", moved !== undefined, tabsOf(ctx, runId));
    const onA = await tapAndCount(ctx, a, runId, handle, 3);
    run.check("3 of 3 taps land on the first tab's page", onA.landed === 3, onA);
    // holding: the choice is made at once
    const second = tabsOf(ctx, runId)[1]?.id;
    if (second !== undefined) {
      const at = now();
      handle.chooseTab(second);
      const back = await until("the second tab in front", () => (tabsOf(ctx, runId)[1]?.current === true ? true : undefined), 10_000, 50).catch(() => undefined);
      run.numbers.holdingChooseMs = back === undefined ? null : since(at);
      run.check("a tab chosen while holding comes to the front", back !== undefined, tabsOf(ctx, runId));
      const onB = await tapAndCount(ctx, b, runId, handle, 3);
      run.check("3 of 3 taps land on the second tab's page", onB.landed === 3, onB);
    }
  } finally {
    await cleanUp(ctx, runId, handles);
  }
}

// ---- case 18: every tap is answered, landed or why not, within 2 s -----------------------------------------------------------------------------------

/** How long after a tap the phone has to show what became of it: the answer, or the screen no longer taking touches. */
const ACCOUNTED_MS = 2_000;

/**
 * One tap on the page's button, and what the phone shows of it: the extension's answer (`state.input` advances), or a screen that stops taking touches (a dim, a lost link).
 * `account` is how the phone accounted for it and `ms` how long that took; the page's own log says whether the tap really reached it.
 */
async function tapAccounted(ctx: Ctx, page: string, runId: string, handle: ViewHandle): Promise<{ account: string; ms: number | null; reached: boolean; result: string | null }> {
  const target = ctx.site.target(page);
  const before = ctx.site.tapsOf(page).length;
  const seen = ctx.phone.stateOf(runId)?.input?.n ?? 0;
  const t0 = now();
  if (target === undefined) {
    return { account: "no layout", ms: null, reached: false, result: null };
  }
  ctx.phone.tap(handle, target.x, target.y);
  let account = "none";
  let ms: number | null = null;
  let result: string | null = null;
  const done = await until(
    "the phone accounts for the tap",
    () => {
      const state = ctx.phone.stateOf(runId);
      if (state?.input !== undefined && state.input.n > seen) {
        result = state.input.result;
        account = `answer ${state.input.result}`;
        return true;
      }
      if (state !== undefined && !takesTouches(state as never, undefined)) {
        account = `screen: ${screenOf(ctx, runId).dim ?? "no touches"}`;
        return true;
      }
      return undefined;
    },
    ACCOUNTED_MS + 300,
    25,
  ).catch(() => undefined);
  ms = done === undefined ? null : since(t0);
  // (the page's log is read after a moment more: a tap that landed is logged at once, one that did not never is)
  await sleep(400);
  const reached = ctx.site.tapsOf(page).slice(before).some((tap) => tap.target === "go");
  return { account, ms, reached, result };
}

const FAULTS18 = ["none", "ext-cut", "freeze"] as const;

async function case18(run: Run): Promise<void> {
  const { ctx } = run;
  const wanted = (process.env.RIG_FAULTS18 ?? FAULTS18.join(",")).split(",").map((each) => each.trim()).filter((each) => each !== "");
  for (const [k, fault] of wanted.entries()) {
    const page = label(18, run.r, k);
    const runId = await startWaiting(ctx, page);
    const handles: ViewHandle[] = [];
    try {
      const handle = ctx.phone.watch(runId);
      handles.push(handle);
      await firstShot(ctx, runId);
      const given = await take(ctx, runId, handle);
      if (!run.check(`${fault}: control is given`, given !== undefined, given)) {
        continue;
      }
      await sleep(300);
      // healthy: every tap is answered "landed" within 2 s, and is on the page
      const healthy: unknown[] = [];
      for (let i = 0; i < 3; i += 1) {
        healthy.push(await tapAccounted(ctx, page, runId, handle));
        await sleep(150);
      }
      run.check(
        `${fault}: 3 of 3 taps on a healthy link are answered landed within ${ACCOUNTED_MS / 1000} s, and are on the page`,
        (healthy as { account: string; ms: number | null; reached: boolean }[]).every((each) => each.account === "answer landed" && each.ms !== null && each.ms <= ACCOUNTED_MS && each.reached),
        healthy,
      );
      if (fault === "none") {
        continue;
      }
      // the fault: taps made as it begins, one a second, are each accounted for within 2 s; one the phone says landed did reach the page, one it says did not, did not
      if (fault === "ext-cut") {
        ctx.proxies.ext.cut();
      } else {
        ctx.proxies.phone.freeze();
        ctx.proxies.ext.freeze();
      }
      const faulty: { account: string; ms: number | null; reached: boolean; result: string | null }[] = [];
      try {
        for (let i = 0; i < 4; i += 1) {
          await sleep(i === 0 ? 300 : 800);
          faulty.push(await tapAccounted(ctx, page, runId, handle));
        }
      } finally {
        ctx.proxies.ext.restore();
        ctx.proxies.phone.thaw();
        ctx.proxies.ext.thaw();
      }
      run.numbers[`${fault}: taps in the fault`] = faulty;
      run.check(`${fault}: every tap made in the fault is accounted for within ${ACCOUNTED_MS / 1000} s`, faulty.every((each) => each.ms !== null && each.ms <= ACCOUNTED_MS), faulty);
      run.check(`${fault}: no tap the phone says landed missed the page, and none it says did not land reached it`, faulty.every((each) => (each.result === "landed") === each.reached || each.result === null), faulty);
      // after the link is back: the next taps are answered landed
      const back = await until("the screen takes touches again", () => (takesTouches(ctx.phone.stateOf(runId) as never, undefined) ? true : undefined), 20_000, 50).catch(() => undefined);
      run.check(`${fault}: the screen takes touches again after the fault`, back !== undefined, back ?? "never");
      if (back !== undefined) {
        await sleep(300);
        const after = await tapAccounted(ctx, page, runId, handle);
        run.check(`${fault}: a tap after the fault is answered landed within ${ACCOUNTED_MS / 1000} s`, after.account === "answer landed" && after.reached, after);
      }
    } finally {
      ctx.proxies.phone.thaw();
      ctx.proxies.ext.thaw();
      ctx.proxies.phone.restore();
      ctx.proxies.ext.restore();
      await cleanUp(ctx, runId, handles);
    }
  }
}

// ---- cases 27 to 29: the lost tab --------------------------------------------------------------------------------------------------------------
// A task waits on the person and goes quiet in the person's own Chrome. Its tab is Sylo's for as long as the task waits: not reaped by the idle sweeps, with the link up or
// down however long. The tab closed by hand is another matter (case 29): Watch again opens the task's page once more. Each case records its steps (timestamps, Chrome's own
// tab list, the extension's box.chrome lines, the edge's view lines, what the phone got) in steps.json and timeline.txt.

/** The extension's idle limit for this run (`RIG_IDLE_CLOSE_MS`, a rig-only knob read by `buildExtension`), or undefined: the product's own 20 minutes. */
const IDLE_CLOSE_MS = process.env.RIG_IDLE_CLOSE_MS === undefined ? undefined : Number(process.env.RIG_IDLE_CLOSE_MS);

interface Step27 { readonly step: string; readonly at: string; readonly taskTab: boolean; readonly syloWindows: { windowId: number; pages: string[] }[]; readonly pages: string[]; readonly chromeLines: string[]; readonly edgeLines: string[]; readonly phone?: unknown }

/** Case 27: quiet past the idle limit with the link up, then the extension's link cut 60 s. The tab stays Sylo's, Watch again is live, Take control and a tap land. */
async function case27(run: Run): Promise<void> {
  return lostTab(run, 60_000);
}

/** Case 28: the same with the extension's link down 210 s, which is three idle sweeps. Needs `--set RIG_IDLE_CLOSE_MS=60000`: with the product's 20 minutes the sweeps would not reach the tab. */
async function case28(run: Run): Promise<void> {
  run.check("28. the rig was started with a short idle limit (--set RIG_IDLE_CLOSE_MS=60000)", IDLE_CLOSE_MS !== undefined && IDLE_CLOSE_MS <= 60_000, IDLE_CLOSE_MS ?? null);
  return lostTab(run, 210_000);
}

/** The recorder of a lost-tab case: a step is a look at Chrome's tab list, the extension's lines and the edge's lines since the last one. */
function recorder(run: Run): { readonly snap: (step: string, page: string, phone?: unknown) => Promise<Step27>; readonly save: () => void } {
  const { ctx } = run;
  const steps: Step27[] = [];
  const t0 = now();
  let stepFrom = t0;
  let edgeFrom = ctx.edge.logSize();
  const snap = async (step: string, page: string, phone?: unknown): Promise<Step27> => {
    const targets = (await ctx.browser.chrome.cdp.targets()).filter((each) => each.type === "page");
    const chromeLines = extensionEvents(ctx.browser.consoleFile, stepFrom)
      .filter((each) => String(each.event.event ?? "").startsWith("box.chrome") || /window|ask|link|connection|view|tab/i.test(String(each.event.event ?? "")))
      .filter((each) => !["box.call"].includes(String(each.event.event)))
      .map((each) => `${new Date(each.at).toISOString().slice(11, 23)} ${JSON.stringify(each.event)}`);
    const edgeLines = ctx.edge.logSince(edgeFrom).split("\n").filter((line) => /box\.(view|task|link|chrome)|window|asking|view_open|orphans/.test(line)).map((line) => line.slice(0, 400));
    const entry: Step27 = { step, at: `${new Date().toISOString().slice(11, 23)} (+${since(t0)} ms)`, taskTab: (await tabOf(ctx, page)) !== undefined, syloWindows: await ctx.browser.syloWindows(), pages: targets.map((each) => each.url.replace(/^https?:\/\/[^/]+/, "").slice(0, 80)), chromeLines, edgeLines, ...(phone === undefined ? {} : { phone }) };
    steps.push(entry);
    run.save("steps.json", JSON.stringify(steps, null, 1));
    log(`case ${run.n} ${step}: task tab ${entry.taskTab ? "EXISTS" : "GONE"}; windows ${entry.syloWindows.length}; guard lines ${chromeLines.filter((l) => /guard|windows|debugger/.test(l)).length}`);
    stepFrom = now();
    edgeFrom = ctx.edge.logSize();
    return entry;
  };
  const save = (): void =>
    run.save("timeline.txt", steps.map((s) => `## ${s.step} @ ${s.at}\ntask tab: ${s.taskTab ? "EXISTS" : "GONE"}\nsylo windows: ${JSON.stringify(s.syloWindows.map((w) => w.pages.length))}\nchrome pages: ${JSON.stringify(s.pages)}\nphone: ${JSON.stringify(s.phone ?? null)}\nextension lines:\n${s.chromeLines.join("\n")}\nedge lines:\n${s.edgeLines.join("\n")}\n`).join("\n"));
  return { snap, save };
}

/** Watch (again): the picture or the end the phone gets, within 30 s. */
async function watchOnce(run: Run, runId: string, name: string): Promise<{ handle: ViewHandle; got: { result: string } & Record<string, unknown> }> {
  const { ctx } = run;
  ctx.phone.forgetPictures(runId);
  const from = now();
  const handle = ctx.phone.watch(runId);
  const outcome = await until(`${name}: a picture or an end`, () => {
    const picture = ctx.phone.pictures.get(runId)?.first;
    const state = ctx.phone.stateOf(runId);
    const ended = ctx.phone.viewEvents.filter((event) => event.t >= from && (event.kind === "view_end" || event.kind === "view:refused"));
    if (picture !== undefined) {
      return { result: "picture", ms: picture.t - from };
    }
    if (ended.length > 0 || state?.endedBecause !== undefined) {
      return { result: "ended", ms: now() - from, endedBecause: state?.endedBecause ?? null, code: state?.code ?? null };
    }
    return undefined;
  }, 30_000, 25).catch(() => ({ result: "nothing within 30 s" as const }));
  const state = ctx.phone.stateOf(runId);
  const got = { result: "", ...(outcome as object), phase: state?.phase ?? null, endedBecause: state?.endedBecause ?? null, code: state?.code ?? null, events: ctx.phone.viewEvents.filter((event) => event.t >= from).map((event) => `+${event.t - from} ${event.kind}${event.reason !== undefined ? ` ${event.reason}` : ""}${event.code !== undefined ? ` ${event.code}` : ""}`) } as { result: string } & Record<string, unknown>;
  run.numbers[`watch_${name}`] = got;
  return { handle, got };
}

/** Take control of a view that has its picture and tap the page's Go button once: whether control was given and the tap landed. */
async function takeAndTap(run: Run, runId: string, page: string, handle: ViewHandle, name: string): Promise<void> {
  const { ctx } = run;
  const given = await take(ctx, runId, handle);
  const taps = given === undefined ? { landed: 0, sent: 0, taps: [] } : await tapAndCount(ctx, page, runId, handle, 1);
  run.numbers[`${name}_take`] = { given, taps };
  run.check(`${name}. Take control is given`, given !== undefined, given);
  run.check(`${name}. one tap of one lands`, taps.landed === 1, taps);
  try {
    ctx.phone.handBack(runId);
  } catch {
    // nothing held
  }
}

async function lostTab(run: Run, cutMs: number): Promise<void> {
  const { ctx } = run;
  const { snap, save } = recorder(run);
  const startedAt = now();
  const page = label(run.n, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    await until("the run is waiting", () => (ctx.phone.tasks.get(runId)?.state === "waiting" ? true : undefined), 30_000, 100).catch(() => undefined);
    run.check("a. the task is waiting on the person", ctx.phone.tasks.get(runId)?.state === "waiting", ctx.phone.tasks.get(runId)?.state);
    await snap("a0 started waiting", page, { state: ctx.phone.tasks.get(runId)?.state });
    const first = await watchOnce(run, runId, "a_first_watch");
    handles.push(first.handle);
    run.check("a. a first picture", first.got.result === "picture", first.got);
    await sleep(1500);
    first.handle.release();
    await sleep(1000);
    await snap("a1 watched once, view closed", page, first.got);

    // b. quiet well past the idle limit (the short one of this run if the rig set it, else 150 s), a look every 30 s
    for (const k of [1, 2, 3, 4, 5]) {
      await sleep(30_000);
      await snap(`b${k} quiet ${k * 30} s`, page, { state: ctx.phone.tasks.get(runId)?.state, ended: ctx.phone.tasks.get(runId)?.ended });
    }
    run.check("b. the tab is Sylo's after the quiet", (await tabOf(ctx, page)) !== undefined);
    // c. Watch again, Take control, one tap
    const c = await watchOnce(run, runId, "c_watch_again_after_quiet");
    handles.push(c.handle);
    run.check("c. Watch again gives a picture", c.got.result === "picture", c.got);
    await sleep(1500);
    if (c.got.result === "picture") {
      await takeAndTap(run, runId, page, c.handle, "c");
    }
    c.handle.release();
    await sleep(1000);
    await snap("c watched again after the quiet, took control, one tap", page, c.got);

    // d. the extension's link cut, a look every 30 s, restored, a minute more, then Watch again
    ctx.proxies.ext.cut();
    log(`case ${run.n} d: the extension's link is cut for ${cutMs / 1000} s`);
    await snap("d1 link cut (instant)", page);
    for (let waited = 0; waited < cutMs; waited += 30_000) {
      await sleep(Math.min(30_000, cutMs - waited));
      await snap(`d2 link down ${Math.min(waited + 30_000, cutMs) / 1000} s`, page);
    }
    ctx.proxies.ext.restore();
    log(`case ${run.n} d: the extension's link is back`);
    for (const k of [1, 2]) {
      await sleep(30_000);
      await snap(`d3 link back +${k * 30} s`, page);
    }
    run.check("d. the tab is Sylo's after the outage", (await tabOf(ctx, page)) !== undefined);
    const d = await watchOnce(run, runId, "d_watch_again_after_link_outage");
    handles.push(d.handle);
    run.check("d. Watch again gives a picture", d.got.result === "picture", d.got);
    await sleep(1500);
    if (d.got.result === "picture") {
      await takeAndTap(run, runId, page, d.handle, "d");
    }
    await snap("d4 watched again after the outage, took control, one tap", page, d.got);
    d.handle.release();
    await sleep(1000);
    // nothing of the idle close or the let-go of a person's tab was said by the extension in the whole run
    const guards = extensionEvents(ctx.browser.consoleFile, startedAt).filter((each) => ["idle_close", "kept_person_tab"].includes(String((each.event as { guard?: unknown }).guard ?? ""))).map((each) => JSON.stringify(each.event));
    run.check("e. no idle_close and no kept_person_tab line from the extension", guards.length === 0, guards);
  } finally {
    ctx.proxies.ext.restore();
    save();
    await cleanUp(ctx, runId, handles);
  }
}

/**
 * Case 29, which passes only once the edge reopens the task's page (PR B of the lost-tab work, "Watch again on a gone tab reopens the task's page"): a waiting task's tab is closed by
 * hand through CDP, then Watch again must give a live picture of the task's page in a new window, and Take control plus one tap must land on it.
 */
async function case29(run: Run): Promise<void> {
  const { ctx } = run;
  const { snap, save } = recorder(run);
  const page = label(29, run.r);
  const runId = await startWaiting(ctx, page);
  const handles: ViewHandle[] = [];
  try {
    await until("the run is waiting", () => (ctx.phone.tasks.get(runId)?.state === "waiting" ? true : undefined), 30_000, 100).catch(() => undefined);
    run.check("a. the task is waiting on the person", ctx.phone.tasks.get(runId)?.state === "waiting", ctx.phone.tasks.get(runId)?.state);
    const first = await watchOnce(run, runId, "a_first_watch");
    handles.push(first.handle);
    run.check("a. a first picture", first.got.result === "picture", first.got);
    await sleep(1500);
    first.handle.release();
    await sleep(1000);
    const tab = await tabOf(ctx, page);
    run.check("b. the task's tab exists to close by hand", tab !== undefined);
    if (tab === undefined) {
      return;
    }
    await ctx.browser.chrome.cdp.closeTab(tab);
    log("case 29 b: the task's tab closed by hand");
    await sleep(1500);
    await snap("b0 tab closed by hand", page);
    const again = await watchOnce(run, runId, "c_watch_again_after_hand_close");
    handles.push(again.handle);
    run.check("c. Watch again gives a picture, not a refusal or an end", again.got.result === "picture", again.got);
    await sleep(1500);
    const reopened = await until("the task's page open again in Chrome", () => tabOf(ctx, page), 10_000, 250).catch(() => undefined);
    run.check("c. the task's page is open again, in a tab that is not the closed one", reopened !== undefined && reopened !== tab, reopened ?? null);
    run.check("c. a window of Sylo's holds it", (await ctx.browser.syloWindows()).some((each) => each.pages.some((url) => url.includes(`r=${encodeURIComponent(page)}`))));
    await snap("c watched again after the hand close", page, again.got);
    if (again.got.result === "picture") {
      await takeAndTap(run, runId, page, again.handle, "d");
    }
    await snap("d took control, one tap", page);
    again.handle.release();
  } finally {
    save();
    await cleanUp(ctx, runId, handles);
  }
}

/** The colour a page reads as: case 30's pages are blue, green and red fields. */
function dominantColour(p: { r: number; g: number; b: number }): "red" | "green" | "blue" | "other" {
  if (p.r > p.g + 40 && p.r > p.b + 40) {
    return "red";
  }
  if (p.g > p.r + 20 && p.g > p.b + 20) {
    return "green";
  }
  return p.b > p.r + 40 ? "blue" : "other";
}

// ---- case 30: three browser tasks started by one message in one chat -------------------------------------------------------------------------
//   A. the tasks: three windows in the person's Chrome, three pages each alive at once, each task started well inside the time the last took.
//   B. the app as built, one screen: it streams one task at a time (the lease); watched in turn each task's own page comes (blue, green, red, all different frames).
//      Take control of the first while the other two go on; taking a second while the first is held; hand back, then take the second.
//   C. three screens of the account at once (phone, desktop app, web), one per task: all three stream at once, each its own page, taking one leaves the others streaming.
//   D. holding one window never blocks taking another's: screens 2 and 3 take tasks 2 and 3 while task 1 is held; all three held, each tap on its own page; a fourth screen takes task 1 and screen 1 is told control moved.
const hashOf = (jpeg: Uint8Array): string => createHash("sha256").update(jpeg).digest("hex").slice(0, 12);

async function case30(run: Run): Promise<void> {
  const { ctx } = run;
  const pages = [label(30, run.r, 0), label(30, run.r, 1), label(30, run.r, 2)];
  const handles: ViewHandle[] = [];
  const viewers: Viewer[] = [];
  const runIds: string[] = [];
  const t0 = now();
  const layoutsOf = (page: string, from: number): number => ctx.site.layouts.filter((layout) => layout.page === page && layout.at >= from).length;
  const colourOf = async (shot: Shot): Promise<string> => dominantColour(await pixelsOf(ctx.browser.chrome.cdp, ctx.browser.helper, shot.jpeg));
  try {
    // ---- A: one message, three tasks
    const before = ctx.phone.runIds.length;
    await ctx.phone.say(`RIG drive3 ${pages.map((page) => ctx.site.url(page)).join(" ")}`);
    await until("three runs", () => (ctx.phone.runIds.length >= before + 3 ? true : undefined), 90_000, 100);
    runIds.push(...ctx.phone.runIds.slice(before, before + 3));
    const loadedMs: number[] = [];
    for (const page of pages) {
      await until(`the page ${page} loaded in Chrome`, () => ctx.site.target(page), 60_000, 100);
      loadedMs.push(since(t0));
    }
    run.numbers.pagesLoadedMs = loadedMs;
    run.check("3 distinct tasks started by one message", new Set(runIds).size === 3, runIds.map((id) => id.slice(0, 6)));
    const windows = await ctx.browser.syloWindows();
    run.check("Chrome has three Sylo windows, one each", windows.length === 3, windows.map((win) => win.pages));
    const from = now();
    await sleep(5000);
    const alive = pages.map((page) => layoutsOf(page, from));
    run.numbers.pageLayoutsIn5s = alive;
    run.check("all three pages are alive at once (each posted its layout at least 3 times in 5 s)", alive.every((n) => n >= 3), alive);

    // ---- B: the app as built, one screen
    ctx.phone.forgetPictures(runIds[0] as string);
    const together = runIds.map((id) => {
      ctx.phone.forgetPictures(id);
      return ctx.phone.watch(id);
    });
    handles.push(...together);
    await sleep(8000);
    const streamed = runIds.map((id) => ctx.phone.pictures.get(id)?.count ?? 0);
    run.numbers.picturesIn8sWithThreeOpenOnOneScreen = streamed;
    run.check("one screen with three views open streams one of them (the lease)", streamed.filter((n) => n > 0).length === 1, streamed);
    for (const handle of together) {
      handle.release();
    }
    await sleep(1500);
    const seen: { colour: string; hash: string }[] = [];
    for (const [k, id] of runIds.entries()) {
      ctx.phone.forgetPictures(id);
      const handle = ctx.phone.watch(id);
      const shot = await firstShot(ctx, id, 30_000);
      if (shot === undefined) {
        run.check(`watched alone, task ${k} gets a first picture`, false);
      } else {
        run.save(`screen-${k}.jpg`, shot.jpeg);
        seen.push({ colour: await colourOf(shot), hash: hashOf(shot.jpeg) });
      }
      handle.release();
      await sleep(1200);
    }
    run.numbers.watchedInTurn = seen;
    run.check("watched in turn, each task shows its own page (blue, green, red)", seen.map((one) => one.colour).join() === "blue,green,red", seen.map((one) => one.colour));
    run.check("the three frames are three different pictures", new Set(seen.map((one) => one.hash)).size === 3, seen.map((one) => one.hash));

    // take the first while the other two go on
    const a = runIds[0] as string;
    const handleA = ctx.phone.watch(a);
    handles.push(handleA);
    await firstShot(ctx, a, 30_000);
    const givenA = await take(ctx, a, handleA);
    run.check("take control of task 1 is given", givenA !== undefined, givenA);
    const tapsBefore = pages.map((page) => ctx.site.tapsOf(page).length);
    const tapsA = await tapAndCount(ctx, pages[0] as string, a, handleA, 3);
    run.check("3 of 3 taps land on task 1's page", tapsA.landed === 3, tapsA.landed);
    const heldFrom = now();
    await sleep(5000);
    const whileHeld = pages.map((page) => layoutsOf(page, heldFrom));
    run.numbers.pageLayoutsIn5sWhileTask1Held = whileHeld;
    run.check("tasks 2 and 3 go on while task 1 is held (their pages alive, not ended, not held)", (whileHeld[1] ?? 0) >= 3 && (whileHeld[2] ?? 0) >= 3 && runIds.slice(1).every((id) => ctx.phone.tasks.get(id)?.ended === undefined && ctx.phone.stateOf(id)?.holdsControl !== true), whileHeld);
    const tapsAfter = pages.map((page) => ctx.site.tapsOf(page).length);
    run.check("no tap reached task 2's or task 3's page", tapsAfter[1] === tapsBefore[1] && tapsAfter[2] === tapsBefore[2], tapsAfter.map((n, i) => n - (tapsBefore[i] ?? 0)));

    // take the second while the first is still held (the same screen)
    const handleB = ctx.phone.watch(runIds[1] as string);
    handles.push(handleB);
    handleB.take();
    await sleep(3000);
    const holds = runIds.map((id) => ctx.phone.stateOf(id)?.holdsControl === true);
    run.numbers.holdsAfterTakingTask2WhileTask1Held = holds;
    run.check("never two holders at once", holds.filter(Boolean).length <= 1, holds);

    // hand back, then take the second
    for (const id of runIds) {
      ctx.phone.handBack(id);
    }
    await sleep(1500);
    run.check("after hand back nobody holds", runIds.every((id) => ctx.phone.stateOf(id)?.holdsControl !== true));
    const givenB = await take(ctx, runIds[1] as string, handleB);
    run.numbers.takeTask2AfterHandBackMs = givenB ?? null;
    run.check("take control of task 2 is given after task 1 was handed back", givenB !== undefined, givenB);
    if (givenB !== undefined) {
      const tapsB = await tapAndCount(ctx, pages[1] as string, runIds[1] as string, handleB, 3);
      run.check("3 of 3 taps land on task 2's page", tapsB.landed === 3, tapsB.landed);
    }
    ctx.phone.handBack(runIds[1] as string);
    await sleep(1500);
    for (const handle of handles.splice(0)) {
      handle.release();
    }
    await sleep(1500);

    // ---- C: three screens of the account at once, one per task
    const screens: ViewHandle[] = [];
    for (const id of runIds) {
      const viewer = await ctx.phone.viewer();
      viewers.push(viewer);
      screens.push(viewer.watch(id));
    }
    const firsts: (Shot | undefined)[] = [];
    for (const [k, id] of runIds.entries()) {
      firsts.push(await until("a first picture", () => viewers[k]?.pictures.get(id)?.first, 30_000, 25).catch(() => undefined));
    }
    run.check("all three screens got a first picture", firsts.every((shot) => shot !== undefined), firsts.map((shot) => shot !== undefined));
    const together3: { colour: string; hash: string }[] = [];
    for (const [k, shot] of firsts.entries()) {
      if (shot !== undefined) {
        run.save(`together-${k}.jpg`, shot.jpeg);
        together3.push({ colour: await colourOf(shot), hash: hashOf(shot.jpeg) });
      }
    }
    run.numbers.threeScreensFirstPictures = together3;
    run.check("each screen shows its own task's page (blue, green, red) and the frames differ", together3.map((one) => one.colour).join() === "blue,green,red" && new Set(together3.map((one) => one.hash)).size === 3, together3);
    const counts0 = runIds.map((id, k) => viewers[k]?.pictures.get(id)?.count ?? 0);
    await sleep(4000);
    const counts1 = runIds.map((id, k) => viewers[k]?.pictures.get(id)?.count ?? 0);
    const perScreen = counts1.map((n, i) => n - (counts0[i] ?? 0));
    run.numbers.picturesIn4sThreeScreens = perScreen;
    run.check("all three stream at once (each at least 8 pictures in 4 s)", perScreen.every((n) => n >= 8), perScreen);
    // take the first on its screen while the other two screens go on
    const tookAt = now();
    (screens[0] as ViewHandle).take();
    const tookA = await until("screen 1 holds", () => (viewers[0]?.stateOf(a)?.holdsControl === true ? true : undefined), 15_000, 25).then(() => since(tookAt)).catch(() => undefined);
    run.numbers.takeOnScreen1Ms = tookA ?? null;
    run.check("take control on screen 1 is given", tookA !== undefined, tookA);
    const c0 = runIds.map((id, k) => viewers[k]?.pictures.get(id)?.count ?? 0);
    await sleep(4000);
    const c1 = runIds.map((id, k) => viewers[k]?.pictures.get(id)?.count ?? 0);
    const duringHold = c1.map((n, i) => n - (c0[i] ?? 0));
    run.numbers.picturesIn4sScreen1Holding = duringHold;
    run.check("screens 2 and 3 keep streaming while screen 1 holds task 1", (duringHold[1] ?? 0) >= 8 && (duringHold[2] ?? 0) >= 8, duringHold);

    // ---- D: holding one task's window never blocks taking another's (the Chrome holds each window on its own)
    //   screen 2 takes task 2 while screen 1 still holds task 1, then screen 3 takes task 3: all three hold; each tap lands on its own task's page and on no other.
    const heldBy = (): boolean[] => runIds.map((id, k) => viewers[k]?.stateOf(id)?.holdsControl === true);
    const tapsOn = (): number[] => pages.map((page) => ctx.site.tapsOf(page).length);
    for (const k of [1, 2]) {
      const tookAtK = now();
      (screens[k] as ViewHandle).take();
      const tookK = await until(`screen ${k + 1} holds`, () => (viewers[k]?.stateOf(runIds[k] as string)?.holdsControl === true ? true : undefined), 15_000, 25)
        .then(() => since(tookAtK))
        .catch(() => undefined);
      run.numbers[`takeTask${k + 1}WhileOthersHeldMs`] = tookK ?? null;
      run.check(`take control of task ${k + 1} is given while the earlier ones are held`, tookK !== undefined, tookK);
      run.numbers[`holdsAfterTakingTask${k + 1}`] = heldBy();
      run.check(`after the take of task ${k + 1}, tasks 1 to ${k + 1} are all held and the rest are not`, heldBy().every((held, i) => held === i <= k), heldBy());
    }
    await sleep(500);
    const tapsBeforeAll = tapsOn();
    const landedBy: number[] = [];
    for (const k of [0, 1, 2]) {
      const id = runIds[k] as string;
      const result = await tapAndCount(ctx, pages[k] as string, id, screens[k] as ViewHandle, 3, (run2) => viewers[k]?.stateOf(run2));
      landedBy.push(result.landed);
    }
    run.numbers.tapsLandedPerHeldTask = landedBy;
    run.check("3 of 3 taps land on each held task's own page", landedBy.every((n) => n === 3), landedBy);
    const tapsAfterAll = tapsOn();
    run.check(
      "each page heard exactly the 3 taps of its own screen (none crossed to another task)",
      tapsAfterAll.every((n, i) => n - (tapsBeforeAll[i] ?? 0) === 3),
      tapsAfterAll.map((n, i) => n - (tapsBeforeAll[i] ?? 0)),
    );
    run.check("all three are still held after the taps", heldBy().every(Boolean), heldBy());
    // a fourth screen takes task 1 from screen 1: screen 1 is told control moved, tasks 2 and 3 stay held
    const fourth = await ctx.phone.viewer();
    viewers.push(fourth);
    const screen4 = fourth.watch(a);
    await until("a first picture on screen 4", () => fourth.pictures.get(a)?.first, 30_000, 25).catch(() => undefined);
    screen4.take();
    const moved = await until(
      "screen 1 is told control moved",
      () => (viewers[0]?.stateOf(a)?.movedAway === true && fourth.stateOf(a)?.holdsControl === true ? true : undefined),
      15_000,
      25,
    )
      .then(() => true)
      .catch(() => false);
    run.numbers.screen1After4thTook = { holds: viewers[0]?.stateOf(a)?.holdsControl ?? null, movedAway: viewers[0]?.stateOf(a)?.movedAway ?? null, screen4Holds: fourth.stateOf(a)?.holdsControl ?? null, others: heldBy().slice(1) };
    run.check("a fourth screen takes task 1: screen 1 says control moved to another screen and the fourth holds", moved, run.numbers.screen1After4thTook);
    run.check("tasks 2 and 3 are still held after that take", heldBy().slice(1).every(Boolean), heldBy());
    const lastTap = await tapAndCount(ctx, pages[0] as string, a, screen4, 1, (run2) => fourth.stateOf(run2));
    run.check("the fourth screen's tap lands on task 1's page", lastTap.landed === 1, lastTap.landed);
    for (const [k, id] of runIds.entries()) {
      const last = viewers[k]?.pictures.get(id)?.last;
      if (last !== undefined) {
        run.save(`together-last-${k}.jpg`, last.jpeg);
      }
    }
  } finally {
    for (const viewer of viewers) {
      viewer.dispose();
    }
    for (const id of runIds) {
      await cleanUp(ctx, id, handles);
    }
  }
}

// ---- case 31: a reported multi-page task --------------------------------------------------------------------------------------------------------------
// A driven, multi-page task on the rig's org console (an org page, People with an Invite dialog, Licensing with a Cancel button), played by the scripted model: it opens the org
// page, goes to People, opens the Invite dialog, opens Licensing in a second tab, closes the first tab, switches tabs, and then its window is lost (the rig closes it through CDP
// while the model thinks) and the edge reopens the task's page. Ten times over the run the person taps Watch: each must give a picture of the task's current page (told by its field:
// org blue, People green, Licensing red) within 3 s, in the page's own shape, and never end as window_gone. At three of them the person takes control (given within 3 s) and one tap
// lands on the current page. The task tab's page size is read every 500 ms from the first page to the Stop and is one value, 1280x800 at 1. After Stop Chrome's window list is back to baseline.

const APP_COLOUR: Readonly<Record<AppKind, "red" | "green" | "blue">> = { org: "blue", people: "green", licensing: "red" };

interface Moment {
  readonly name: string;
  /** The model's step this moment is timed from (its note `jack:<stage>:...`), and ms after it. */
  readonly stage: number;
  readonly offsetMs: number;
  readonly expect: AppKind;
  readonly take: boolean;
  /** Close the task's window through CDP this long after the stage, before the moment. */
  readonly loseAfterMs?: number;
}

const JACK_MOMENTS: readonly Moment[] = [
  { name: "M1 org page", stage: 1, offsetMs: 300, expect: "org", take: false },
  { name: "M2 People", stage: 3, offsetMs: 300, expect: "people", take: false },
  { name: "M3 Invite dialog open", stage: 5, offsetMs: 300, expect: "people", take: true },
  { name: "M4 Invite dialog open, again", stage: 5, offsetMs: 8_500, expect: "people", take: false },
  { name: "M5 Licensing in a second tab", stage: 7, offsetMs: 300, expect: "licensing", take: false },
  { name: "M6 first tab closed, tabs switched", stage: 12, offsetMs: 300, expect: "licensing", take: true },
  { name: "M7 the window just lost", stage: 13, offsetMs: 2_500, expect: "licensing", take: false, loseAfterMs: 800 },
  { name: "M8 after the edge reopened the page", stage: 14, offsetMs: 300, expect: "licensing", take: false },
  { name: "M9 reopened page, control taken", stage: 15, offsetMs: 300, expect: "licensing", take: true },
  { name: "M10 reopened page, again", stage: 15, offsetMs: 8_500, expect: "licensing", take: false },
];

/** The task's page size, read from Chrome every 500 ms from every tab that shows a page of the run: `innerWidth x innerHeight @ devicePixelRatio`. */
function sizeSampler(ctx: Ctx, page: string): { readonly samples: { t: number; target: string; size: string; age: number }[]; stop(): void } {
  const samples: { t: number; target: string; size: string; age: number }[] = [];
  const firstSeen = new Map<string, number>();
  const t0 = now();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) {
      return;
    }
    busy = true;
    void (async () => {
      const mark = `r=${encodeURIComponent(page)}`;
      for (const target of (await ctx.browser.chrome.cdp.targets()).filter((each) => each.type === "page" && each.url.includes(mark))) {
        const seen = firstSeen.get(target.targetId) ?? now();
        firstSeen.set(target.targetId, seen);
        const size = String(await ctx.browser.chrome.cdp.evalIn(target.targetId, "innerWidth + 'x' + innerHeight + '@' + devicePixelRatio").catch(() => "gone"));
        samples.push({ t: since(t0), target: target.targetId.slice(0, 6), size, age: now() - seen });
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  }, 500);
  return { samples, stop: () => clearInterval(timer) };
}

/** A task started by `RIG jack <org page>`, as `startDriven` does (again when its first command found no tab to open a page in). */
async function startJack(ctx: Ctx, page: string): Promise<{ runId: string; startedAt: number }> {
  for (let attempt = 1; ; attempt += 1) {
    const startedAt = now();
    const runId = await ctx.phone.say(`RIG jack ${ctx.site.appUrl(page, "org")}`);
    const loaded = await until(`the org page ${page} loaded in Chrome`, () => ctx.site.target(page, "pad", "org"), 25_000, 100).catch(() => undefined);
    if (loaded !== undefined) {
      return { runId, startedAt };
    }
    log(`org task ${runId.slice(0, 6)} did not open its page (attempt ${attempt})`);
    if (attempt >= 4) {
      throw new Error(`the org page ${page} loaded in Chrome: not after ${attempt} starts`);
    }
    ctx.phone.stop(runId);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
    await sleep(1500);
  }
}

/** When the scripted model issued its step `stage` (its note `jack:<stage>:`), after `from`. */
const stageAt = async (ctx: Ctx, stage: number, from: number, ms = 90_000): Promise<number> => (await until(`the model's step ${stage}`, () => modelNotes(ctx).find((note) => note.at >= from && note.key.startsWith(`jack:${stage}:`)), ms, 100)).at;

/** Chrome's windows that are not the first ones are closed, page by page, through CDP: the task's window is lost. */
async function loseWindow(ctx: Ctx): Promise<number> {
  const { cdp } = ctx.browser.chrome;
  let closed = 0;
  for (const [windowId, pages] of await cdp.windows()) {
    if (!ctx.browser.baseline.has(windowId)) {
      for (const each of pages) {
        await cdp.closeTab(each.targetId);
        closed += 1;
      }
    }
  }
  return closed;
}

/** What Chrome says of each page of the run now: its url, whether it draws (visibilityState, focus) and its size. For a failing moment's evidence. */
async function tabsDiag(ctx: Ctx, page: string): Promise<unknown> {
  const mark = `r=${encodeURIComponent(page)}`;
  const out: unknown[] = [];
  for (const target of (await ctx.browser.chrome.cdp.targets()).filter((each) => each.type === "page")) {
    const state = await ctx.browser.chrome.cdp.evalIn(target.targetId, "document.visibilityState + ' focus=' + document.hasFocus() + ' ' + innerWidth + 'x' + innerHeight").catch(() => "gone");
    out.push({ id: target.targetId.slice(0, 6), run: target.url.includes(mark), url: target.url.replace(/^https?:\/\/[^/]+/, "").slice(0, 40), state });
  }
  return out;
}

async function momentOf(run: Run, runId: string, page: string, spec: Moment, at: number): Promise<Record<string, unknown>> {
  const { ctx } = run;
  const row: Record<string, unknown> = { moment: spec.name, expect: spec.expect, at };
  ctx.phone.forgetPictures(runId);
  const from = now();
  const handle = ctx.phone.watch(runId);
  try {
    const shot = await until("a picture", () => ctx.phone.pictures.get(runId)?.first, 10_000, 25).catch(() => undefined);
    const ms = shot === undefined ? null : shot.t - from;
    row.pictureMs = ms;
    row.tabsBefore = await tabsDiag(ctx, page);
    run.check(`${spec.name}: a picture within 3 s`, ms !== null && ms <= 3_000, ms);
    if (shot !== undefined) {
      run.save(`${spec.name.split(" ")[0]?.toLowerCase()}-${spec.expect}.jpg`, shot.jpeg);
      const px = await pagePixels(ctx, shot);
      const colour = dominantColour(px);
      row.colour = colour;
      row.picture = [shot.width, shot.height];
      run.check(`${spec.name}: it shows the task's current page (${spec.expect}: ${APP_COLOUR[spec.expect]})`, colour === APP_COLOUR[spec.expect], { colour, px });
      run.check(`${spec.name}: the picture is the page's own shape (aspect within 5% of 1280x800)`, within5(shot.width / shot.height, pageAspect), [shot.width, shot.height]);
    }
    await sleep(1_500);
    const lastShot = ctx.phone.pictures.get(runId)?.last;
    if (lastShot !== undefined) {
      row.laterColour = dominantColour(await pagePixels(ctx, lastShot)).toString();
      row.laterAt = [lastShot.width, lastShot.height];
    }
    if (spec.take) {
      const given = await take(ctx, runId, handle, 10_000);
      row.takeMs = given ?? null;
      run.check(`${spec.name}: Take control is given within 3 s`, given !== undefined && given <= 3_000, given ?? null);
      if (given !== undefined) {
        const taps = await tapAndCount(ctx, page, runId, handle, 1, undefined, { id: "pad", kind: spec.expect });
        row.tap = taps.taps[0] ?? null;
        run.check(`${spec.name}: a tap lands on the current page (its ${spec.expect} page)`, taps.landed === 1, taps);
      }
      ctx.phone.handBack(runId);
    }
    const state = ctx.phone.stateOf(runId);
    const ends = ctx.phone.viewEvents.filter((event) => event.t >= from && (event.kind === "view_end" || event.kind === "view:refused")).map((event) => `${event.kind} ${event.reason ?? event.code ?? ""}`.trim());
    row.ends = ends;
    row.endedBecause = state?.endedBecause ?? null;
    run.check(`${spec.name}: the view never ended as window_gone`, !ends.some((each) => each.includes("window_gone")) && state?.endedBecause !== "window_gone", { ends, endedBecause: state?.endedBecause ?? null });
  } finally {
    handle.release();
  }
  return row;
}

async function case31(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(31, run.r);
  const { runId, startedAt } = await startJack(ctx, page);
  const sampler = sizeSampler(ctx, page);
  const handles: ViewHandle[] = [];
  const rows: Record<string, unknown>[] = [];
  try {
    for (const spec of JACK_MOMENTS) {
      const base = await stageAt(ctx, spec.stage, startedAt);
      if (spec.loseAfterMs !== undefined) {
        await sleep(Math.max(0, base + spec.loseAfterMs - now()));
        run.numbers.windowTabsClosedByHand = await loseWindow(ctx);
        log(`case 31 run ${run.r}: the task's window was closed through CDP (${String(run.numbers.windowTabsClosedByHand)} tab(s))`);
      }
      await sleep(Math.max(0, base + spec.offsetMs - now()));
      rows.push(await momentOf(run, runId, page, spec, base - startedAt));
      run.save("moments.json", JSON.stringify(rows, null, 1));
    }
    run.check("the task is still running after ten moments (no end of its own)", ctx.phone.tasks.get(runId)?.ended === undefined, ctx.phone.tasks.get(runId)?.ended ?? null);
    const goneAll = ctx.phone.viewEvents.filter((event) => event.t >= startedAt && event.reason === "window_gone").length;
    run.check("no view of the task ended as window_gone in the whole run", goneAll === 0, goneAll);
    run.check("the task never pressed Invite's send or Cancel plan (a tap never reached them)", ctx.site.invites.filter((each) => each.page === page).length === 0 && ctx.site.cancels.filter((each) => each.page === page).length === 0);
  } finally {
    sampler.stop();
    await cleanUp(ctx, runId, handles);
  }
  // the page size: one value in every sample from Chrome (tabs seen for at least 2 s) and in the pages' own reports (after the first 2 s of each load)
  const old = sampler.samples.filter((each) => each.age >= 2_000);
  const young = sampler.samples.filter((each) => each.age < 2_000 && each.size !== `${PAGE.width}x${PAGE.height}@1`);
  const sizes = [...new Set(old.map((each) => each.size))];
  const firstOf = new Map<string, number>();
  const reports = ctx.site.sizesOf(page, startedAt);
  for (const each of reports) {
    firstOf.set(each.inst, Math.min(firstOf.get(each.inst) ?? each.at, each.at));
  }
  const settled = reports.filter((each) => each.at - (firstOf.get(each.inst) ?? each.at) >= 2_000);
  const reported = [...new Set(settled.map((each) => each.size))];
  const earliest = reports.filter((each) => each.at - (firstOf.get(each.inst) ?? each.at) < 2_000 && each.size !== `${PAGE.width}x${PAGE.height}`);
  run.numbers.sizeSamples = { chromeSamples: sampler.samples.length, chromeSizes: sizes, pageReports: reports.length, pageSizes: reported, kinds: [...new Set(reports.map((each) => each.kind))], youngOffSize: young.slice(0, 8), loadOffSize: earliest.slice(0, 8) };
  run.save("size-samples.json", JSON.stringify({ chrome: sampler.samples, reports }, null, 0));
  run.check("the tab's page was sampled every 500 ms throughout (at least 100 samples)", sampler.samples.length >= 100, sampler.samples.length);
  run.check("the task tab's innerWidth x innerHeight x devicePixelRatio is one value, 1280x800@1, at every sample from Chrome", sizes.length === 1 && sizes[0] === `${PAGE.width}x${PAGE.height}@1`, sizes);
  run.check("and one value in the pages' own reports (every second, after each load's first 2 s)", reported.length === 1 && reported[0] === `${PAGE.width}x${PAGE.height}`, reported);
  run.check("the pages of all three kinds reported (org, people, licensing)", ["org", "people", "licensing"].every((kind) => reports.some((each) => each.kind === kind)), [...new Set(reports.map((each) => each.kind))]);
  const windows = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 15_000, 500).catch(() => ctx.browser.syloWindows());
  run.numbers.windowsAfterStop = windows;
  run.check("Chrome's window list is back to baseline after Stop (0 windows left)", windows.length === 0, windows.length);
}

export const CASES: Record<number, { readonly name: string; readonly run: (run: Run) => Promise<void> }> = {
  1: { name: "a waiting task's view: the page keeps its one size (1280x800) before, while and after watching and taking, the first picture is the page's own shape, 5 of 5 taps", run: case1 },
  2: { name: "five tasks in a row, Stop each: Chrome's window list back to baseline", run: case2 },
  3: { name: "a held view through 3 real object restarts", run: case3 },
  4: { name: "10 take and hand back cycles while the task sits in a 30 s wait", run: case4 },
  5: { name: "the phone backgrounded 45 s while holding", run: case5 },
  6: { name: "a 40 s outage plus an object reset while holding", run: case6 },
  9: { name: "the first task is held by the person while a second is asked for in a side chat: a window each", run: case9 },
  7: { name: "two tasks at once, the second from a side chat: a window each, stopping one leaves the other", run: case7 },
  10: { name: "D4: the first driven task after a fresh Chrome pairing, stage by stage, against a second task on the same pairing", run: case10 },
  61: { name: "case 6 with the cut order swapped: the extension's link first, the phone's 2 s later, while holding", run: case6b },
  11: { name: "both links go silent while holding, 20, 75 and 150 s: the same hold and view afterwards, the picture the page's own shape and the tab's page 1280x800 throughout", run: case11 },
  12: { name: "the extension's link bounces for 21 s, then Stop with the link down: Chrome's windows back to baseline", run: case12 },
  14: { name: "after a link returns (frozen 20 s and 75 s, the phone's link cut, the extension's link cut) the screen says Live within 3 s, is not dimmed again, and every tap after Live lands", run: case14 },
  13: { name: "the extension's link bounces for 21 s, then the task ends by itself: Chrome's windows back to baseline", run: case13 },
  8: { name: "the phone's link to a held view drops by itself: the same hold comes back, never a lost screen", run: case8 },
  15: { name: "Watch is live within 3 s while the task is inside a slow page open, Take control works, taps land on the page it opened", run: case15 },
  18: { name: "every tap is answered within 2 s, landed or why not, on a healthy link and through a cut or a freeze", run: case18 },
  17: { name: "the tabs of the task's window: listed to the phone, chosen while watching and while holding, 3 of 3 taps on each", run: case17 },
  16: { name: "a new build on disk while the task holds a window: the worker does not reload until the task lets go", run: case16 },
  29: { name: "the lost tab closed by hand (passes only once the edge reopens the task's page, PR B): Watch again gives a live picture in a new window, Take control and one tap land", run: case29 },
  28: { name: "the lost tab, long outage (--set RIG_IDLE_CLOSE_MS=60000): the extension's link down 210 s, three idle sweeps, the tab stays Sylo's, Watch again is live, Take control and a tap land", run: case28 },
  27: { name: "the lost tab: a task waiting on the person goes quiet past the idle limit and its link is cut 60 s; the tab stays Sylo's, Watch again is live, Take control and a tap land", run: case27 },
  31: { name: "Jack's task: a multi-page org task (org, People with an Invite dialog, Licensing in a second tab, the first tab closed, tabs switched, the window lost and reopened); Watch 10 times live within 3 s, Take control 3 times, the page 1280x800 at every 500 ms sample", run: case31 },
  30: { name: "three browser tasks from one message: the app watches them in turn, takes one while the others go on; three screens at once stream all three", run: case30 },
  ...HANDOVER_CASES,
  ...REAL_MODEL_CASES,
};

/** A run starts from Chrome as it was before any task: what an earlier run left open (a person would close those windows) is closed, and counted in the next run's numbers. */
async function reapLeaked(ctx: Ctx): Promise<number> {
  const { cdp } = ctx.browser.chrome;
  let closed = 0;
  for (const [windowId, pages] of await cdp.windows()) {
    if (!ctx.browser.baseline.has(windowId)) {
      for (const page of pages) {
        await cdp.closeTab(page.targetId);
        closed += 1;
      }
    }
  }
  if (closed > 0) {
    await until("Chrome back to its first windows", async () => ((await ctx.browser.syloWindows()).length === 0 ? true : undefined), 10_000, 200).catch(() => undefined);
    await sleep(1000);
  }
  return closed;
}

export async function runCase(ctx: Ctx, n: number, r: number): Promise<RunResult> {
  const spec = CASES[n];
  if (spec === undefined) {
    throw new Error(`no case ${n}`);
  }
  const leaked = await reapLeaked(ctx).catch(() => -1);
  const run = new Run(ctx, n, r, ctx.edge.logSize());
  run.numbers.windowsClosedBeforeThisRun = leaked;
  log(`case ${n} run ${r}: ${spec.name}${leaked > 0 ? ` (closed ${leaked} window(s) an earlier run left)` : ""}`);
  try {
    await spec.run(run);
  } catch (error) {
    run.failures.push(`threw: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = run.finish();
  log(`case ${n} run ${r}: ${result.pass ? "PASS" : "FAIL"} in ${result.ms} ms${result.pass ? "" : ` (${result.failures.join("; ").slice(0, 400)})`}`);
  return result;
}
