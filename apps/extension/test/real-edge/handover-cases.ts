// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: a test rig, not product code
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// The sign-in cases (20 to 23): a page only the person can act on, handed to them by a task in their own Chrome. One task sat 13.5 minutes on a Google account chooser:
// the model pressed a page its Chrome would never let it press, the person's hold was frozen with nobody attached, nothing watched the page, nothing re-asked.
// The stand-in page (site.ts `identityHtml`) is served as accounts.example.com, a name Sylo treats as a page only the person acts on. The scripted model
// (stack/model-script.mjs `RIGSIGNIN`) does what a model does that is told the truth about the page (hands over at once), or not (presses, as that task's did).
//   20  idle: the person finishes the page in their own Chrome; the task goes on by itself, within 5 s, with no Hand back.
//   21  busy then redirect: the person takes control on the phone and taps; the page shows its busy bar for 4 s, then goes on; the task goes on within 5 s of it.
//   22  the app is backgrounded for 85 s while the person holds a hand-over (fetching a code): the hold stays, no early line, no pictures stream meanwhile, and the same hold is there on return.
//   23  busy forever: nobody answers; the person is asked once more, then the task stops, in the time to answer (cut to 20 s by RIG_ANSWER_MS).
//   24  two steps inside one sign-in (a chooser, then its consent screen, on the same host), the phone holding: the task does not go on between the steps, nor while the person
//       takes their time over the second; it goes on once the page leaves the sign-in.
//   25  a take the person began on their own (the task asked for nothing): the page moves on with their tap and the hold stays, taps still land 12 s later.
//   26  the viewer is closed for real while the person holds a hand-over (the screen left, the app still there): control returns at once and the task goes on.
// Each is red on a build without the change (the model presses, nothing resumes, nothing releases, nothing re-asks, pictures stream into the void).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ViewHandle } from "../../../app/src/core/browser/views.ts";
import { takesTouches } from "../../../app/src/features/chat/browser/live/waiting.ts";
import type { Ctx, Run } from "./cases.ts";
import type { IdentityMode } from "./site.ts";
import { log, now, readStack, since, sleep, until } from "./util.ts";

/** The line the thread carries when the person's hold lapsed because their screen was gone (runs.ts `HOLD_LAPSED_LINE`; the rig reads words, not code). */
const LAPSED_LINE = "Your screen closed while you had the browser, so I took it back and carried on.";
const REASK_WORDS = "Still waiting on you at";

interface Note {
  readonly at: number;
  readonly key: string;
  readonly [field: string]: unknown;
}

/** What the scripted model decided, from its own log, since `from`. */
function modelNotes(from: number): Note[] {
  try {
    return readFileSync(join(readStack().run, "model-script-calls.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const entry = JSON.parse(line) as { t: string; key: string };
        const at = Date.parse(entry.t);
        return at >= from ? [{ ...entry, at } as Note] : [];
      });
  } catch {
    return [];
  }
}

const noteOf = (from: number, key: string): Note | undefined => modelNotes(from).find((note) => note.key === key);

/** The words of the thread, as the phone has them. */
function threadTexts(ctx: Ctx): string[] {
  return ctx.phone.state.items.flatMap((item) => {
    const text = (item as { text?: unknown }).text;
    return typeof text === "string" ? [text] : [];
  });
}

/** The edge's lines that say a picture of a view was dropped for lack of a viewer, with the rig's clock on each. */
function droppedPictures(ctx: Ctx, from: number, a: number, b: number): number {
  let count = 0;
  for (const line of ctx.edge.logSince(from).split("\n")) {
    const at = /^@(\d+) /.exec(line);
    if (at !== null && /dropped/.test(line) && /browser/.test(line) && /box\.view/.test(line)) {
      const t = Number(at[1]);
      count += t >= a && t <= b ? 1 : 0;
    }
  }
  return count;
}

const label = (n: number, r: number): string => `c${n}r${r}t0`;

/** The task is started the real way (a chat message to the scripted model) and runs until it has asked the person to take over. Returns the run id. */
async function handedOver(run: Run, n: number, mode: IdentityMode): Promise<{ page: string; runId: string; from: number }> {
  const { ctx } = run;
  const page = label(n, run.r);
  const from = now();
  const runId = await ctx.phone.say(`RIG signin ${ctx.site.identityUrl(page, mode)}`);
  await until(`the sign-in page ${page} shown in Chrome`, () => ctx.site.target(page), 60_000, 100);
  await until("the task asked the person to take over", () => ctx.phone.tasks.get(runId)?.asks.at(-1), 60_000, 100).catch(() => undefined);
  const hand = noteOf(from, "signin-hand-over");
  // (a) the model hands the page over with no press at all
  run.check("the task handed the page over", hand !== undefined);
  run.check("the model hands over with zero presses (it was told the page is the person's)", hand?.presses === 0 && hand?.told === true, { presses: hand?.presses ?? null, told: hand?.told ?? null });
  run.check("no tap reached the page from the task", ctx.site.tapsOf(page).length === 0, ctx.site.tapsOf(page).length);
  return { page, runId, from };
}

async function finish(ctx: Ctx, runId: string, handles: ViewHandle[]): Promise<void> {
  for (const handle of handles) {
    try {
      handle.release();
    } catch {
      // already let go
    }
  }
  if (ctx.phone.tasks.get(runId)?.ended === undefined) {
    ctx.phone.stop(runId);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 25_000, 100).catch(() => undefined);
  }
  await sleep(1500);
}

/** The person holds the browser from the phone: the view is watched, control taken, and a tap lands on the page's account button. */
async function takeAndTap(run: Run, page: string, runId: string): Promise<ViewHandle> {
  const { ctx } = run;
  const handle = ctx.phone.watch(runId);
  await until("a first picture", () => ctx.phone.pictures.get(runId)?.first, 30_000, 25).catch(() => undefined);
  handle.take();
  await ctx.phone.waitState("control given", runId, (state) => state.holdsControl, 20_000).catch(() => undefined);
  run.check("the person holds the browser from the phone", ctx.phone.stateOf(runId)?.holdsControl === true);
  await sleep(300);
  await until("the screen takes touches", () => ctx.phone.stateOf(runId) !== undefined && takesTouches(ctx.phone.stateOf(runId) as never, undefined), 8_000, 25).catch(() => undefined);
  const target = ctx.site.target(page);
  const before = ctx.site.tapsOf(page).length;
  if (target !== undefined) {
    ctx.phone.tap(handle, target.x, target.y);
  }
  const heard = await until("the page logged the tap", () => ctx.site.tapsOf(page).slice(before).find((tap) => tap.target === "go"), 5_000, 25).catch(() => undefined);
  run.check("the person's tap landed on the sign-in page", heard !== undefined);
  return handle;
}

// ---- case 20: idle ---------------------------------------------------------------------------------------------------------------------------

async function case20(run: Run): Promise<void> {
  const { ctx } = run;
  const { page, runId, from } = await handedOver(run, 20, "idle");
  try {
    run.check("the task waits for the person", ctx.phone.tasks.get(runId)?.state === "waiting" && ctx.phone.tasks.get(runId)?.control === undefined);
    // the person finishes the page in their own Chrome: it goes on to the shop
    ctx.site.move(page);
    const arrived = await until("the page moved on", () => ctx.site.arrivals.get(page), 15_000, 50).catch(() => undefined);
    run.check("the page moved on", arrived !== undefined);
    const resumed = await until("the task went on", () => noteOf(from, "signin-resumed"), 30_000, 100).catch(() => undefined);
    const ms = resumed === undefined || arrived === undefined ? undefined : resumed.at - arrived;
    run.numbers.resumeAfterMoveMs = ms ?? null;
    run.check("the run resumes within 5 s of the page moving, with no Hand back", ms !== undefined && ms <= 5_000, ms ?? "never resumed in 30 s");
    run.numbers.resumedWith = resumed?.answer ?? null;
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 30_000, 100).catch(() => undefined);
    run.check("the task finished", ctx.phone.tasks.get(runId)?.ended?.outcome === "done", ctx.phone.tasks.get(runId)?.ended?.outcome ?? "still going");
  } finally {
    await finish(ctx, runId, []);
  }
}

// ---- case 21: busy, then it goes on, with the phone holding ----------------------------------------------------------------------------------

async function case21(run: Run): Promise<void> {
  const { ctx } = run;
  const { page, runId, from } = await handedOver(run, 21, "busy");
  const handles: ViewHandle[] = [];
  try {
    const handle = await takeAndTap(run, page, runId);
    handles.push(handle);
    // the page shows its busy bar for 4 s, then goes on to the shop: nobody presses Hand back
    const arrived = await until("the page moved on", () => ctx.site.arrivals.get(page), 20_000, 50).catch(() => undefined);
    run.check("the page moved on", arrived !== undefined);
    const resumed = await until("the task went on", () => noteOf(from, "signin-resumed"), 30_000, 100).catch(() => undefined);
    const ms = resumed === undefined || arrived === undefined ? undefined : resumed.at - arrived;
    run.numbers.resumeAfterMoveMs = ms ?? null;
    run.check("the run resumes within 5 s of the page moving, with no Hand back", ms !== undefined && ms <= 5_000, ms ?? "never resumed in 30 s");
    run.check("the phone's hold is over once it went on", (await until("control released", () => (ctx.phone.tasks.get(runId)?.control === undefined ? true : undefined), 10_000, 100).catch(() => undefined)) === true);
    await until("the task over", () => ctx.phone.tasks.get(runId)?.ended, 30_000, 100).catch(() => undefined);
    run.check("the task finished", ctx.phone.tasks.get(runId)?.ended?.outcome === "done", ctx.phone.tasks.get(runId)?.ended?.outcome ?? "still going");
  } finally {
    await finish(ctx, runId, handles);
  }
}

// ---- case 22: the app is backgrounded while the person holds a hand-over ---------------------------------------------------------------------

async function case22(run: Run): Promise<void> {
  const { ctx } = run;
  const edgeFrom = ctx.edge.logSize();
  const { page, runId, from } = await handedOver(run, 22, "forever");
  // (the thread keeps the lines of an earlier run of this case: only the new one counts)
  const lapsedBefore = threadTexts(ctx).filter((text) => text === LAPSED_LINE).length;
  const handles: ViewHandle[] = [];
  try {
    const handle = await takeAndTap(run, page, runId);
    handles.push(handle);
    // the app goes to the background (the person fetches a code from another app): the view is let go of and its connection to the edge is gone; the Chrome's link stands
    const left = now();
    ctx.phone.background(handles);
    log(`case 22 run ${run.r}: the app is in the background for 85 s`);
    await sleep(85_000);
    const early = noteOf(from, "signin-resumed");
    run.check("85 s on, control has not been taken from the person (a minute of absence is no end of a hand-over)", early === undefined, early === undefined ? "held" : `the task went on after ${early.at - left} ms`);
    // (f) no picture of the view streams while nobody is attached to it (a few seconds are allowed for the Chrome to be told)
    const dropped = droppedPictures(ctx, edgeFrom, left + 5_000, left + 80_000);
    run.check("no pictures stream to the unattached view", dropped === 0, dropped);
    // the app comes back and reads the thread; the same hold is there
    ctx.phone.foreground();
    await until("the chat synced again", () => ctx.phone.state.isSynced, 60_000, 100).catch(() => undefined);
    ctx.phone.forgetPictures(runId);
    const back = ctx.phone.watch(runId);
    handles.push(back);
    await sleep(8_000);
    const holds = ctx.phone.stateOf(runId)?.holdsControl === true;
    const serverHeld = ctx.phone.tasks.get(runId)?.control !== undefined;
    run.numbers.afterReturn = { holdsControl: holds, serverHolds: serverHeld };
    run.check("on return the person still holds the page", holds && serverHeld, { holds, serverHeld });
    const lines = threadTexts(ctx).filter((text) => text === LAPSED_LINE).length - lapsedBefore;
    run.check("and the thread does not say the screen closed", lines === 0, lines);
    run.check("the line has no em dash and does not name an agent, assistant or bot", !/[—]|agent|assistant|\bbot\b/i.test(LAPSED_LINE));
  } finally {
    await finish(ctx, runId, handles);
  }
}

// ---- case 23: busy forever, nobody answers -----------------------------------------------------------------------------------------------------

async function case23(run: Run): Promise<void> {
  const { ctx } = run;
  const { runId } = await handedOver(run, 23, "forever");
  const asked = now();
  // (the thread keeps the lines of an earlier run of this case: only the new ones count)
  const reasked = (): number => threadTexts(ctx).filter((text) => text.includes(REASK_WORDS)).length - before;
  const before = threadTexts(ctx).filter((text) => text.includes(REASK_WORDS)).length;
  try {
    // the time to answer is cut to RIG_ANSWER_MS (20 s): one more ask after it, then an honest stop after the next
    const answer = Number(process.env.RIG_ANSWER_MS ?? 20_000);
    await until("a second ask", () => reasked() >= 1, answer * 2 + 15_000, 200).catch(() => undefined);
    run.numbers.reaskAfterMs = since(asked);
    run.check("the person is asked once more", reasked() === 1, reasked());
    await until("the task stopped", () => ctx.phone.tasks.get(runId)?.ended, answer * 3 + 20_000, 200).catch(() => undefined);
    const ended = ctx.phone.tasks.get(runId)?.ended;
    run.numbers.stoppedAfterMs = ended === undefined ? null : since(asked);
    run.check("then it stops, and says so", ended !== undefined && ended.outcome !== "done", ended?.outcome ?? "still going");
    run.check("it asked only once more", reasked() === 1, reasked());
  } finally {
    await finish(ctx, runId, []);
  }
}

// ---- case 24: two steps inside one sign-in ---------------------------------------------------------------------------------------------------

async function case24(run: Run): Promise<void> {
  const { ctx } = run;
  const { page, runId, from } = await handedOver(run, 24, "steps");
  const handles: ViewHandle[] = [];
  try {
    // the chooser: the tap takes the page to the consent screen of the same host
    const handle = await takeAndTap(run, page, runId);
    handles.push(handle);
    await sleep(9_000);
    run.check("a second step of the sign-in did not end the hand-over: the task has not gone on", noteOf(from, "signin-resumed") === undefined);
    run.check("the person still holds the page after the first step", ctx.phone.stateOf(runId)?.holdsControl === true && ctx.phone.tasks.get(runId)?.control !== undefined);
    // the person takes their time, then allows: the page leaves the sign-in
    const before = ctx.site.tapsOf(page).length;
    const target = ctx.site.target(page);
    if (target !== undefined) {
      ctx.phone.tap(handle, target.x, target.y);
    }
    const heard = await until("the consent screen heard the tap", () => (ctx.site.tapsOf(page).length > before ? true : undefined), 5_000, 25).catch(() => undefined);
    run.check("the person's tap on the consent screen landed", heard === true);
    const arrived = await until("the page left the sign-in", () => ctx.site.arrivals.get(page), 20_000, 50).catch(() => undefined);
    run.check("the page left the sign-in", arrived !== undefined);
    const resumed = await until("the task went on", () => noteOf(from, "signin-resumed"), 30_000, 100).catch(() => undefined);
    const ms = resumed === undefined || arrived === undefined ? undefined : resumed.at - arrived;
    run.numbers.resumeAfterMoveMs = ms ?? null;
    run.check("then the task goes on, within 8 s of the page leaving, with no Hand back", ms !== undefined && ms <= 8_000, ms ?? "never resumed in 30 s");
  } finally {
    await finish(ctx, runId, handles);
  }
}

// ---- case 25: a take the person began, nothing handed over -----------------------------------------------------------------------------------

async function case25(run: Run): Promise<void> {
  const { ctx } = run;
  const page = label(25, run.r);
  // a driven task sits on the sign-in page doing nothing (it never asked for a hand-over); the person takes control on their own
  const runId = await ctx.phone.say(`RIG drive ${ctx.site.identityUrl(page, "idle")}`);
  await until(`the page ${page} shown in Chrome`, () => ctx.site.target(page), 60_000, 100);
  const handles: ViewHandle[] = [];
  try {
    const handle = await takeAndTap(run, page, runId);
    handles.push(handle);
    // their tap takes the page on to the shop; they go on doing what they were doing: it is still theirs 12 s later and its taps land
    const arrived = await until("the page moved on", () => ctx.site.arrivals.get(page), 15_000, 50).catch(() => undefined);
    run.check("the page moved on with their tap", arrived !== undefined);
    await sleep(12_000);
    run.check("12 s on, the person still holds the browser (a page moving is no end of a take they began)", ctx.phone.stateOf(runId)?.holdsControl === true && ctx.phone.tasks.get(runId)?.control !== undefined);
    const before = ctx.site.tapsOf(page).length;
    const target = ctx.site.target(page);
    if (target !== undefined) {
      ctx.phone.tap(handle, target.x, target.y);
    }
    const heard = await until("the shop page heard the tap", () => (ctx.site.tapsOf(page).length > before ? true : undefined), 5_000, 25).catch(() => undefined);
    run.check("and a tap still lands on the page it moved to", heard === true);
  } finally {
    await finish(ctx, runId, handles);
  }
}

// ---- case 26: the viewer is closed for real ---------------------------------------------------------------------------------------------------

async function case26(run: Run): Promise<void> {
  const { ctx } = run;
  const { page, runId, from } = await handedOver(run, 26, "forever");
  const handles: ViewHandle[] = [];
  try {
    const handle = await takeAndTap(run, page, runId);
    handles.push(handle);
    // the person leaves the task's screen with the app still open: the view is let go of, and after its short linger the app tells the edge it is closed
    const left = now();
    handle.release();
    const resumed = await until("the task went on", () => noteOf(from, "signin-resumed"), 60_000, 100).catch(() => undefined);
    const ms = resumed === undefined ? undefined : resumed.at - left;
    run.numbers.releasedAfterMs = ms ?? null;
    run.check("a viewer closed for real gives the browser back at once, within the short linger and a few seconds", ms !== undefined && ms <= 25_000, ms ?? "never in 60 s");
    run.check("the person no longer holds it", (await until("control released", () => (ctx.phone.tasks.get(runId)?.control === undefined ? true : undefined), 10_000, 100).catch(() => undefined)) === true);
  } finally {
    await finish(ctx, runId, handles);
  }
}

export const HANDOVER_CASES: Record<number, { readonly name: string; readonly run: (run: Run) => Promise<void> }> = {
  20: { name: "a sign-in page handed over, idle: the model hands over with zero presses, and goes on within 5 s of the page moving, with no Hand back", run: case20 },
  21: { name: "a sign-in page that is busy, then goes on, with the phone holding: the task goes on within 5 s of the page moving, with no Hand back", run: case21 },
  22: { name: "the app is backgrounded for 85 s while the person holds a hand-over: the hold stays, no early line, no pictures stream, the same hold on return", run: case22 },
  23: { name: "a sign-in page busy for ever and nobody answering: one more ask, then an honest stop", run: case23 },
  24: { name: "two steps inside one sign-in with the phone holding: the task goes on only when the page leaves it", run: case24 },
  25: { name: "a take the person began on their own: the page moving on does not take the browser from them", run: case25 },
  26: { name: "the viewer closed for real while the person holds a hand-over: the browser is given back at once", run: case26 },
};
