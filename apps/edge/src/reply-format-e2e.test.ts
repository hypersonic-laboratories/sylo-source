// biome-ignore-all lint/security/noSecrets: the replies below are plain sentences and a made-up password.
// What a person reads under a lab reply, end to end in workerd as deployed: their message, the real command line and its handlers, the pages the work saw, the reply writer and the
// message a device receives, with only the network scripted (the model, the web search and the pages `sylo web read` fetches). The seams a unit test hands its inputs across are crossed
// here by the code itself: a source line under a reply that used the web, a failed task told in two sentences, and one message for a password the person typed.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, isIntakeCall, type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { CAPS, CAPS_MINOR, MAX_HELLO_CAPS } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { VAULT_SHEET_MINOR, type VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proactiveWords } from "./proactive-words.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";
import { VaultRequestDesk } from "./vault-requests.ts";

const world = vi.hoisted(() => ({
  model: undefined as StreamFn | undefined,
  results: [] as { title: string; url: string; snippet: string }[],
  pages: new Map<string, { title: string; text: string }>(),
  fetched: [] as string[],
  /** The claim check's model, when a test scripts it (`judge`): it answers `{"unbacked":true}` to every reply it is asked about, and keeps what it was asked. */
  judged: [] as string[],
  judge: false,
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => world.model,
  labelModel: () =>
    world.judge
      ? (request: { readonly system: string; readonly user: string }) => {
          const claim = request.system.startsWith("You check one text a person's Sylo just sent them");
          if (claim) {
            world.judged.push(request.user);
          }
          return Promise.resolve({ costUsd: 0, ...(claim ? { text: '{"unbacked":true}' } : {}) });
        }
      : undefined,
}));
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({ search: (): Promise<SearchResult[]> => Promise.resolve(world.results) }),
}));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  world.model = undefined;
  world.results = [];
  world.pages.clear();
  world.fetched = [];
  world.judged = [];
  world.judge = false;
});

const WAIT_MS = 25_000;
const TEST_MS = 90_000;
let counter = 0;

/** The pages `sylo web read` fetches: the fixtures above, as an ordinary page. */
function servePages(): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    const page = world.pages.get(request.url);
    if (page === undefined) {
      return real(input, init);
    }
    world.fetched.push(request.url);
    return Promise.resolve(
      new Response(`<html><head><title>${page.title}</title></head><body><main><h1>${page.title}</h1><p>${page.text}</p></main></body></html>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
  });
}

function served(url: string, title: string, text = "The details are on this page, in plain words, as the site wrote them."): void {
  world.pages.set(url, { title, text });
}

function listed(...items: readonly { title: string; url: string }[]): void {
  world.results = items.map((item) => ({ ...item, snippet: `${item.title}: what the page says in short.` }));
}

/** Routes each model call to the script for the work it is: the person's turn (and the turn that tells a task's result), or a task by the start of its title. */
function route(turn: ScriptedModel, tasks: Readonly<Record<string, ScriptedModel>> = {}, intake?: object): void {
  // The intake call (the background model's structured read of the person's message) is answered from `intake` when a test scripts it; otherwise with nothing.
  const reading = intake === undefined ? undefined : scriptedModel([], { text: [JSON.stringify(intake)] }, { answersIntake: true });
  world.model = (model, context, options) => {
    if (reading !== undefined && isIntakeCall(context.messages)) {
      return reading.streamFn(model, context, options);
    }
    const asked = firstAsked(context.messages);
    const task = asked.startsWith("Your task:") ? Object.entries(tasks).find(([title]) => asked.startsWith(`Your task: ${title}`)) : undefined;
    return (task?.[1] ?? turn).streamFn(model, context, options);
  };
}

interface Opened {
  readonly user: string;
  readonly device: Device;
}

async function open(kind?: "phone", minor = CAPS_MINOR, again?: string): Promise<Opened> {
  const user = again ?? `reply-format-e2e-${++counter}`;
  servePages();
  const device = await connect(user, modes, kind);
  // A current app: every named capability, so the replies are drawn and told as they are on a phone.
  const caps = Object.entries(CAPS)
    .filter(([, cap]) => "what" in cap)
    .map(([name]) => name)
    .slice(0, MAX_HELLO_CAPS);
  await device.open(0, minor, "test/1.0", caps);
  await device.drain();
  return { user, device };
}

type SyloMessage = Extract<Extract<ServerFrame, { type: "message" }>, { from: "sylo" }>;

const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const syloMessages = (device: Device): SyloMessage[] => framesOf(device).flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));
const deleted = (device: Device): Set<number> => new Set(framesOf(device).flatMap((frame) => (frame.type === "message_deleted" ? [frame.message] : [])));
/** What is on the thread now: the messages of Sylo's the person has not seen deleted, in order. */
const standing = (device: Device): SyloMessage[] => syloMessages(device).filter((message) => !deleted(device).has(message.seq));

async function idle(device: Device): Promise<void> {
  await vi.waitFor(
    () =>
      expect(
        framesOf(device)
          .filter((frame) => frame.type === "presence")
          .at(-1),
      ).toMatchObject({ state: "idle" }),
    { timeout: WAIT_MS },
  );
}

/** Sends a message and waits until Sylo has said something and gone idle, the model having been called `calls` times at least. */
async function say(device: Device, text: string, scripted: ScriptedModel, calls: number, then = 1): Promise<void> {
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(calls), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(standing(device).length).toBeGreaterThanOrEqual(then), { timeout: WAIT_MS });
  await idle(device);
  // Anything late (a task's result told, a notice) has its time to arrive.
  await new Promise((resolve) => setTimeout(resolve, 600));
}

// the trailer is the closing paragraph of only links
const TRAILER = /\n\n((?:\[(?:\\.|[^\]\\\n])*\]\([^)\s]*\)(?:, |$))+)$/u;
const wordsOf = (text: string): string => text.replace(TRAILER, "");
const trailerOf = (text: string): string | undefined => text.match(TRAILER)?.[1];

describe("the sources under a reply that used the web", () => {
  it("names the page it read, under the closing words, and no page, address or source line in the words (Seahawks)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    listed({ title: "Seahawks scores", url: "https://example.com/seahawks/scores" }, { title: "NFL standings", url: "https://example.com/nfl/standings" });
    served("https://example.com/seahawks/scores", "Seahawks Game Results");
    const scripted = scriptedModel([
      { commands: ['sylo web search --query "Seahawks score last night"'] },
      { commands: ["sylo web read --url https://example.com/seahawks/scores"] },
      { text: ["The Seahawks won 27 to 20 last night, per the team's site [Seahawks schedule](https://example.com/seahawks/scores)."] },
    ]);
    route(scripted);
    await say(device, "did the Seahawks win last night", scripted, 3);
    const said = standing(device);
    expect(said).toHaveLength(1);
    const text = said[0]?.text ?? "";
    expect(wordsOf(text)).toBe("The Seahawks won 27 to 20 last night, per the team's site.");
    expect(text).not.toContain("Seahawks schedule");
    expect(trailerOf(text)).toBe("[Seahawks Game Results](https://example.com/seahawks/scores)");
    expect(text.endsWith(")")).toBe(true);
  });

  it("names the first three pages a search listed when the work only searched (NYC)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    listed(
      { title: "Open container law", url: "https://example.com/nyc/open-container" },
      { title: "NYC administrative code", url: "https://example.com/nyc/code" },
      { title: "Park rules", url: "https://example.com/nyc/parks" },
      { title: "Fourth result", url: "https://example.com/nyc/fourth" },
    );
    const scripted = scriptedModel([
      { commands: ['sylo web search --query "NYC open container law paper bag"'] },
      { text: ["No. Drinking from a paper bag in public is still an open container violation in New York City."] },
    ]);
    route(scripted);
    await say(device, "Is it legal to drink beer from a paper bag in NYC? Open container rules?", scripted, 2);
    const text = standing(device)[0]?.text ?? "";
    expect(standing(device)).toHaveLength(1);
    expect(trailerOf(text)).toBe(
      "[Open container law](https://example.com/nyc/open-container), [NYC administrative code](https://example.com/nyc/code), [Park rules](https://example.com/nyc/parks)",
    );
  });

  it("names nothing under a reply that used no web (sky)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    const scripted = scriptedModel([{ text: ["Air scatters blue light more than red, so the sky looks blue."] }]);
    route(scripted);
    await say(device, "why is the sky blue", scripted, 1);
    expect(standing(device).map((message) => message.text)).toEqual(["Air scatters blue light more than red, so the sky looks blue."]);
  });

  it("puts the trailer under the last message of a long reply only, and cuts a source line the model wrote in the first (long)", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open();
    listed({ title: "Lease or buy guide", url: "https://example.com/cars/lease" });
    served("https://example.com/cars/lease", "Lease or buy guide");
    const first = "Lease if you want a new car every few years and low monthly cost.\n\n[Lease or buy guide](https://example.com/cars/lease)";
    const second = "Buy if you keep cars long, drive a lot, or want no mileage limit.";
    const third = "Run your own numbers: monthly cost, years kept, and what the car is worth at the end.";
    const scripted = scriptedModel([
      { commands: ['sylo web search --query "lease or buy a car"'] },
      { commands: ["sylo web read --url https://example.com/cars/lease"] },
      { text: [first, "\n\n\n", second, "\n\n\n", third] },
    ]);
    route(scripted);
    await say(device, "should I lease or buy a car? give me a real answer", scripted, 3);
    const texts = standing(device).map((message) => message.text);
    expect(texts.length).toBeGreaterThanOrEqual(1);
    expect(texts.slice(0, -1).some((text) => trailerOf(text) !== undefined)).toBe(false);
    expect(texts.filter((text) => trailerOf(text) !== undefined).length).toBe(1);
    expect(texts.at(-1)).toMatch(/\n\n\[Lease or buy guide\]\(https:\/\/example\.com\/cars\/lease\)$/);
  });
});

describe("the sources under what a task found", () => {
  const Start = (title: string, brief: string): string => `sylo task start --title "${title}" --brief "${brief}"`;

  it("names the pages the task's work saw under the reply that tells its result (Vertuo)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    listed({ title: "Descaling the Vertuo", url: "https://example.com/vertuo/descale" });
    served("https://example.com/vertuo/descale", "Descaling your Vertuo Next");
    const turn = scriptedModel([
      { commands: [Start("Descaling a Vertuo", "Find how to descale a Nespresso Vertuo Next.")] },
      { text: ["On it."] },
      { text: ["Run the descaling cycle: fill the tank with the solution, hold the button for three seconds and wait for the light to stop."] },
    ]);
    const task = scriptedModel([
      { commands: ['sylo web search --query "descale Nespresso Vertuo Next"'] },
      { commands: ["sylo web read --url https://example.com/vertuo/descale"] },
      { text: ["Fill the tank with the descaling solution, hold the button for three seconds, then wait for the light to stop."] },
    ]);
    route(turn, { "Descaling a Vertuo": task });
    await say(device, "how do I descale a Nespresso Vertuo", turn, 2, 2);
    await vi.waitFor(() => expect(standing(device).some((message) => trailerOf(message.text) !== undefined)).toBe(true), { timeout: WAIT_MS });
    const told = standing(device).filter((message) => trailerOf(message.text) !== undefined);
    expect(told).toHaveLength(1);
    expect(trailerOf(told[0]?.text ?? "")).toBe("[Descaling your Vertuo Next](https://example.com/vertuo/descale)");
    expect(standing(device).at(-1)?.text).toBe(told[0]?.text);
  });

  it("keeps the links of a task asked to bring them, and names the pages besides (with links)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    listed({ title: "Allbirds Wool Runner", url: "https://example.com/allbirds/wool-runner" });
    served("https://example.com/allbirds/wool-runner", "Allbirds Wool Runner, EU 43");
    const turn = scriptedModel([
      { commands: [Start("Allbirds Wool Runners", "Find Allbirds Wool Runners in EU 43, best price, with links. Do not buy.")] },
      { text: ["On it."] },
      { text: ["The best price is 89 euros at [Allbirds](https://example.com/allbirds/wool-runner), in EU 43."] },
    ]);
    const task = scriptedModel([
      { commands: ['sylo web search --query "Allbirds Wool Runners EU 43"'] },
      { commands: ["sylo web read --url https://example.com/allbirds/wool-runner"] },
      { text: ["The best price is 89 euros at [Allbirds](https://example.com/allbirds/wool-runner), in EU 43."] },
    ]);
    const ask = "Find me Allbirds Wool Runners in EU 43, best price, with links. Do not buy.";
    route(turn, { "Allbirds Wool Runners": task }, { ack: "", items: [{ words: ask, route: "answer", wants: "done" }], links: true });
    await say(device, ask, turn, 2, 2);
    await vi.waitFor(() => expect(standing(device).some((message) => trailerOf(message.text) !== undefined)).toBe(true), { timeout: WAIT_MS });
    const told = standing(device).filter((message) => trailerOf(message.text) !== undefined);
    expect(told).toHaveLength(1);
    expect(wordsOf(told[0]?.text ?? "")).toContain("[Allbirds](https://example.com/allbirds/wool-runner)");
    expect(trailerOf(told[0]?.text ?? "")).toBe("[Allbirds Wool Runner, EU 43](https://example.com/allbirds/wool-runner)");
  });
});

describe("what the reply names comes from the work's own record", () => {
  const Start = (title: string, brief: string): string => `sylo task start --title "${title}" --brief "${brief}"`;

  it("a turn whose object restarts before its closing words still ends with the trailer (restart)", { timeout: TEST_MS }, async () => {
    const { user, device } = await open();
    listed({ title: "Descaling the Vertuo", url: "https://example.com/vertuo/descale" });
    served("https://example.com/vertuo/descale", "Descaling your Vertuo Next");
    const before = scriptedModel([
      { commands: ['sylo web search --query "descale Nespresso Vertuo Next"'] },
      { commands: ["sylo web read --url https://example.com/vertuo/descale"] },
      { text: [], stall: true },
    ]);
    route(before);
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "how do I descale a Nespresso Vertuo" });
    await vi.waitFor(() => expect(before.calls.length).toBeGreaterThanOrEqual(3), { timeout: WAIT_MS });
    // A deploy: the object restarts, and what it held in memory is gone; the turn goes on from its checkpoint.
    const after = scriptedModel([
      { text: ["Run the descaling cycle: fill the tank with the solution, hold the button for three seconds and wait for the light to stop."] },
    ]);
    route(after);
    await abortAllDurableObjects();
    const again = await open(undefined, CAPS_MINOR, user);
    await vi.waitFor(() => expect(standing(again.device).some((message) => message.text.includes("Run the descaling cycle"))).toBe(true), { timeout: WAIT_MS });
    const told = standing(again.device).filter((message) => message.text.includes("Run the descaling cycle"));
    expect(told).toHaveLength(1);
    expect(trailerOf(told[0]?.text ?? "")).toBe("[Descaling your Vertuo Next](https://example.com/vertuo/descale)");
  });

  it("a task whose object restarts mid-work tells both pages it read (report pages)", { timeout: TEST_MS }, async () => {
    const { user, device } = await open();
    listed({ title: "Descaling the Vertuo", url: "https://example.com/vertuo/descale" }, { title: "Vertuo manual", url: "https://example.com/vertuo/manual" });
    served("https://example.com/vertuo/descale", "Descaling your Vertuo Next");
    served("https://example.com/vertuo/manual", "The Vertuo Next manual");
    const turn = scriptedModel([
      { commands: [Start("Descaling a Vertuo", "Find how to descale a Nespresso Vertuo Next.")] },
      { text: ["On it."] },
      { text: ["Run the descaling cycle."] },
    ]);
    const first = scriptedModel([
      { commands: ["sylo web read --url https://example.com/vertuo/descale"] },
      { commands: ["sylo web read --url https://example.com/vertuo/manual"] },
      { text: [], stall: true },
    ]);
    route(turn, { "Descaling a Vertuo": first });
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "how do I descale a Nespresso Vertuo" });
    await vi.waitFor(() => expect(first.calls.length).toBeGreaterThanOrEqual(3), { timeout: WAIT_MS });
    const resumed = scriptedModel([
      { text: ["Fill the tank with the descaling solution, hold the button for three seconds, then wait for the light to stop."] },
    ]);
    route(turn, { "Descaling a Vertuo": resumed });
    await abortAllDurableObjects();
    const again = await open(undefined, CAPS_MINOR, user);
    await vi.waitFor(() => expect(standing(again.device).some((message) => trailerOf(message.text) !== undefined)).toBe(true), { timeout: WAIT_MS });
    const told = standing(again.device).filter((message) => trailerOf(message.text) !== undefined);
    expect(told).toHaveLength(1);
    expect(trailerOf(told[0]?.text ?? "")).toBe(
      "[Descaling your Vertuo Next](https://example.com/vertuo/descale), [The Vertuo Next manual](https://example.com/vertuo/manual)",
    );
  });

  const shoes = (links: boolean, ask: string) => async (): Promise<readonly string[]> => {
    const { device } = await open();
    listed({ title: "Allbirds Wool Runner", url: "https://example.com/allbirds/wool-runner" });
    served("https://example.com/allbirds/wool-runner", "Allbirds Wool Runner, EU 43");
    const turn = scriptedModel([
      { commands: [Start("Allbirds Wool Runners", "Find Allbirds Wool Runners in EU 43, best price. Do not buy.")] },
      { text: ["On it."] },
      { text: ["Done."] },
    ]);
    const task = scriptedModel([
      { commands: ['sylo web search --query "Allbirds Wool Runners EU 43"'] },
      { commands: ["sylo web read --url https://example.com/allbirds/wool-runner"] },
      { text: ["The best price is 89 euros at [Allbirds](https://example.com/allbirds/wool-runner), in EU 43."] },
    ]);
    route(turn, { "Allbirds Wool Runners": task }, { ack: "", items: [{ words: ask, route: "answer", wants: "done" }], ...(links ? { links: true } : {}) });
    await say(device, ask, turn, 2, 2);
    await vi.waitFor(() => expect(standing(device).some((message) => trailerOf(message.text) !== undefined)).toBe(true), { timeout: WAIT_MS });
    return [
      ...standing(device)
        .filter((message) => trailerOf(message.text) !== undefined)
        .map((message) => message.text),
      task.calls[0]?.messages.map(textOf).join("\n") ?? "",
    ];
  };

  it("keeps the task's links where the intake read says the person wanted them, and tells the task so (links true)", { timeout: TEST_MS }, async () => {
    const [told, brief] = await shoes(true, "Find me Allbirds Wool Runners in EU 43, best price, with the link to each. Do not buy.")();
    expect(wordsOf(told ?? "")).toContain("[Allbirds](https://example.com/allbirds/wool-runner)");
    expect(trailerOf(told ?? "")).toBe("[Allbirds Wool Runner, EU 43](https://example.com/allbirds/wool-runner)");
    expect(brief).toContain("They want the link to each thing: write it beside the thing it is for.");
  });

  it("cuts them where the read says no, though the person's message has the word links in it: no pattern decides (links false)", {
    timeout: TEST_MS,
  }, async () => {
    const [told, brief] = await shoes(false, "Find me Allbirds Wool Runners in EU 43, best price. Don't bother with links. Do not buy.")();
    expect(wordsOf(told ?? "")).not.toContain("](https://example.com/allbirds/wool-runner)");
    expect(trailerOf(told ?? "")).toBe("[Allbirds Wool Runner, EU 43](https://example.com/allbirds/wool-runner)");
    expect(brief).not.toContain("They want the link to each thing");
  });
});

describe("a task that could not do it", () => {
  it("is told in its own closing words as written, with no failure line from code and no source after (F7)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    const mechanics = "I opened the site. I clicked the sign in button. The page asked for a password. I tried the account page and it showed a login again.";
    const turn = scriptedModel([
      { commands: ['sylo task start --browser --title "Last order at the test shop" --brief "Sign in at sauce-demo.myshopify.com and show the last order."'] },
      { text: ["On it."] },
      { text: [`I couldn't see your last order. ${mechanics}`] },
    ]);
    const task = scriptedModel([
      { commands: ["sylo browser open --url https://sauce-demo.myshopify.com/account"] },
      { commands: ["sylo browser open --url https://sauce-demo.myshopify.com/account/login"] },
      { text: [`The sign in failed. ${mechanics}`] },
    ]);
    route(turn, { "Last order at the test shop": task });
    await say(device, "On the test shop sauce-demo.myshopify.com, sign in to my account and show my last order.", turn, 2, 2);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const said = standing(device).map((message) => message.text);
    // No code writes the failure: the task's own closing words reach the person as written (the loop sets no rule on a reply).
    expect(said.filter((text) => text.startsWith("I couldn't finish"))).toEqual([]);
    expect(said).toContain(`The sign in failed. ${mechanics}`);
    expect(said.some((text) => trailerOf(text) !== undefined)).toBe(false);
  });
});

describe("a task whose browser never worked, though another command did", () => {
  it("is told in its own closing words as written, with the page it read as its one source (F7 with a web read that worked)", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open();
    served("https://example.com/order", "Last order");
    const four = "I opened the site. I clicked the sign in button. The page asked for a password. I read the order page instead and it showed a number.";
    const turn = scriptedModel([
      { commands: ['sylo task start --browser --title "Last order at the test shop" --brief "Sign in at sauce-demo.myshopify.com and show the last order."'] },
      { text: ["On it."] },
      { text: [`I couldn't see your last order. ${four}`] },
    ]);
    const task = scriptedModel([
      { commands: ["sylo browser open --url https://sauce-demo.myshopify.com/account"] },
      { commands: ["sylo web read --url https://example.com/order"] },
      { text: [`The sign in failed. ${four}`] },
    ]);
    route(turn, { "Last order at the test shop": task });
    await say(device, "On the test shop sauce-demo.myshopify.com, sign in to my account and show my last order.", turn, 2, 2);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const said = standing(device).map((message) => message.text);
    // No code writes the failure: the task's own closing words reach the person as written.
    expect(said.filter((text) => text.startsWith("I couldn't finish"))).toEqual([]);
    // The page the task did read is its one source, last, after its words as written.
    expect(said.filter((text) => text.startsWith(`The sign in failed. ${four}`) && trailerOf(text) === "[Last order](https://example.com/order)")).toHaveLength(
      1,
    );
  });
});

describe("a reply that only read something is never taken back", () => {
  const answer = `${PAST_HOLD}Leasing keeps the payment low and ends with a choice; buying costs more each month and leaves you an asset to sell.`;

  it("keeps a long answer after a notes search that found nothing, and never asks the claim check (lease or buy)", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    world.judge = true;
    const turn = scriptedModel([
      { commands: ['sylo note search --query "car lease"'] },
      { text: [answer] },
      { text: ["The notes searches only looked things up just now."] },
    ]);
    route(turn);
    await say(device, "should I lease or buy a car? give me a proper answer", turn, 2, 1);
    expect(world.judged).toEqual([]);
    const said = standing(device).map((message) => message.text);
    expect(said.join("\n")).toContain("Leasing keeps the payment low");
    expect(said.join("\n")).not.toContain("only looked");
    expect(turn.calls).toHaveLength(2);
  });

  it("keeps the answer after an act too, when the check calls a claim in it unbacked: the follow-up speaks of the act, the answer stays", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open();
    world.judge = true;
    const turn = scriptedModel([
      { commands: ['sylo note add --text "Lease quotes to compare"'] },
      { text: [`${answer} I saved your lease quotes note.`] },
      { text: ["Saved the note about lease quotes."] },
    ]);
    route(turn);
    await say(device, "should I lease or buy a car? and note that I need lease quotes", turn, 2, 1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(
      standing(device)
        .map((message) => message.text)
        .join("\n"),
    ).toContain("Leasing keeps the payment low");
    expect(framesOf(device).filter((frame) => frame.type === "message_deleted")).toEqual([]);
  });
});

describe("a password typed into the chat", () => {
  const Canary = "Hunter2!xyz";
  const Ask = `Save my login for example.com, user test@example.com password ${Canary}`;
  const Them = proactiveWords("en");

  function requests(device: Device): VaultRequestFrame[] {
    return framesOf(device).flatMap((frame) => (frame.type === "vault_request" ? [frame] : []));
  }

  function scripted(): ScriptedModel {
    return scriptedModel([
      { text: ["Saved your login for example.com. Waiting on your device."] },
      { commands: ["sylo vault login-add --site example.com --username test@example.com"] },
      { text: ["I've opened it on your phone."] },
    ]);
  }

  it("gets one message, true at every moment, from a device that has never answered; the model's words and its own Vault request add none", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open("phone", VAULT_SHEET_MINOR);
    const model = scripted();
    route(model);
    device.send({ type: "send", clientMessageId: "pw-1", text: Ask });
    await vi.waitFor(() => expect(requests(device).length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    // No turn answers the message: the model is never asked for words that could say it opened, or saved, or kept.
    expect(model.calls).toHaveLength(0);
    const before = standing(device).map((message) => message.text);
    expect(before).toEqual([Them.vaultSent("phone")]);
    expect(before[0]).not.toMatch(/opened|saved|kept/iu);
    expect(requests(device)).toHaveLength(1);
    // The device then says it cannot check it is the person: that same message becomes the one that says so.
    const request = requests(device)[0];
    device.send({ type: "vault_answer", requestId: request?.requestId ?? "", outcome: "unable" });
    await vi.waitFor(() => expect(standing(device).map((message) => message.text)).toEqual([Them.vaultUnconfirmed]), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(standing(device).map((message) => message.text)).toEqual([Them.vaultUnconfirmed]);
    expect(new Set(requests(device).map((each) => each.requestId)).size).toBe(1);
    const everything = JSON.stringify(framesOf(device)) + model.calls.flatMap((call) => call.wire.map(textOf)).join("\n");
    expect(everything).not.toContain(Canary);
  });
  it("from a device that confirmed one before, the one message says it was sent, and an answer of done adds no message", { timeout: TEST_MS }, async () => {
    const { device } = await open("phone", VAULT_SHEET_MINOR);
    const model = scripted();
    route(model);
    device.send({ type: "send", clientMessageId: "pw-first", text: Ask });
    await vi.waitFor(() => expect(requests(device).length).toBe(1), { timeout: WAIT_MS });
    device.send({ type: "vault_answer", requestId: requests(device)[0]?.requestId ?? "", outcome: "done" });
    await vi.waitFor(() => expect(requests(device).some((request) => request.state === "done")).toBe(true), { timeout: WAIT_MS });
    device.send({ type: "send", clientMessageId: "pw-second", text: `And my login for example.org, user other@example.com password ${Canary}2` });
    await vi.waitFor(() => expect(requests(device).filter((request) => request.state === "open")).toHaveLength(2), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(standing(device).map((message) => message.text)).toEqual([Them.vaultSent("phone"), Them.vaultSent("phone")]);
    expect(new Set(standing(device).map((message) => message.messageId)).size).toBe(2);
    expect(model.calls).toHaveLength(0);
    expect(JSON.stringify(framesOf(device))).not.toContain(Canary);
  });
  it("whose Add a login never reached a device says so, never that it was sent", { timeout: TEST_MS }, async () => {
    const { device } = await open("phone", VAULT_SHEET_MINOR);
    const model = scriptedModel([{ text: ["It didn't open on any of your devices."] }]);
    route(model);
    vi.spyOn(VaultRequestDesk.prototype, "ask").mockRejectedValueOnce(new Error("storage went away"));
    device.send({ type: "send", clientMessageId: "pw-throws", text: Ask });
    await vi.waitFor(() => expect(standing(device).length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(standing(device).map((message) => message.text)).toEqual([Them.vaultUnavailable]);
    expect(requests(device)).toEqual([]);
    expect(model.calls).toHaveLength(0);
    // A later turn reads, beside the password message, that nothing opened: never that a form is open on their device.
    await say(device, "Did it open?", model, 1, 2);
    const wire = model.calls.flatMap((call) => call.wire.map(textOf)).join("\n");
    expect(wire).toContain("No device of theirs could show Add a login");
    expect(wire).not.toContain("Add a login is open on their");
    expect(JSON.stringify(framesOf(device)) + wire).not.toContain(Canary);
  });
  it("when the person asks again and the model runs sylo vault login-add itself, no second form opens and the thread holds one true message for each", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open("phone", VAULT_SHEET_MINOR);
    const model = scriptedModel([
      { commands: ["sylo vault login-add --site example.com --username test@example.com"] },
      { text: ["Add a login is already waiting on your phone. Type the password there."] },
    ]);
    route(model);
    device.send({ type: "send", clientMessageId: "pw-then-ask", text: Ask });
    await vi.waitFor(() => expect(requests(device).length).toBe(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(standing(device).map((message) => message.text)).toEqual([Them.vaultSent("phone")]), { timeout: WAIT_MS });
    // The form still waits on the phone, so presence stays on needs-you: the turn is waited on by its two model calls and its message.
    device.send({ type: "send", clientMessageId: "pw-ask-again", text: "Can you open the Vault for that login?" });
    await vi.waitFor(() => expect(model.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(standing(device).length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // The command itself tells the model the form already waits on their device, so the model's one message is true; no second request was made.
    expect(model.calls.at(-1)?.wire.map(textOf).at(-1)).toMatch(/^error limit_reached: The person's device is already showing them another request/u);
    expect(standing(device).map((message) => message.text)).toEqual([
      Them.vaultSent("phone"),
      "Add a login is already waiting on your phone. Type the password there.",
    ]);
    expect(new Set(requests(device).map((each) => each.requestId)).size).toBe(1);
    const everything = JSON.stringify(framesOf(device)) + model.calls.flatMap((call) => call.wire.map(textOf)).join("\n");
    expect(everything).not.toContain(Canary);
  });
});
