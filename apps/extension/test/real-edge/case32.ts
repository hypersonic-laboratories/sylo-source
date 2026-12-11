// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: a test rig, not product code
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/security/noSecrets: a test rig, not product code
// Case 32, the console task with a REAL model. The same org console as case 31 (the test site's /org, /people with an Invite dialog, /licensing), but nothing is scripted: the edge
// runs in lab mode (staging's loop) against a real model (OpenRouter, the model the edge's own configuration names), and the person only writes, in plain words, to invite a named
// user to the org. The chat turn, the browser task and the edge's press judge are all that model. It needs `run-local.sh --cases 32` (the eval key is loaded there, env-only, and a
// Hyperfleet job takes no environment), so it runs on this Mac and not on a worker.
// Pass bar, each run: the Invite dialog's send reaches the site's log for this run's page and the address asked for (`site.invites`); the task takes at most 15 browser steps (the
// edge's `box.call` lines of origin `task`, less the view pipeline's own `view_*` and `health`); the loop never tells the task it is back on the same page for the third time
// (`circlingSteer`) and never asks the person because it stalled (`ask stalled`, packages/loop browser-watch.ts); the task's page is 1280x800 at 1 at every sample after its first 2 s;
// Chrome's window list is back to baseline after Stop. What it costs is read from the edge's own `model.call` lines and bounded (RIG_COST_CAP_USD, 1.5 a run by default).
import type { Ctx, Run } from "./cases.ts";
import { log, now, since, sleep, until } from "./util.ts";

/** The page's one size (cases.ts `PAGE`). */
const PAGE = Object.freeze({ width: 1280, height: 800 });
/** The most browser steps a pass takes. */
const MAX_STEPS = 15;
/** Calls of the box that are not the task's own steps: the viewing pipeline, the liveness probe and the fill's closing call (made when the task ends or is Stopped). */
const NOT_A_STEP = /^(view_|health$|fill_end$)/;
/** Who is invited, by run: a name and an address the request gives exactly (the press judge only lets an invite go that the request plainly asked for). */
const PEOPLE = [
  { name: "Dana Reyes", email: "dana.reyes@example.com" },
  { name: "Miguel Okafor", email: "miguel.okafor@example.com" },
  { name: "Priya Raman", email: "priya.raman@example.com" },
] as const;
/** The longest a run waits for the invite to arrive, and then for the task to end by itself, before it is Stopped. */
const INVITE_WITHIN_MS = 240_000;
const END_WITHIN_MS = 60_000;

interface Stamped {
  readonly at: number;
  readonly event: Record<string, unknown>;
}

/** The edge's own JSON lines since `from` (a byte offset in its log), stamped with the rig's clock. */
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

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The task page's size, read from Chrome every 500 ms from every tab that shows a page of the run: `innerWidth x innerHeight @ devicePixelRatio` (case 31's sampler). */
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

async function case32(run: Run): Promise<void> {
  const { ctx } = run;
  if (process.env.RIG_MODEL_BASE_URL === undefined) {
    throw new Error("case 32 drives a real model: run it with run-local.sh --cases 32 (a worker's job has no key and the model there is the scripted stub)");
  }
  const page = `c32r${run.r}t0`;
  const who = PEOPLE[(run.r - 1) % PEOPLE.length] as (typeof PEOPLE)[number];
  const capUsd = Number(process.env.RIG_COST_CAP_USD ?? "1.5");
  const url = ctx.site.appUrl(page, "org");
  let startedAt = now();
  let startFrom = ctx.edge.logSize();
  const edgeFrom = ctx.edge.logSize();
  const sampler = sizeSampler(ctx, page);
  const invitesOf = (): { at: number; page: string; email: string }[] => ctx.site.invites.filter((each) => each.page === page);
  const wording = `Please invite ${who.name} (${who.email}) to our org. The admin console is at ${url}`;
  run.save("request.txt", wording);
  let runId: string | undefined;
  let stoppedAt = 0;
  try {
    // The first opens after pairing can find the link not yet answering (`browser_unreachable`), and a real model gives up after two or three; the other cases' `startJack`
    // starts the task again when its page did not load, so this does too (at most 4 starts), counting the steps and the time of the start that got there.
    for (let attempt = 1; ; attempt += 1) {
      startedAt = now();
      startFrom = ctx.edge.logSize();
      runId = await ctx.phone.say(wording);
      const loaded = await until(`the console page ${page} loaded in Chrome`, () => ctx.site.target(page, "pad", "org"), 40_000, 100).catch(() => undefined);
      run.numbers.starts = attempt;
      if (loaded !== undefined) {
        break;
      }
      log(`case 32 run ${run.r}: the task ${runId.slice(0, 6)} did not reach its page (start ${attempt})`);
      if (attempt >= 4) {
        throw new Error(`the console page ${page} loaded in Chrome: not after ${attempt} starts`);
      }
      ctx.phone.stop(runId);
      await until("the task over", () => ctx.phone.tasks.get(runId as string)?.ended, 25_000, 100).catch(() => undefined);
      await sleep(1500);
    }
    run.numbers.sayToRunMs = now() - startedAt;
    log(`case 32 run ${run.r}: the task ${runId.slice(0, 6)} reached its page`);
    // the invite reaching the site, or the task ending without it
    // (or the task stopping to ask the person, which it does when the page will not let it type: nothing more comes of the run by itself, so that is the end of it)
    const openAsk = (): boolean => (ctx.phone.tasks.get(runId as string)?.asks ?? []).some((each) => each.answer === undefined) || edgeEvents(ctx, startFrom).some((each) => each.event.event === "command.ran" && each.event.name === "task ask");
    const over = (): { readonly ended: true; readonly asked?: true } | undefined => {
      if (ctx.phone.tasks.get(runId as string)?.ended !== undefined) {
        return { ended: true };
      }
      return openAsk() ? { ended: true, asked: true } : undefined;
    };
    const arrived = await until("the invite posted to the site", () => invitesOf()[0] ?? over(), INVITE_WITHIN_MS, 250).catch(() => undefined);
    run.numbers.askedThePerson = arrived !== undefined && "asked" in arrived;
    const invited = invitesOf();
    run.numbers.inviteMs = invited[0] === undefined ? null : invited[0].at - startedAt;
    run.numbers.endedBeforeInvite = arrived !== undefined && "ended" in arrived;
    // the task finishes by itself (its words, its end); a task that does not within a minute is Stopped
    const ended = await until("the task over by itself", () => ctx.phone.tasks.get(runId as string)?.ended, END_WITHIN_MS, 250).catch(() => undefined);
    run.numbers.endedByItself = ended !== undefined;
    run.numbers.endedOutcome = ended?.outcome ?? null;
    run.numbers.invites = invited.map((each) => ({ email: each.email, afterMs: each.at - startedAt }));
    run.check(`the invite for ${who.email} reached the site's log for this run's page`, invited.some((each) => each.email.toLowerCase() === who.email), invited.length);
    run.check("exactly one invite was sent (never a second)", invited.length === 1, invited.length);
  } finally {
    sampler.stop();
    stoppedAt = now();
    if (runId !== undefined) {
      ctx.phone.stop(runId);
      await until("the task over", () => ctx.phone.tasks.get(runId as string)?.ended, 25_000, 100).catch(() => undefined);
      await sleep(1500);
    }
  }
  // the edge's account of the run
  const events = edgeEvents(ctx, edgeFrom);
  const calls = events.filter((each) => each.event.event === "box.call" && each.event.origin === "task" && each.at >= startedAt);
  const steps = calls.filter((each) => !NOT_A_STEP.test(String(each.event.op)));
  const byOp: Record<string, number> = {};
  for (const each of calls) {
    byOp[String(each.event.op)] = (byOp[String(each.event.op)] ?? 0) + 1;
  }
  const models = events.filter((each) => each.event.event === "model.call");
  const spent = models.reduce((sum, each) => sum + num(each.event.cost_usd), 0);
  const tokensIn = models.reduce((sum, each) => sum + num(each.event.input_tokens), 0);
  const tokensOut = models.reduce((sum, each) => sum + num(each.event.output_tokens), 0);
  const commands = events.filter((each) => each.event.event === "command.ran").map((each) => `${String(each.event.name)}:${String(each.event.outcome)}`);
  const runEnd = events.find((each) => each.event.event === "run.end");
  // the stall: the loop's third-lap steer is a line in the task's own mail, and the ask is the watch's `stalled`; either leaves its words on the edge's log or the phone's chat
  const snapshot = ctx.phone.chat.getSnapshot();
  const thread = snapshot.items.map((item) => ({ kind: item.kind, text: String((item as { text?: unknown }).text ?? "").slice(0, 500) }));
  const chatWords = JSON.stringify(thread);
  run.numbers.openApprovals = snapshot.approvals.length;
  run.numbers.openCards = snapshot.cards.length;
  run.save("chat.json", JSON.stringify({ thread, approvals: snapshot.approvals.length, cards: snapshot.cards.map((card) => (card as { kind?: unknown }).kind ?? "card") }, null, 1));
  const loopLines = events.filter((each) => /stall|circl|stuck/i.test(JSON.stringify(each.event)) && each.event.event !== "model.call").map((each) => each.event);
  // (the steer itself goes into the task's mail, which neither the edge's log nor the chat shows, so this reads only where its words surface: a sign of it, not a proof of its absence)
  const steerWords = /back on the same page for the third time/.test(chatWords) || /back on the same page for the third time/.test(ctx.edge.logSince(edgeFrom));
  const stalledWords = /it had stopped moving|stopped moving, and I didn/.test(chatWords) || loopLines.some((each) => each.why === "stalled" || each.reason === "stalled");
  run.numbers.browserCalls = calls.length;
  run.numbers.browserSteps = steps.length;
  run.numbers.callsByOp = byOp;
  run.numbers.commandsRan = commands.length;
  run.numbers.modelCalls = models.length;
  run.numbers.tokensIn = tokensIn;
  run.numbers.tokensOut = tokensOut;
  run.numbers.costUsd = Number(spent.toFixed(5));
  run.numbers.loopLines = loopLines.slice(0, 12);
  run.numbers.runEnd = runEnd?.event ?? null;
  run.numbers.stallSteerFired = steerWords;
  run.numbers.askStalledFired = stalledWords;
  run.save("steps.json", JSON.stringify(calls.map((each) => ({ at: each.at - startedAt, ...each.event })), null, 1));
  run.save("model-calls.json", JSON.stringify(models.map((each) => ({ at: each.at - startedAt, ...each.event })), null, 1));
  run.save("commands.json", JSON.stringify(commands, null, 1));
  run.check(`at most ${MAX_STEPS} browser steps (the task's own calls to the box, less the view pipeline)`, steps.length <= MAX_STEPS && steps.length > 0, steps.length);
  run.check("the loop never told the task it was back on the same page for the third time", !steerWords, steerWords);
  run.check("the person was never asked because the task stalled", !stalledWords, stalledWords);
  run.check(`the run cost under ${capUsd} USD`, spent <= capUsd, Number(spent.toFixed(5)));
  // the page size: one value in every sample from Chrome (tabs seen for at least 2 s) and in the pages' own reports (after each load's first 2 s)
  const old = sampler.samples.filter((each) => each.age >= 2_000);
  const sizes = [...new Set(old.map((each) => each.size))];
  // (the pages' reports up to Stop: once the window is released the page is whatever size Chrome's window is, and that is not the task's)
  const reports = ctx.site.sizesOf(page, startedAt).filter((each) => each.at < stoppedAt);
  const firstOf = new Map<string, number>();
  for (const each of reports) {
    firstOf.set(each.inst, Math.min(firstOf.get(each.inst) ?? each.at, each.at));
  }
  const reported = [...new Set(reports.filter((each) => each.at - (firstOf.get(each.inst) ?? each.at) >= 2_000).map((each) => each.size))];
  run.numbers.sizeSamples = { chromeSamples: sampler.samples.length, chromeSizes: sizes, pageReports: reports.length, pageSizes: reported, kinds: [...new Set(reports.map((each) => each.kind))] };
  run.save("size-samples.json", JSON.stringify({ chrome: sampler.samples, reports }, null, 0));
  run.check("the task tab's innerWidth x innerHeight x devicePixelRatio is one value, 1280x800@1, at every sample from Chrome", sizes.length === 1 && sizes[0] === `${PAGE.width}x${PAGE.height}@1`, sizes);
  run.check("and one value in the pages' own reports (every second, after each load's first 2 s)", reported.length === 1 && reported[0] === `${PAGE.width}x${PAGE.height}`, reported);
  const windows = await until("no window left", async () => ((await ctx.browser.syloWindows()).length === 0 ? [] : undefined), 15_000, 500).catch(() => ctx.browser.syloWindows());
  run.numbers.windowsAfterStop = windows;
  run.check("Chrome's window list is back to baseline after Stop (0 windows left)", windows.length === 0, windows.length);
  log(`case 32 run ${run.r}: ${steps.length} browser step(s) (${calls.length} calls), ${models.length} model call(s), ${tokensIn} in / ${tokensOut} out tokens, ${spent.toFixed(4)} USD, steer ${steerWords}, ask stalled ${stalledWords}`);
}

export const REAL_MODEL_CASES: Record<number, { readonly name: string; readonly run: (run: Run) => Promise<void> }> = {
  32: { name: "Jack's console with a real model: 'invite user X to the org' in lab mode, the invite reaches the site within 15 browser steps and the task never hits 'no page state three times'", run: case32 },
};
