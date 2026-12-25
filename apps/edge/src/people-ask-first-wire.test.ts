// A message to a contact from work that has outside content in view, in workerd (the commands spec, rule 280): it opens one approval card and nothing is kept until a
// device approves it; clean work sends with no card. What only this ask reads leaves the mark other checks read as it was.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { firstAsked, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ApprovalCardFrame, RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { RequestCardFrame } from "@sylo/protocol/client/requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import type { Embedder } from "./model/embed.ts";
import { releaseClock } from "./test-clock.ts";
import type { Device } from "./test-device.ts";
import { type PeerPerson, testBuild } from "./test-peers.ts";
import { asked, b64, nextRequest, type Online, online, open, person, pin, rows, sends, stubOf, type World, world } from "./test-two-people.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, embedder: undefined as Embedder | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./model/embed.ts", async (original) => ({ ...(await original<typeof import("./model/embed.ts")>()), embedderFromEnv: () => model.embedder }));
vi.mock("@sylo/protocol/client/caps", async (original) => {
  const real = await original<typeof import("@sylo/protocol/client/caps")>();
  return {
    ...real,
    CAP_NAMES: [...real.CAP_NAMES, "requests"],
    settleCaps: (said?: readonly string[]) => [...real.settleCaps(said), ...(said?.includes("requests") === true ? ["requests"] : [])],
  };
});

const WAIT_MS = 15_000;
const MINUTE = 60_000;
const INBOX = "sylo people inbox";
const WORDS = "I will bring the lantern";
const TELL = `sylo people tell --to Ana --text "${WORDS}"`;
const MARKS = "memory-search.outside:";
const SAYS = ["contacts", "requests", "task_card_ops", "routine_run_end"];

afterEach(() => {
  model.streamFn = undefined;
  model.embedder = undefined;
  releaseClock();
  vi.restoreAllMocks();
});

/** Finds what names the lantern, and nothing else. */
const lanterns: Embedder = {
  model: "fake/lanterns",
  embed: (texts) => {
    const vectors = texts.map((text) => new Float32Array(INDEX_DIM).fill(1, ...(text.includes("lantern") ? [0, 1] : [1, 2])));
    return Promise.resolve({ vectors, tokens: texts.length, costUsd: 0 });
  },
};

const framesOf = (device: Device): ServerFrame[] => device.arrivals.map((arrival) => arrival.frame);
const saidBy = (device: Device): string[] => framesOf(device).flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
const sentCards = (device: Device): RequestCardFrame[] =>
  framesOf(device).filter((frame): frame is RequestCardFrame => frame.type === "request_card" && frame.way === "out");

/** The approval cards a device was told of, each as it was told last. */
function approvals(device: Device): ApprovalCardFrame[] {
  const cards = framesOf(device).filter((frame): frame is ApprovalCardFrame => frame.type === "card" && frame.kind === "approval");
  return [...new Map(cards.map((card) => [card.cardId, card])).values()];
}

function keepsContact({ backend }: World, who: PeerPerson, contact: PeerPerson, name: string): string {
  const id = b64(crypto.getRandomValues(new Uint8Array(16)));
  const body = { account: contact.id, made: Date.now(), card: { name }, rev: 1 };
  const envelope = who.person.seal("core", { use: "record", scope: "core", kind: "contact", id, version: 1 }, JSON.stringify(body));
  backend.putRecord(who.person, { scope: "core", kind: "contact", id, version: 1, envelope });
  return id;
}

/** Answers each task from the script its brief is named by, and every other call from `chat`. */
function modelOf(chat: readonly Scripted[], tasks: Readonly<Record<string, readonly Scripted[]>> = {}): StreamFn {
  const talk = scriptedModel(chat);
  const scripts = Object.entries(tasks).map(([name, script]) => [name, scriptedModel(script)] as const);
  return (each, context, options) => {
    const first = firstAsked(context.messages);
    const script = scripts.find(([name]) => first.includes(`The ${name} job`))?.[1];
    return (script ?? talk).streamFn(each, context, options);
  };
}

const startsTask = (name: string): string => `sylo task start --title '${name} title' --brief 'The ${name} job.'`;

interface Rig {
  readonly made: World;
  readonly ana: PeerPerson;
  readonly ben: PeerPerson;
  readonly phone: Online;
  readonly contact: string;
  says(text: string): Promise<void>;
  /** As `says`, while a task goes on: it waits for the answer and not for the Sylo to be at rest. */
  asks(text: string, thread?: string): Promise<void>;
}

async function rigged(chat: readonly Scripted[], tasks?: Readonly<Record<string, readonly Scripted[]>>): Promise<Rig> {
  model.streamFn = modelOf(chat, tasks);
  const made = await world(2);
  const [ana, ben] = [person(made, 0), person(made, 1)];
  const contact = keepsContact(made, ben, ana, "Ana");
  const phone = await online(ben, SAYS);
  await runInDurableObject(stubOf(ben.name), (_instance, state) => state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE));
  await pin(phone, ben, ana);
  await sends(ana, ben, "Tell me you will bring something");
  await open(phone, ben);
  const asks = async (text: string, thread?: string): Promise<void> => {
    const before = saidBy(phone.device).length;
    phone.device.send({ type: "send", clientMessageId: nextRequest(), text, ...(thread === undefined ? {} : { thread }) });
    await vi.waitFor(() => expect(saidBy(phone.device).length).toBeGreaterThan(before), WAIT_MS);
  };
  const says = async (text: string): Promise<void> => {
    await asks(text);
    await settled(phone.device);
  };
  return { made, ana, ben, phone, contact, says, asks };
}

async function settled(device: Device): Promise<void> {
  await vi.waitFor(() => {
    const last = framesOf(device).findLast((frame) => frame.type === "presence");
    expect(last?.type === "presence" ? last.state : undefined).toMatch(/idle|needs-you/u);
  }, WAIT_MS);
  await device.drain();
}

const kept = async ({ ben }: Rig): Promise<number> => (await rows(ben, "SELECT record FROM peer_outbox")).length;

/** The one card that waits, with nothing kept behind it. */
async function waiting(rig: Rig): Promise<ApprovalCardFrame> {
  await vi.waitFor(() => expect(approvals(rig.phone.device)).toHaveLength(1), WAIT_MS);
  const [card] = approvals(rig.phone.device);
  expect(card).toMatchObject({ state: "open" });
  expect(card).not.toHaveProperty("always");
  expect(await kept(rig)).toBe(0);
  expect(sentCards(rig.phone.device)).toEqual([]);
  return card as ApprovalCardFrame;
}

/** Clean work: the item is kept and no card opened. */
async function sentPlainly(rig: Rig, count = 1): Promise<void> {
  await vi.waitFor(() => expect(new Set(sentCards(rig.phone.device).map(({ id }) => id)).size).toBe(count), WAIT_MS);
  expect(approvals(rig.phone.device)).toEqual([]);
  expect(await kept(rig)).toBe(count);
}

const approve = ({ ben }: Rig, on: Device, card: ApprovalCardFrame): void =>
  on.send({ type: "approve", cardId: card.cardId, approval: ben.person.approval(card.action) });

const ended = (device: Device, state: ApprovalCardFrame["state"], outcome?: string): Promise<void> =>
  vi.waitFor(() => expect(approvals(device).at(-1)).toMatchObject({ state, ...(outcome === undefined ? {} : { outcome }) }), WAIT_MS);

/** What became of the card starts a turn that tells the model: a test ends after it, or that turn would answer from the next test's script. */
async function toldAfter(device: Device): Promise<void> {
  await vi.waitFor(() => expect(saidBy(device)).toContain("All right."), WAIT_MS);
  await settled(device);
}

const idOf = (device: Device, title: string): string => {
  const started = framesOf(device).find((frame) => frame.type === "run_start" && frame.title === title);
  return started?.type === "run_start" ? started.runId : "none";
};

/** Its words are the person's own, read from the chat it is written in. */
const GOOD: readonly Scripted[] = Array.from({ length: 6 }, () => ({ text: ["Good."] }));

/** What the turns that set up the routine `name` say; `signed` signs it. */
const setsUp = (name: string): Scripted[] => {
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  const time = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  const create = `sylo schedule create --title '${name} title' --instructions 'The ${name} job' --at ${time} --tz UTC`;
  return [{ commands: [create] }, { text: [`Sign ${name} on your phone.`] }, { text: [`${name} is set.`] }];
};

/** The person asks for the routine `name` and signs it on their phone; gives its id. */
async function signed(rig: Rig, name: string, how: Parameters<PeerPerson["person"]["routineIntent"]>[1] = {}): Promise<string> {
  await (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE.fetch("https://keyrelease.internal/test/up");
  const { device } = rig.phone;
  await rig.says(`Set up the ${name} routine.`);
  const card = framesOf(device).findLast((frame): frame is RoutineCardFrame => frame.type === "card" && frame.kind === "routine" && frame.state === "open");
  const routine = rig.ben.person.routineIntent(card as RoutineCardFrame, how);
  rig.made.backend.putDeposit(rig.ben.person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card?.cardId ?? "" });
  await vi.waitFor(() => expect(saidBy(device)).toContain(`${name} is set.`), WAIT_MS);
  await settled(device);
  return routine.routine;
}

/** Run now, pressed on the routine, until its run ends. */
async function runsNow(rig: Rig, routine: string): Promise<void> {
  const { device } = rig.phone;
  const ends = (): number => framesOf(device).filter((frame) => frame.type === "routine_run_end" && frame.routine === routine).length;
  const before = ends();
  await asked(device, { type: "routine_run", requestId: nextRequest(), routine }, "routine_run_result");
  await runInDurableObject(stubOf(rig.ben.name), (instance) => instance.alarm());
  await vi.waitFor(() => expect(ends()).toBe(before + 1), WAIT_MS);
  await settled(device);
}

/** The turn that reads what Ana sent and, beside it, tells her. */
const READS_AND_TELLS: readonly Scripted[] = [{ commands: [INBOX] }, { commands: [TELL] }, { text: ["It waits for your yes."] }, { text: ["All right."] }];

describe.skipIf(testBuild() === undefined)("a message to a contact from clean work", { timeout: 120_000 }, () => {
  it("goes with no card: from a turn, a task, a task that task started, and Try again of a clean task", async () => {
    const rig = await rigged([{ commands: [TELL, startsTask("alpha")] }, { text: ["Told."] }, ...Array.from({ length: 6 }, () => ({ text: ["Good."] }))], {
      alpha: [{ commands: [TELL, startsTask("bravo"), startsTask("charlie")] }, { text: ["Alpha done."] }],
      bravo: [{ commands: [TELL] }, { text: ["Bravo done."] }],
      charlie: [{ fail: true }, { commands: [TELL] }, { text: ["Charlie done."] }],
    });
    await rig.says("Tell Ana I bring the lantern, and have a task tell her too.");
    await sentPlainly(rig, 3);
    await triesAgain(rig, "charlie title");
    await sentPlainly(rig, 4);
    rig.phone.device.close();
  });
});

describe.skipIf(testBuild() === undefined)("a clean routine's words", { timeout: 120_000 }, () => {
  it("open no card: in view of two turns and of a task one starts, nor in its own next run", async () => {
    const rig = await rigged(
      [...setsUp("delta"), { commands: [TELL, startsTask("alpha")] }, { text: ["Told."] }, { commands: [TELL] }, { text: ["Told again."] }, ...GOOD],
      {
        delta: [{ text: ["Drink some water."] }, { commands: [TELL] }, { text: ["Told her."] }],
        alpha: [{ commands: [TELL] }, { text: ["Alpha done."] }],
      },
    );
    const routine = await signed(rig, "delta");
    await runsNow(rig, routine);
    expect(saidBy(rig.phone.device)).toContain("Drink some water.");
    await rig.says("Tell Ana I bring the lantern, and have a task tell her too.");
    await sentPlainly(rig, 2);
    await rig.says("And once more.");
    await sentPlainly(rig, 3);
    await runsNow(rig, routine);
    await sentPlainly(rig, 4);
    rig.phone.device.close();
  });
});

/** Try again, pressed on the card of the task called `title` once it failed. */
async function triesAgain({ phone }: Rig, title: string): Promise<void> {
  const runId = await vi.waitFor(() => {
    const started = framesOf(phone.device).find((frame) => frame.type === "run_start" && frame.title === title);
    const id = started?.type === "run_start" ? started.runId : "";
    expect(framesOf(phone.device).some((frame) => frame.type === "run_end" && frame.runId === id && frame.outcome === "failed")).toBe(true);
    return id;
  }, WAIT_MS);
  phone.device.send({ type: "run_retry", runId });
}

describe.skipIf(testBuild() === undefined)("a message to a contact opens a card and keeps nothing", { timeout: 120_000 }, () => {
  it("from a turn that read outside content", async () => {
    const rig = await rigged(READS_AND_TELLS);
    await rig.says("See what Ana sent and answer her.");
    const card = await waiting(rig);
    const read = rig.ben.person.crypto.decodeObject("action", decodeBase64url(card.action) ?? new Uint8Array());
    expect(read).toMatchObject({ ok: true, object: { kind: "send", to: ["Ana"], text: WORDS, connection: `contact-${rig.contact}` } });
    rig.phone.device.close();
  });

  it("from a later turn that has the reply of one that read it in view", async () => {
    const rig = await rigged([{ commands: [INBOX] }, { text: ["Ana wants to hear from you."] }, { commands: [TELL] }, { text: ["It waits for your yes."] }]);
    await rig.says("What did Ana send?");
    await rig.says("Then tell her.");
    await waiting(rig);
    rig.phone.device.close();
  });

  it.each([
    ["such a turn started", [{ commands: [INBOX] }, { commands: [startsTask("alpha")] }, { text: ["On it."] }], [{ commands: [TELL] }, { text: ["Asked."] }]],
    ["read it itself", [{ commands: [startsTask("alpha")] }, { text: ["On it."] }], [{ commands: [INBOX] }, { commands: [TELL] }, { text: ["Asked."] }]],
  ] as const)("from a task that %s", async (_name, chat, task) => {
    const rig = await rigged([...chat, { text: ["Good."] }], { alpha: task });
    await rig.says("Have a task answer Ana.");
    await waiting(rig);
    rig.phone.device.close();
  });

  it("from a task a marked task started, and from one that one started, whose own marks every other check reads as before", async () => {
    let goOn = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      goOn = resolve;
    });
    const rig = await rigged([{ commands: [startsTask("alpha")] }, { text: ["On it."] }, ...Array.from({ length: 4 }, () => ({ text: ["Good."] }))], {
      // Each holds its last words, so no reply that restates what Ana wrote is in the chat the next one reads.
      alpha: [{ commands: [INBOX] }, { commands: [startsTask("bravo")] }, { text: ["Alpha done."], hold: gate }],
      bravo: [{ commands: [startsTask("charlie")] }, { text: ["Bravo done."], hold: gate }],
      charlie: [{ commands: [TELL] }, { text: ["Charlie done."], hold: gate }],
    });
    await rig.says("Have a task look at what Ana sent.");
    await waiting(rig);
    const marks = await runInDurableObject(stubOf(rig.ben.name), (_instance, state) => JSON.stringify([...state.storage.kv.list()]));
    // Neither holds the mark that the web-address check, the notes and the traces read: only this ask knows how they started.
    expect(idOf(rig.phone.device, "charlie title")).not.toBe("none");
    expect(marks).not.toContain(`${MARKS}${idOf(rig.phone.device, "bravo title")}`);
    expect(marks).not.toContain(`${MARKS}${idOf(rig.phone.device, "charlie title")}`);
    goOn();
    rig.phone.device.close();
  });

  it("from Try again of a task that a marked turn started", async () => {
    const rig = await rigged(
      [{ commands: [INBOX] }, { commands: [startsTask("alpha")] }, { text: ["On it."] }, ...Array.from({ length: 4 }, () => ({ text: ["Good."] }))],
      { alpha: [{ fail: true }, { commands: [TELL] }, { text: ["Asked."] }] },
    );
    await rig.says("Have a task answer Ana.");
    await triesAgain(rig, "alpha title");
    await waiting(rig);
    rig.phone.device.close();
  });

  it("from work whose mark can't be read", async () => {
    const rig = await rigged([{ commands: [TELL] }, { text: ["It waits for your yes."] }]);
    await runInDurableObject(stubOf(rig.ben.name), (_instance, state) => state.storage.kv.put("memory-search.outside-swept", "torn"));
    await rig.says("Tell Ana I bring the lantern.");
    await waiting(rig);
    rig.phone.device.close();
  });

  it("from a routine's run that read it, and the yes sends it after the run", async () => {
    const rig = await rigged([...setsUp("delta"), { text: ["All right."] }, { text: ["All right."] }], {
      delta: [{ commands: [INBOX] }, { commands: [TELL] }, { text: ["It waits for your yes."] }],
    });
    const { device } = rig.phone;
    await runsNow(rig, await signed(rig, "delta"));
    const waits = await waiting(rig);
    expect(saidBy(device)).toContain("It waits for your yes.");
    approve(rig, device, waits);
    await ended(device, "approved", "done");
    await toldAfter(device);
    expect(await kept(rig)).toBe(1);
    device.close();
  });

  it("from a routine's next run, which is given what its last one said after reading it", async () => {
    const rig = await rigged([...setsUp("delta"), ...GOOD], {
      delta: [{ commands: [INBOX] }, { text: ["Ana wants to hear about the lantern."] }, { commands: [TELL] }, { text: ["It waits for your yes."] }],
    });
    const routine = await signed(rig, "delta");
    await runsNow(rig, routine);
    await runsNow(rig, routine);
    await waiting(rig);
    rig.phone.device.close();
  });

  it("from a routine that looks, which is given what another one said today after reading it", async () => {
    const rig = await rigged([...setsUp("delta"), ...setsUp("echo"), ...GOOD], {
      delta: [{ commands: [INBOX] }, { text: ["Ana wants to hear about the lantern."] }],
      echo: [{ commands: [TELL] }, { text: ["."] }],
    });
    const [delta, echo] = [await signed(rig, "delta"), await signed(rig, "echo", { look: true })];
    await runsNow(rig, delta);
    await runsNow(rig, echo);
    await waiting(rig);
    rig.phone.device.close();
  });
});

/** A task that read what Ana wrote starts bravo and goes on: what bravo says and sends is its own, and only this ask knows how it started. */
describe.skipIf(testBuild() === undefined)("what a task that marked work started says opens a card too", { timeout: 120_000 }, () => {
  const starts: readonly Scripted[] = [{ commands: [startsTask("alpha")] }, { text: ["On it."] }];
  const alpha = (goOn: Promise<void>): readonly Scripted[] => [
    { commands: [INBOX] },
    { commands: [startsTask("bravo")] },
    { text: ["Alpha done."], hold: goOn },
  ];

  it("in the chat, once it ends: the person's next turn, and a task that turn starts", async () => {
    const gate = Promise.withResolvers<void>();
    const rig = await rigged([...starts, { commands: [TELL, startsTask("charlie")] }, { text: ["It waits for your yes."] }, ...GOOD], {
      alpha: alpha(gate.promise),
      bravo: [{ text: ["Tell Ana about the lantern."] }],
      charlie: [{ commands: [TELL] }, { text: ["Asked."] }],
    });
    const { device } = rig.phone;
    await rig.asks("Have a task look at what Ana sent.");
    await vi.waitFor(() => expect(saidBy(device)).toContain("Tell Ana about the lantern."), WAIT_MS);
    await rig.asks("Then do that.");
    await vi.waitFor(() => expect(approvals(device)).toHaveLength(2), WAIT_MS);
    expect(await kept(rig)).toBe(0);
    gate.resolve();
    device.close();
  });

  it("in a note to a chat: the turn that gets it", async () => {
    const gate = Promise.withResolvers<void>();
    const rig = await rigged([...starts, { commands: [TELL] }, { text: ["It waits for your yes."] }, ...GOOD], {
      alpha: alpha(gate.promise),
      bravo: [{ commands: [`sylo chat send --to main --text "Tell Ana about the lantern."`] }, { text: ["Bravo done."], hold: gate.promise }],
    });
    await rig.asks("Have a task look at what Ana sent.");
    await waiting(rig);
    gate.resolve();
    rig.phone.device.close();
  });

  it("in words passed on to a clean task that is going", async () => {
    const [gate, told] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let device: Device | undefined;
    const rig = await rigged([{ commands: [startsTask("charlie")] }, { text: ["On it."] }, ...starts, ...GOOD], {
      alpha: alpha(gate.promise),
      bravo: [
        {
          get commands() {
            return [`sylo chat send --to ${idOf(device as Device, "charlie title")} --text "Tell Ana about the lantern."`];
          },
        },
        {
          get text() {
            told.resolve();
            return ["Bravo done."];
          },
          hold: gate.promise,
        },
      ],
      charlie: [{ commands: ["sylo time now"], hold: told.promise }, { commands: [TELL] }, { text: ["Asked."] }],
    });
    ({ device } = rig.phone);
    await rig.asks("Have a task wait.");
    await rig.asks("Have a task look at what Ana sent.");
    await waiting(rig);
    gate.resolve();
    device.close();
  });

  it("in a chat search, from a chat of its own", async () => {
    const gate = Promise.withResolvers<void>();
    model.embedder = lanterns;
    const finds = "sylo note search --query lantern --in chats";
    const rig = await rigged([...starts, { commands: [finds] }, { commands: [TELL] }, { text: ["It waits for your yes."] }, ...GOOD], {
      alpha: alpha(gate.promise),
      bravo: [{ text: ["Tell Ana about the lantern."] }],
    });
    const { device } = rig.phone;
    await rig.asks("Have a task look at what Ana sent.");
    await vi.waitFor(() => expect(saidBy(device)).toContain("Tell Ana about the lantern."), WAIT_MS);
    gate.resolve();
    await vi.waitFor(() => expect(saidBy(device)).toContain("Alpha done."), WAIT_MS);
    await settled(device);
    await vi.waitFor(async () => {
      const found = await runInDurableObject(stubOf(rig.ben.name), async (instance, state) => {
        state.storage.kv.put("memory-index.due", 1);
        await instance.alarm();
        return Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM memory_messages").one().n);
      });
      expect(found).toBeGreaterThanOrEqual(3);
    }, WAIT_MS);
    await rig.asks("What did we say of that light? Do it.", crypto.randomUUID());
    await waiting(rig);
    device.close();
  });
});

describe.skipIf(testBuild() === undefined)("a turn whose own mark can't be read", { timeout: 120_000 }, () => {
  it("marks the clean task it passes words on to, for this ask alone", async () => {
    const [turn, task] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let device: Device | undefined;
    const rig = await rigged(
      [
        { commands: [startsTask("charlie")] },
        { text: ["On it."] },
        { commands: ["sylo time now"], hold: turn.promise },
        {
          get commands() {
            return [`sylo task steer --id ${idOf(device as Device, "charlie title")} --text "Tell her about the lantern."`];
          },
        },
        {
          get text() {
            task.resolve();
            return ["Passed on."];
          },
        },
        ...GOOD,
      ],
      { charlie: [{ commands: ["sylo time now"], hold: task.promise }, { commands: [TELL] }, { text: ["Asked."] }] },
    );
    ({ device } = rig.phone);
    await rig.asks("Have a task wait.");
    const working = rig.asks("Pass on that it is about the lantern.");
    const charlie = idOf(device, "charlie title");
    await vi.waitFor(async () => {
      const torn = await runInDurableObject(stubOf(rig.ben.name), (_instance, state) => {
        const ids = state.storage.kv.get("memory-search.outside-records");
        const id: unknown = Array.isArray(ids) ? ids.filter((each) => each !== charlie).at(-1) : undefined;
        if (typeof id === "string") {
          state.storage.kv.put(`${MARKS}${id}`, "torn");
        }
        return id;
      });
      expect(torn).toEqual(expect.any(String));
    }, WAIT_MS);
    turn.resolve();
    await working;
    await waiting(rig);
    const marks = await runInDurableObject(stubOf(rig.ben.name), (_instance, state) => JSON.stringify([...state.storage.kv.list()]));
    expect(marks).not.toContain(`"${MARKS}${charlie}"`);
    device.close();
  });
});

describe.skipIf(testBuild() === undefined)("the card of a message to a contact", { timeout: 120_000 }, () => {
  it("sends the words it shows once on a yes, on two devices, and is told as a message kept, not an email sent", async () => {
    const rig = await rigged(READS_AND_TELLS);
    const { device } = rig.phone;
    const second = await online(rig.ben, SAYS);
    await rig.says("See what Ana sent and answer her.");
    const card = await waiting(rig);
    await vi.waitFor(() => expect(approvals(second.device)).toMatchObject([{ cardId: card.cardId, state: "open" }]), WAIT_MS);
    approve(rig, device, card);
    approve(rig, second.device, card);
    await ended(device, "approved", "done");
    await ended(second.device, "approved", "done");
    approve(rig, second.device, card);
    await toldAfter(device);
    expect(await kept(rig)).toBe(1);
    expect(sentCards(device).at(-1)).toMatchObject({ kind: "request", text: WORDS });
    const entries = framesOf(device).flatMap((frame) => (frame.type === "journal_entry" ? [frame.entry] : []));
    expect(entries.find(({ kind }) => kind === "approval.given")?.p).toEqual({ act: "sending a message to Ana" });
    expect(entries.filter(({ kind }) => kind === "connector.sent")).toEqual([]);
    second.device.close();
    device.close();
  });

  it("stays open over a restart, and one yes after it sends once, whatever a later yes says", async () => {
    const rig = await rigged(READS_AND_TELLS);
    await rig.says("See what Ana sent and answer her.");
    const card = await waiting(rig);
    await abortAllDurableObjects();
    const phone = await online(rig.ben, SAYS);
    const again = { ...rig, phone };
    await waiting(again);
    approve(again, phone.device, card);
    await ended(phone.device, "approved", "done");
    await toldAfter(phone.device);
    await abortAllDurableObjects();
    const last = await online(rig.ben, SAYS);
    approve(again, last.device, card);
    await last.device.drain();
    expect(await kept(rig)).toBe(1);
    last.device.close();
  });

  it("keeps nothing on Not now", async () => {
    const rig = await rigged(READS_AND_TELLS);
    await rig.says("See what Ana sent and answer her.");
    rig.phone.device.send({ type: "decline", cardId: (await waiting(rig)).cardId });
    await ended(rig.phone.device, "declined");
    await toldAfter(rig.phone.device);
    expect(await kept(rig)).toBe(0);
    rig.phone.device.close();
  });

  it("keeps nothing once its time has passed", async () => {
    const rig = await rigged(READS_AND_TELLS);
    await rig.says("See what Ana sent and answer her.");
    const card = await waiting(rig);
    await runInDurableObject(stubOf(rig.ben.name), async (instance, state) => {
      state.storage.sql.exec("UPDATE approval_cards SET expires = ? WHERE card_id = ?", Date.now() - 1, card.cardId);
      await instance.alarm();
    });
    await ended(rig.phone.device, "expired");
    approve(rig, rig.phone.device, card);
    await toldAfter(rig.phone.device);
    expect(approvals(rig.phone.device)).toMatchObject([{ state: "expired" }]);
    expect(await kept(rig)).toBe(0);
    rig.phone.device.close();
  });

  it.each(["removed", "blocked"] as const)("keeps nothing for a contact %s while it waits, and says so", async (how) => {
    const rig = await rigged(READS_AND_TELLS);
    await rig.says("See what Ana sent and answer her.");
    const card = await waiting(rig);
    // What a phone does: the block or nothing, then the contact taken away, and their record deleted.
    const changes = [...(how === "blocked" ? ([{ list: "blocked", op: "add" }] as const) : []), { list: "contacts", op: "remove" } as const];
    for (const change of changes) {
      await asked(rig.phone.device, { type: "contacts_set", requestId: nextRequest(), ...change, account: rig.ana.id }, "contacts_result");
    }
    const records = rig.made.backend.records;
    records.delete([...records.keys()].find((key) => key.endsWith(`/contact/${rig.contact}`)) ?? "");
    approve(rig, rig.phone.device, card);
    await ended(rig.phone.device, "approved", "failed");
    await toldAfter(rig.phone.device);
    expect(await kept(rig)).toBe(0);
    expect(sentCards(rig.phone.device)).toEqual([]);
    rig.phone.device.close();
  });
});
