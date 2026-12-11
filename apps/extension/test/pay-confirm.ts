// The purchase the way staging does it, with nothing stood in for the parts that failed (payment-diag fix plan, item 6). Real Stripe.js at Stripe's public demo shop
// (stripe-payments-demo.appspot.com, test mode, Stripe's own test cards), the extension built from the branch under test in Chrome for Testing, over the
// Harness link; the edge is the REAL `Payments` of apps/edge/src/box/payments.ts (pay-confirm-edge.ts), and the phone approves and answers as a stand-in that
// takes as long as a person does. Each case is a purchase on a fresh page load; Stripe itself says whether the PaymentIntent was paid, and how often.
//   control   no gap between the offer and the approval (passes on any build: the rig itself)
//   decline   "Not now": the PaymentIntent stays requires_payment_method
//   A         a 2 minute gap between the offer and the start (the debugger parks and wakes in between)
//   B         the extension's link cut for 5 s between the offer and the start
//   C         the edge restarted between the offer and the start
//   D         two purchases in a row in the same session (D1, D2)
// Run: node --conditions=@sylo/source pay-confirm.ts --chrome <binary> --extension <dist> --wasm <sylo_crypto.wasm> --out <folder> [--cases control,A,...]
// (`dist` is built for this script's link: `node build.mjs --env local --edge ws://127.0.0.1:<PAY_LINK_PORT, 20580 by default>/ --wasm <sylo_crypto.wasm> --out <dist>`.)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readBoxCheckout } from "@sylo/protocol/box/ops";
import { PERSONS_CARD, World } from "./pay-confirm-edge.ts";
import { Harness, node, settle } from "./pay-harness.ts";
import { phone } from "./pay-phone.ts";

const { values } = parseArgs({
  options: {
    chrome: { type: "string" },
    extension: { type: "string" },
    wasm: { type: "string" },
    out: { type: "string" },
    shop: { type: "string" },
    cases: { type: "string" },
    label: { type: "string" },
  },
});
const SHOP = values.shop ?? "https://stripe-payments-demo.appspot.com/";
const RUN = "run-confirm";
const GAP_MS = Number(process.env.PAY_GAP_MS ?? 120_000);
const CUT_MS = Number(process.env.PAY_CUT_MS ?? 5000);
const PERSON_MS = 1500;
/** Jobs may share a host, so each takes its own pair of ports (the extension is built for the link port). */
const LINK_PORT = Number(process.env.PAY_LINK_PORT ?? 20580);
const DEBUG_PORT = LINK_PORT + 2;
const CASES = (values.cases ?? "control,decline,A,B,C,D").split(",");
const started = Date.now();
const say = (line: string): void => {
  console.log(`[pay-confirm] +${((Date.now() - started) / 1000).toFixed(1)}s ${values.label === undefined ? "" : `${values.label} `}${line}`);
};

const module = await WebAssembly.compile(readFileSync(String(values.wasm)));
const me = await phone(Date.now(), module, "local");
const pin = { head: encodeBase64url(me.heads.at(-1) ?? new Uint8Array()), account: encodeBase64url(me.account) };
const harness = new Harness({
  name: "pay-confirm",
  chrome: String(values.chrome),
  extension: String(values.extension),
  out: String(values.out),
  linkPort: LINK_PORT,
  debugPort: DEBUG_PORT,
  hostId: "chrome-pay-confirm",
});
const world = new World(harness, me, RUN, say);
const done = harness.done.bind(harness);

/** The PaymentIntents the shop's page made, read off its own network log over Chrome's debugging port (the page keeps its intent in a closure). */
class PageWatch {
  readonly intents: { id: string; secret: string }[] = [];
  readonly #watched = new Set<string>();

  async attach(port: number): Promise<void> {
    // Chrome's debugging port can answer late on a busy host; the list is asked for again before the case is given up.
    let list: { id: string; type: string; webSocketDebuggerUrl: string }[] = [];
    for (let tries = 1; ; tries++) {
      try {
        list = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())) as typeof list;
        break;
      } catch (error) {
        if (tries >= 5) {
          throw error;
        }
        say(`debug port list failed (${String(error)}), asking again`);
        await settle(3000);
      }
    }
    for (const target of list.filter((each) => each.type === "page" && !this.#watched.has(each.id))) {
      this.#watched.add(target.id);
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
      const wanted = new Set<string>();
      let next = 100;
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data)) as {
          id?: number;
          method?: string;
          params?: { requestId?: string; response?: { url?: string } };
          result?: { body?: string };
        };
        if (message.method === "Network.responseReceived" && message.params?.requestId !== undefined) {
          const url = new URL(message.params.response?.url ?? "http://x/");
          if (url.pathname === "/payment_intents") {
            wanted.add(message.params.requestId);
          }
        } else if (message.method === "Network.loadingFinished" && message.params?.requestId !== undefined && wanted.has(message.params.requestId)) {
          ws.send(JSON.stringify({ id: next++, method: "Network.getResponseBody", params: { requestId: message.params.requestId } }));
        } else if (message.id !== undefined && message.id >= 100 && message.result?.body !== undefined) {
          try {
            const made = JSON.parse(message.result.body) as { paymentIntent?: { id?: string; client_secret?: string } };
            if (made.paymentIntent?.id !== undefined && made.paymentIntent.client_secret !== undefined) {
              this.intents.push({ id: made.paymentIntent.id, secret: made.paymentIntent.client_secret });
            }
          } catch {
            // not the intent
          }
        }
      });
      ws.send(JSON.stringify({ id: 1, method: "Network.enable" }));
    }
  }
}
const watch = new PageWatch();

interface Outcome {
  readonly name: string;
  readonly ok: boolean;
  readonly why: string[];
  readonly ms: number;
  readonly state: string;
  readonly intent: string;
  readonly confirms: number;
  readonly held: number;
}
const results: Outcome[] = [];
let shotTaken = false;

let publishable = "";
async function intentStatus(intent: { id: string; secret: string }): Promise<string> {
  if (publishable === "") {
    publishable = ((await fetch(new URL("config", SHOP)).then((r) => r.json())) as { stripePublishableKey: string }).stripePublishableKey;
  }
  const lookup = await fetch(
    `https://api.stripe.com/v1/payment_intents/${intent.id}?${new URLSearchParams({ key: publishable, client_secret: intent.secret })}`,
  );
  return String(((await lookup.json()) as { status?: string }).status ?? `http ${lookup.status}`);
}

/** The person at the shop: a fresh load, the form filled, the checkout read as the task reads it, and the card store's ask. */
async function purchase(name: string, expect: "paid" | "declined", person: (requestId: string) => Promise<string[]>): Promise<Outcome> {
  const begin = Date.now();
  const why: string[] = [];
  say(`--- ${name}`);
  const seen = watch.intents.length;
  const calls = world.calls.length;
  const outcomes = world.outcomes.length;
  const confirms = world.confirms.length;
  // The page makes its PaymentIntent as it loads, so the watcher must be on its tab first. The first load may be in a tab the watcher did not know yet:
  // then it is attached and the shop opened once more.
  for (let load = 0; load < 2 && watch.intents.length === seen; load++) {
    await watch.attach(DEBUG_PORT);
    await done("open", { url: SHOP });
    await settle(8000);
    for (let tries = 0; tries < 12 && watch.intents.length === seen; tries++) {
      await settle(500);
    }
  }
  const intent = watch.intents.at(-1);
  if (watch.intents.length === seen || intent === undefined) {
    why.push("the shop made no PaymentIntent");
  }
  const filled = [
    ["Name", "Ana Example"],
    ["Email", "ana@example.com"],
    ["Address", "1 Example Street"],
    ["City", "Springfield"],
    ["State", "CA"],
    ["ZIP", "94110"],
  ] as const;
  for (const [field, text] of filled) {
    await done("type", { ...node(await done("observe"), "textbox", field), text });
  }
  const observed = await done("observe");
  const place = node(observed, "button", "Pay €");
  const read = readBoxCheckout(await done("checkout_read", { run: RUN, ...place }));
  if (read?.kind !== "certain") {
    throw new Error("the demo's checkout was not read as certain");
  }
  const asked = await world.edge.payments.ask(RUN, place, read, () => void world.handOvers.push(RUN));
  say(`ask -> ${typeof asked === "string" ? asked : "a request opened"}`);
  let state = "none";
  if (typeof asked === "string") {
    why.push(`the card store did not open a request: ${asked}`);
  } else {
    const early = await person(asked.requestId);
    why.push(...early);
    state = await world.waitFor(asked.requestId, early.length > 0 ? 8000 : expect === "paid" ? 100_000 : 20_000);
    say(`request ended ${state}`);
    if (state !== expect) {
      why.push(
        `the request ended ${state}, not ${expect}${world.states.get(asked.requestId) === state ? "" : ` (last seen ${world.states.get(asked.requestId) ?? "never"})`}`,
      );
    }
  }
  await settle(3000);
  const after = await done("observe").catch(() => "");
  const mine = world.calls.slice(calls);
  const held = mine.filter((each) => each.op === "pay_start" && each.outcome === "done").length;
  const sent = world.confirms.slice(confirms).filter((each) => each.pi === intent?.id);
  const stripe = intent === undefined ? "unknown" : await intentStatus(intent);
  say(`Stripe says ${stripe}; held ${held}, phone confirms ${sent.length}`);
  if (expect === "paid") {
    if (stripe !== "succeeded") {
      why.push(`Stripe says ${stripe}, not succeeded`);
    }
    if (sent.length !== 1) {
      why.push(`the phone sent ${sent.length} confirms, not one`);
    }
    if (held !== 1) {
      why.push(`the extension held ${held} confirms, not one`);
    }
    if (!/We just sent your receipt|Thank you|Payment (?:successful|complete)/i.test(after)) {
      why.push("the page does not show the thanks");
    }
  } else {
    if (stripe !== "requires_payment_method") {
      why.push(`Stripe says ${stripe}, not requires_payment_method`);
    }
    if (sent.length !== 0) {
      why.push(`the phone sent ${sent.length} confirms after "Not now"`);
    }
  }
  const leaked = JSON.stringify([harness.results, observed, after, world.logs, world.outcomes.slice(outcomes), world.frames]).includes(PERSONS_CARD.number);
  if (leaked) {
    why.push("the person's card is in a result or log");
  }
  // Whatever the purchase left pending in the extension ends here, so the next case starts clean.
  await harness.call("pay_end", { pay: world.lastPay });
  if (expect === "paid" && why.length === 0 && !shotTaken) {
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
  };
  results.push(outcome);
  say(`RESULT ${JSON.stringify(outcome)}`);
  harness.check(`${name}: ${why.length === 0 ? "paid exactly once as asked" : why.join("; ")}`, why.length === 0);
  return outcome;
}

/** The person's approval, after `afterMs`. */
async function approves(requestId: string, afterMs: number): Promise<string[]> {
  await settle(afterMs);
  const sent = await world.approve(requestId);
  say(`phone: approved -> ${sent}`);
  return sent === "sent" ? [] : [`the approval was ${sent === "refused" ? "refused: the edge found no such request" : "for a request the phone never saw"}`];
}

const cases: Record<string, () => Promise<unknown>> = {
  control: () => purchase("control", "paid", (id) => approves(id, PERSON_MS)),
  decline: () =>
    purchase("decline", "declined", async (id) => {
      await settle(PERSON_MS);
      world.decline(id);
      return [];
    }),
  A: () => purchase("A", "paid", (id) => approves(id, GAP_MS)),
  B: () =>
    purchase("B", "paid", async (id) => {
      const back = harness.linkBack();
      const cutAt = Date.now();
      harness.cutLink(CUT_MS);
      say(`link cut for ${CUT_MS}ms`);
      const returned = await Promise.race([back.then(() => true), settle(90_000).then(() => false)]);
      say(`link ${returned ? `back after ${Date.now() - cutAt}ms` : "did not come back in 90 s"}`);
      return [...(returned ? [] : ["the extension's link did not come back"]), ...(await approves(id, PERSON_MS))];
    }),
  C: () =>
    purchase("C", "paid", async (id) => {
      await world.restart();
      return approves(id, PERSON_MS);
    }),
  D: async () => {
    await purchase("D1", "paid", (id) => approves(id, PERSON_MS));
    await purchase("D2", "paid", (id) => approves(id, PERSON_MS));
  },
};

let failure: unknown;
const timeout = setTimeout(() => harness.stop(), 1_300_000);
try {
  await harness.start();
  await harness.pin(pin);
  for (const name of CASES) {
    const run = cases[name];
    if (run === undefined) {
      throw new Error(`no case ${name}`);
    }
    try {
      await run();
    } catch (error) {
      say(`case ${name} threw ${String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 500)}`);
      results.push({ name, ok: false, why: [`threw ${String(error)}`.slice(0, 300)], ms: 0, state: "none", intent: "unknown", confirms: 0, held: 0 });
      harness.check(`${name}: threw`, false);
      await harness.call("pay_end", { pay: world.lastPay }).catch(() => undefined);
    }
  }
  clearTimeout(timeout);
} catch (error) {
  failure = error;
  say(`failed ${String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 600)}`);
} finally {
  say(`TABLE ${results.map((each) => `${each.name}=${each.ok ? "pass" : "FAIL"}(${Math.round(each.ms / 1000)}s)`).join(" ")}`);
  say(`worker log tail ${JSON.stringify(harness.workerLog.slice(-4)).slice(0, 700)}`);
  writeFileSync(join(String(values.out), "results.json"), JSON.stringify({ results, calls: world.calls, logs: world.logs }, null, 1));
  await harness.finish(failure);
}
