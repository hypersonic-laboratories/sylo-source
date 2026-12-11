// A purchase in the person's own Chrome across the two things that cost the most review: a link that is down at the task's start, and a
// payment that ends. The Chrome is Chrome for Testing with the extension built from the branch under test, over the Harness link; the shop is a real Stripe.js card field in
// test mode (pay-shop.ts); the edge is the REAL `Payments` (pay-confirm-edge.ts) and the REAL start check (apps/edge/src/box/chrome-start.ts) over stand-ins of what only the
// object has (its link, its runs); the phone watches the task's tab through the sealed channel for the whole purchase (pay-viewer.ts), as the owner's did, so every press is made
// while pictures of the tab are being taken. Stripe itself says whether a PaymentIntent was paid. Test mode and card 4242 only.
//   s1  the link is down when the task starts and back within 3 s: the start waits for it and pays in the person's Chrome (the snapshot check refuses)
//   s2  the link is down for 60 s at the start: the person is told and asked in true words, nothing moves; when they say wait, it pays in their Chrome when it is back
//   f1  a payment ends (the page sends nothing): the task is told to tell the person and is not marked as asking, and the next buy ask is a new purchase, never passed to the old one
//   t2  two purchases in a row with the view open
// Run: node --conditions=@sylo/source pay-start-e2e.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> --port <n> [--cases s1,s2,f1,t2] [--label run1]
// (`dist` is built for this script's link: `node build.mjs --env local --edge ws://127.0.0.1:<port>/ --wasm <sylo_crypto.wasm> --out <dist>`; `--port` takes <port> to <port>+4.)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout } from "@sylo/protocol/box/ops";
import { chromeRefusal } from "../../edge/src/box/mac-route.ts";
import { PERSONS_CARD, World } from "./pay-confirm-edge.ts";
import { Harness, node, settle } from "./pay-harness.ts";
import { extend, phone } from "./pay-phone.ts";
import { Shop } from "./pay-shop.ts";
import { Watching } from "./pay-viewer.ts";

const { values } = parseArgs({
  options: {
    chrome: { type: "string" },
    extension: { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    port: { type: "string" },
    cases: { type: "string" },
    label: { type: "string" },
  },
});
const PORT = Number(values.port ?? 20580);
const LINK_PORT = PORT;
const DEBUG_PORT = PORT + 2;
const SHOP_PORT = PORT + 4;
const HOST = "shop.example.com";
const SHOP = `https://${HOST}:${SHOP_PORT}`;
const CASES = (values.cases ?? "s1,s2,f1,t2").split(",");
const CUT_SHORT_MS = Number(process.env.PAY_CUT_SHORT_MS ?? 0);
const CUT_LONG_MS = Number(process.env.PAY_CUT_LONG_MS ?? 60_000);
const PERSON_MS = 1500;
/** `PAY_BEFORE=1` runs the same cases against the build before the fix: the start is a snapshot, and a payment's end leaves its task going. */
const BEFORE = process.env.PAY_BEFORE === "1";
const started = Date.now();
const say = (line: string): void => {
  console.log(`[pay-start] +${((Date.now() - started) / 1000).toFixed(1)}s ${values.label === undefined ? "" : `${values.label} `}${line}`);
};

type StartParts = {
  check(): "none" | undefined;
  away(): { hostId: string; since: number }[];
  admitted(hostIds: readonly string[], ms: number): Promise<boolean>;
  now(): number;
};
type Start = { refusal?: string; awayMs?: number; waitedMs?: number };
const chromeAtStart: (parts: StartParts) => Promise<Start> = BEFORE
  ? async (parts) => (parts.check() === undefined ? {} : { refusal: "none" })
  : ((await import("../../edge/src/box/chrome-start.ts")).chromeAtStart as unknown as (parts: StartParts) => Promise<Start>);

const module = await WebAssembly.compile(readFileSync(String(values.wasm)));
const me = await phone(Date.now(), module, "local");
// The head the extension pins is the account's second, as a paired phone's is: a view offer is checked against an account named by a head that is not the first.
extend(me, Date.now());
const pin = { head: encodeBase64url(me.heads.at(-1) ?? new Uint8Array()), account: encodeBase64url(me.account) };
const harness = new Harness({
  name: "pay-start",
  chrome: String(values.chrome),
  extension: String(values.extension),
  out: String(values.out),
  linkPort: LINK_PORT,
  debugPort: DEBUG_PORT,
  hostId: "chrome-pay-start",
  loopbackHosts: [HOST],
  hostRules: `MAP ${HOST} 127.0.0.1`,
  certificate: true,
});
const shop = new Shop(harness.tls ?? { key: Buffer.alloc(0), cert: Buffer.alloc(0) }, SHOP_PORT);
const world = new World(harness, me, "run-start", say);
const done = harness.done.bind(harness);
let watching: Watching | undefined;

interface Outcome {
  readonly name: string;
  readonly ok: boolean;
  readonly why: string[];
  readonly ms: number;
  readonly state: string;
  readonly intent: string;
  readonly confirms: number;
  readonly held: number;
  readonly pictures: number;
  readonly extra: Record<string, unknown>;
}
const results: Outcome[] = [];
let shotTaken = false;

/** The start check of a task asked to run in the person's Chrome, wired to the harness link as the edge's is wired to its own. */
function startCheck(): Promise<Start> {
  return chromeAtStart({
    check: () => (harness.linked ? undefined : "none"),
    away: () => (harness.linked ? [] : [{ hostId: "chrome-pay-start", since: harness.droppedAt }]),
    admitted: (_hostIds, ms) => harness.nextHello(ms),
    now: () => Date.now(),
  });
}

/** One purchase: a fresh load of the shop, the checkout read as the task reads it, the card store's ask, and the person's way with it. */
async function purchase(
  name: string,
  run: string,
  options: {
    readonly path: string;
    readonly expect: "paid" | "ended";
    readonly person: (requestId: string) => Promise<string[]>;
    readonly extra?: Record<string, unknown>;
  },
): Promise<Outcome> {
  const begin = Date.now();
  const why: string[] = [];
  say(`--- ${name}`);
  const seen = shop.intents.length;
  const calls = world.calls.length;
  const confirms = world.confirms.length;
  const events = shop.events.length;
  const pictures = watching?.frames ?? 0;
  await done("open", { url: `${SHOP}${options.path}` });
  for (let tries = 0; tries < 40 && shop.intents.length === seen; tries++) {
    await settle(250);
  }
  const intent = shop.intents.at(-1);
  if (shop.intents.length === seen || intent === undefined) {
    why.push("the shop made no PaymentIntent");
  }
  // The card field is Stripe's own iframe: it is read as the task reads it, once it has mounted.
  await settle(5000);
  const observed = await done("observe");
  const place = node(observed, "button", "Pay €");
  const read = readBoxCheckout(await done("checkout_read", { run, ...place }));
  if (read?.kind !== "certain") {
    throw new Error("the shop's checkout was not read as certain");
  }
  const asked = await world.edge.payments.ask(run, place, read, () => void world.handOvers.push(run));
  say(`ask -> ${typeof asked === "string" ? asked : "a request opened"}`);
  let state = "none";
  let requestId = "";
  let endedAt = 0;
  if (typeof asked === "string") {
    why.push(`the card store did not open a request: ${asked}`);
  } else {
    requestId = asked.requestId;
    why.push(...(await options.person(requestId)));
    state = await world.waitFor(requestId, options.expect === "paid" ? 100_000 : 90_000);
    endedAt = Date.now();
    say(`request ended ${state}`);
    const want = options.expect === "paid" ? "paid" : "handed";
    if (state !== want) {
      why.push(`the request ended ${state}, not ${want}`);
    }
  }
  const extra: Record<string, unknown> = { ...(options.extra ?? {}), requestId: requestId.slice(0, 8) };
  if (options.expect === "ended" && endedAt > 0) {
    // The task is told how it ended and is not marked as asking the person for anything: no hand-over, no clock to wait out.
    await settle(500);
    const told = world.outcomes.at(-1) ?? "";
    extra.told = told.slice(0, 60);
    if (!told.includes("Tell them in one line")) {
      why.push("the task was not told to tell the person how the payment ended");
    }
    if (told.includes("take over the browser")) {
      why.push("the task was still told to ask the person to take over");
    }
    if (world.handOvers.includes(run)) {
      why.push("the task was marked as asking after its payment ended");
    }
  }
  await settle(3000);
  const after = await done("observe").catch(() => "");
  const mine = world.calls.slice(calls);
  const held = mine.filter((each) => each.op === "pay_start" && each.outcome === "done").length;
  const sent = world.confirms.slice(confirms).filter((each) => each.pi === intent?.id);
  const stripe = intent === undefined ? "unknown" : await shop.status(intent.id);
  const clicks = shop.events.slice(events).filter((each) => each.includes("click") && each.includes("on pay")).length;
  say(`Stripe says ${stripe}; held ${held}, phone confirms ${sent.length}, presses on pay ${clicks}`);
  if (options.expect === "paid") {
    if (stripe !== "succeeded") {
      why.push(`Stripe says ${stripe}, not succeeded`);
    }
    if (sent.length !== 1) {
      why.push(`the phone sent ${sent.length} confirms, not one`);
    }
    if (held !== 1) {
      why.push(`the extension held ${held} confirms, not one`);
    }
    if (clicks < 1) {
      why.push("no press reached the Pay button");
    }
    if (!/Thank you for your order|Payment succeeded/i.test(after)) {
      why.push("the page does not show the thanks");
    }
  } else {
    if (stripe === "succeeded") {
      why.push("Stripe says succeeded for a payment that ended");
    }
    if (sent.length !== 0) {
      why.push(`the phone sent ${sent.length} confirms for a payment that ended`);
    }
  }
  if (watching !== undefined && watching.frames - pictures < 3) {
    why.push(`the view saw only ${watching.frames - pictures} pictures during the purchase`);
  }
  if (JSON.stringify([harness.results, observed, after, world.logs, world.outcomes, world.frames, shop.events]).includes(PERSONS_CARD.number)) {
    why.push("the person's card is in a result or log");
  }
  await harness.call("pay_end", { pay: world.lastPay });
  if (options.expect === "paid" && why.length === 0 && !shotTaken) {
    shotTaken = true;
    await harness.shot(`paid-${name}`, SHOP);
  }
  const outcome: Outcome = {
    name,
    ok: why.length === 0,
    why,
    ms: Date.now() - begin,
    state,
    intent: stripe,
    confirms: sent.length,
    held,
    pictures: (watching?.frames ?? 0) - pictures,
    extra,
  };
  results.push(outcome);
  say(`RESULT ${JSON.stringify(outcome)}`);
  harness.check(`${name}: ${why.length === 0 ? "as asked" : why.join("; ")}`, why.length === 0);
  return outcome;
}

/** The person's approval, after `afterMs`. */
async function approves(requestId: string, afterMs: number): Promise<string[]> {
  await settle(afterMs);
  const sent = await world.approve(requestId);
  say(`phone: approved -> ${sent}`);
  return sent === "sent" ? [] : [`the approval was ${sent}`];
}

/** The phone watching the task's tab: a view opened for the run, with a picture in hand. */
async function watch(view: string, run: string): Promise<string[]> {
  watching = new Watching(harness, me, run, sessionPk, say);
  return (await watching.open(view)) ? [] : [`the view ${view} showed no picture`];
}

let sessionPk = new Uint8Array();

function record(name: string, outcome: Outcome | undefined, why: string[]): void {
  if (outcome === undefined) {
    results.push({ name, ok: why.length === 0, why, ms: 0, state: "none", intent: "n/a", confirms: 0, held: 0, pictures: 0, extra: {} });
    harness.check(`${name}: ${why.length === 0 ? "as asked" : why.join("; ")}`, why.length === 0);
  }
}

const cases: Record<string, () => Promise<unknown>> = {
  s1: async () => {
    // The link drops, and the task starts at that instant. A start that only looks (the snapshot) finds no Chrome and the task goes to Sylo's own browser.
    harness.cutLink(CUT_SHORT_MS);
    const snapshot = harness.linked ? undefined : "none";
    const at = Date.now();
    const start = await startCheck();
    const backAfter = Date.now() - at;
    say(
      `start check: ${start.refusal === undefined ? "the Chrome is there" : `refused ${start.refusal}`} after ${backAfter}ms; the snapshot alone said ${snapshot ?? "ok"}`,
    );
    const why: string[] = [];
    if (snapshot !== "none") {
      why.push("the rig did not drop the link before the start");
    }
    if (start.refusal !== undefined) {
      why.push(`the start refused (${start.refusal}) though the Chrome was back within seconds`);
    }
    if (backAfter > 10_000) {
      why.push(`the Chrome took ${backAfter}ms to come back`);
    }
    const run = "run-s1";
    why.push(...(start.refusal === undefined ? await watch("v-s1", run) : []));
    if (why.length > 0 || start.refusal !== undefined) {
      record("s1", undefined, why);
      return;
    }
    await purchase("s1", run, {
      path: "/shop",
      expect: "paid",
      person: (id) => approves(id, PERSON_MS),
      extra: { backAfterMs: backAfter, waitedMs: start.waitedMs },
    });
    await watching?.close();
  },
  s2: async () => {
    const callsBefore = world.calls.length;
    const confirmsBefore = world.confirms.length;
    harness.cutLink(CUT_LONG_MS);
    const cutAt = Date.now();
    const start = await startCheck();
    const waited = Date.now() - cutAt;
    say(`start check: ${start.refusal === undefined ? "the Chrome is there" : `refused ${start.refusal}`} after ${waited}ms`);
    const why: string[] = [];
    if (start.refusal !== "none") {
      why.push(`the start did not refuse a Chrome that was away for a minute (${start.refusal ?? "none"})`);
    } else {
      // What the model reads: the refusal in true words, which leaves the person's choice standing.
      const refusal = chromeRefusal("none", [], { awayMs: start.awayMs });
      const hint = refusal.error.hint ?? "";
      say(`refusal: ${refusal.error.code}: ${hint.slice(0, 160)}`);
      if (hint.includes("never ask first")) {
        why.push("the refusal still says never ask first");
      }
      if (!/ask whether to wait or use Sylo's own browser/.test(hint) || !/never switch on your own/.test(hint)) {
        why.push("the refusal does not ask the person");
      }
      if (waited > 20_000) {
        why.push(`the start waited ${waited}ms, past its bound`);
      }
    }
    if (world.calls.length !== callsBefore || world.confirms.length !== confirmsBefore) {
      why.push("something was done in the Chrome or sent to Stripe while the person was being asked");
    }
    // The person says "wait for it": the Chrome comes back, and the purchase is made there.
    const back = await harness.nextHello(Math.max(1000, CUT_LONG_MS + 30_000 - (Date.now() - cutAt)));
    say(`the Chrome ${back ? `is back ${Math.round((Date.now() - cutAt) / 1000)}s after the cut` : "did not come back"}`);
    if (!back && !harness.linked) {
      why.push("the Chrome did not come back");
    }
    const run = "run-s2";
    if (why.length === 0) {
      why.push(...(await watch("v-s2", run)));
    }
    if (why.length > 0) {
      record("s2", undefined, why);
      return;
    }
    await purchase("s2", run, {
      path: "/shop",
      expect: "paid",
      person: (id) => approves(id, PERSON_MS),
      extra: { startWaitedMs: waited, startAwayMs: start.awayMs },
    });
    await watching?.close();
  },
  f1: async () => {
    const why = await watch("v-f1", "run-f1");
    if (why.length > 0) {
      record("f1", undefined, why);
      return;
    }
    const first = await purchase("f1-ended", "run-f1", { path: "/shop-dead", expect: "ended", person: (id) => approves(id, PERSON_MS) });
    // The person asks to buy it again: a new task, a new purchase, on a fresh page, not passed to the one that ended.
    const second = await purchase("f1-new", "run-f1-new", {
      path: "/shop",
      expect: "paid",
      person: (id) => approves(id, PERSON_MS),
      extra: { firstRequest: first.extra.requestId },
    });
    const distinct = first.extra.requestId !== second.extra.requestId;
    harness.check("f1: the new ask is a request of its own", distinct);
    await watching?.close();
  },
  t2: async () => {
    const why = await watch("v-t2", "run-t2");
    if (why.length > 0) {
      record("t2", undefined, why);
      return;
    }
    await purchase("t2-1", "run-t2", { path: "/shop", expect: "paid", person: (id) => approves(id, PERSON_MS) });
    await purchase("t2-2", "run-t2", { path: "/shop", expect: "paid", person: (id) => approves(id, PERSON_MS) });
    await watching?.close();
  },
};

let failure: unknown;
const timeout = setTimeout(() => harness.stop(), Number(process.env.PAY_TIMEOUT_MS ?? 1_300_000));
try {
  await harness.start();
  await harness.pin(pin);
  harness.heads = { account: pin.account, list: me.heads.map((each) => encodeBase64url(each)) };
  sessionPk = await harness.seedSession();
  for (const name of CASES) {
    const run = cases[name];
    if (run === undefined) {
      throw new Error(`no case ${name}`);
    }
    try {
      await run();
    } catch (error) {
      say(`case ${name} threw ${String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 500)}`);
      record(name, undefined, [`threw ${String(error)}`.slice(0, 300)]);
      await harness.call("pay_end", { pay: world.lastPay }).catch(() => undefined);
      await watching?.close().catch(() => undefined);
    }
    if (!harness.linked) {
      await harness.nextHello(90_000);
    }
  }
  clearTimeout(timeout);
} catch (error) {
  failure = error;
  say(`failed ${String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 600)}`);
} finally {
  say(`TABLE ${results.map((each) => `${each.name}=${each.ok ? "pass" : "FAIL"}(${Math.round(each.ms / 1000)}s)`).join(" ")}`);
  say(`worker log tail ${JSON.stringify(harness.workerLog.slice(-4)).slice(0, 700)}`);
  writeFileSync(
    join(String(values.out), "results.json"),
    JSON.stringify({ before: BEFORE, results, calls: world.calls, logs: world.logs, shop: shop.events }, null, 1),
  );
  shop.close();
  await harness.finish(failure);
}
