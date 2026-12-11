// biome-ignore-all lint/security/noSecrets: blocks and copy written out, which only look random.
// The guided start in the conversation, end to end in workerd (client protocol, rules 284 to 296): the opening in the server's fixed words with
// no model, the cards, the marker every device is told, a device's skip, the turn that skips for a person who said no, and what an older
// connection gets. Then the desk alone: a beat owed while no keys are held, and a restart that says none twice.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { importEndedMessageId } from "@sylo/loop/onboarding";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { GREETING_MINOR, ONBOARDING_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { OnboardingDesk, type OnboardingDeskHost } from "./onboarding.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network, or none at all.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const BEAT_1 = "Nice to meet you. I'm Maple, and I'm here to take care of everything.";
const BEAT_2 =
  "The easiest way to start is to connect your email. I'll tell you about the mails that matter, like a bill that's due or a flight that changed, and keep the rest quiet.";
const BEAT_3 = 'Don\'t worry, I never send anything unless you ask me to.\n\n```sylo-ui\nroot = Stack([c])\nc = Connect("email")\n```';
const BEAT_5 = "No problem, you can connect it anytime. Just ask me.";
const BEAT_6 =
  "It also helps if I know a bit about you. If you already use other AI apps, you can bring over what they remember about you.\n\n```sylo-ui\nroot = Stack([c])\nc = Import()\n```";
const BEAT_7 = "No worries, you can do it later from Mepedia. What's first on your plate?";

function use(scripted: ScriptedModel | undefined): ScriptedModel | undefined {
  model.streamFn = scripted?.streamFn;
  return scripted;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function markers(device: Device): { email: string; import: string }[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "onboarding" ? [{ email: frame.email, import: frame.import }] : []));
}

/** A device of `minor` that has just named your Sylo. */
async function setUp(userId: string, minor = ONBOARDING_MINOR): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, minor);
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return device;
}

async function answerOf(device: Device, type: ServerFrame["type"], opId: string): Promise<ServerFrame> {
  return (await device.until((frame) => frame.type === type && "opId" in frame && frame.opId === opId)).frame;
}

async function greet(device: Device, opId: string): Promise<ServerFrame> {
  device.send({ type: "greet", opId });
  return answerOf(device, "greeting_result", opId);
}

async function skip(device: Device, opId: string, step: "email" | "import"): Promise<ServerFrame> {
  device.send({ type: "onboarding_answer", opId, step, answer: "skip" });
  return answerOf(device, "onboarding_result", opId);
}

function kept(userId: string, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get(key));
}

describe("the opening", () => {
  it("greets a connection of minor 24 in the server's own words with no model: three messages, the email card in the third, the marker told", async () => {
    const scripted = use(undefined);
    const device = await setUp("onb-open");
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "started" });
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    expect(replies(device)).toEqual([BEAT_1, BEAT_2, BEAT_3]);
    // No turn wrote them: no name of a turn on a message, no thinking, no step.
    const messages = device.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame] : []));
    expect(messages.map((message) => ("turn" in message ? message.turn : undefined))).toEqual([undefined, undefined, undefined]);
    expect(device.arrivals.some(({ frame }) => frame.type === "step" || (frame.type === "presence" && frame.state === "thinking"))).toBe(false);
    expect(markers(device).at(-1)).toEqual({ email: "asked", import: "open" });
    expect(scripted).toBeUndefined();
    expect(await kept("onb-open", "greeting")).toEqual(["settled", 0]);
    // Asking again is the greeting's own answer, and says nothing more.
    expect(await greet(device, "greet-2")).toMatchObject({ outcome: "refused", code: "not_new" });
  });

  it("asks nothing of the place in the default mode, though the connection speaks opening_place: the marker has no place and the opening is as it was", async () => {
    use(undefined);
    const device = await connect("onb-no-place");
    await device.open(0, ONBOARDING_MINOR, "test/1.0", ["opening_place"]);
    device.send({ type: "profile", name: "Maple", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile");
    await greet(device, "greet-1");
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    const marked = device.arrivals.flatMap(({ frame }) => (frame.type === "onboarding" ? [frame] : []));
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.every((frame) => !("place" in frame))).toBe(true);
    expect(await kept("onb-no-place", "onboarding")).toEqual(["asked", "open", [], 1]);
  });

  it("calls the person by the name they gave, where it knows it", async () => {
    use(undefined);
    const device = await connect("onb-person");
    await device.open(0, ONBOARDING_MINOR);
    device.send({ type: "profile", name: "Maple", character: "hedgehog", personName: "Ana" });
    await device.until((frame) => frame.type === "profile");
    await greet(device, "greet-1");
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    expect(replies(device)[0]).toBe(BEAT_1.replace("Nice to meet you.", "Nice to meet you, Ana."));
  });

  it("is the same on a second device, opened afterwards, and on a reinstall: the messages, and the marker in the sync", async () => {
    use(undefined);
    const first = await setUp("onb-sync");
    await greet(first, "greet-1");
    await first.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    const second = await connect("onb-sync");
    const synced = await second.open(0, ONBOARDING_MINOR);
    expect(synced.filter((frame) => frame.type === "message").map((frame) => (frame.type === "message" ? frame.text : ""))).toEqual([BEAT_1, BEAT_2, BEAT_3]);
    expect(synced.filter((frame) => frame.type === "onboarding")).toEqual([{ type: "onboarding", email: "asked", import: "open" }]);
  });

  it("is not seen by a connection of minor 23: no marker, and the card as its plain text", async () => {
    use(undefined);
    const first = await setUp("onb-older");
    await greet(first, "greet-1");
    await first.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    const older = await connect("onb-older");
    const synced = await older.open(0, ONBOARDING_MINOR - 1);
    expect(synced.some((frame) => frame.type === "onboarding")).toBe(false);
    const texts = synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []));
    expect(texts[2]).toContain("Connect your email in Settings → Connectors.");
    expect(texts[2]).not.toContain("sylo-ui");
    older.send({ type: "onboarding_answer", opId: "onb-1", step: "email", answer: "skip" });
    expect((await older.until((frame) => frame.type === "error")).frame).toMatchObject({ code: "unknown_frame" });
  });

  it("is not begun for an older connection, which is greeted by the model as before, and for a person with no model it is refused", async () => {
    use(undefined);
    const device = await setUp("onb-no-model", GREETING_MINOR);
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "unavailable" });
    expect(await kept("onb-no-model", "onboarding")).toBeUndefined();
    const newer = await setUp("onb-model", GREETING_MINOR);
    use(scriptedModel([{ text: ["Hello there."] }]));
    expect(await greet(newer, "greet-2")).toEqual({ type: "greeting_result", opId: "greet-2", outcome: "started" });
    await vi.waitFor(() => expect(replies(newer)).toEqual(["Hello there."]));
    expect(await kept("onb-model", "onboarding")).toBeUndefined();
  });
});

describe("skipping a step", () => {
  it("answers done, says what follows, and tells every device; a second skip is settled, and one with no guided start is refused", async () => {
    use(undefined);
    const first = await setUp("onb-skip");
    const second = await connect("onb-skip");
    await second.open(0, ONBOARDING_MINOR);
    await greet(first, "greet-1");
    await first.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    expect(await skip(second, "skip-1", "email")).toEqual({ type: "onboarding_result", opId: "skip-1", outcome: "done" });
    await first.until((frame) => frame.type === "message" && frame.text === BEAT_6);
    expect(replies(first).slice(3)).toEqual([BEAT_5, BEAT_6]);
    expect(markers(first).at(-1)).toEqual({ email: "skipped", import: "asked" });
    expect(markers(second).at(-1)).toEqual({ email: "skipped", import: "asked" });
    expect(await skip(first, "skip-2", "email")).toEqual({ type: "onboarding_result", opId: "skip-2", outcome: "refused", code: "settled" });
    expect(await skip(first, "skip-3", "import")).toEqual({ type: "onboarding_result", opId: "skip-3", outcome: "done" });
    await second.until((frame) => frame.type === "message" && frame.text === BEAT_7);
    expect(markers(second).at(-1)).toEqual({ email: "skipped", import: "skipped" });
    expect(replies(second).slice(3)).toEqual([BEAT_5, BEAT_6, BEAT_7]);
    const stranger = await setUp("onb-none");
    expect(await skip(stranger, "skip-4", "import")).toEqual({ type: "onboarding_result", opId: "skip-4", outcome: "refused", code: "no_onboarding" });
  });

  it("skips what a step has not reached yet as settled, never moving it", async () => {
    use(undefined);
    const device = await setUp("onb-early");
    await greet(device, "greet-1");
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    expect(await skip(device, "skip-1", "import")).toEqual({ type: "onboarding_result", opId: "skip-1", outcome: "refused", code: "settled" });
    expect(markers(device).at(-1)).toEqual({ email: "asked", import: "open" });
  });
});

describe("a person who says no in words", () => {
  it("has the step skipped by a turn that answers their own message, which was told where the start stands", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo chat skip --step email"] }, { text: ["Of course."] }]));
    const device = await setUp("onb-words");
    await greet(device, "greet-1");
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_3);
    device.send({ type: "send", clientMessageId: "m-1", text: "I'd rather not connect my email" });
    await device.until((frame) => frame.type === "message" && frame.text === BEAT_6);
    expect(markers(device).at(-1)).toEqual({ email: "skipped", import: "asked" });
    expect(scripted?.calls[0]?.state).toContain("email is asked, bringing in memories is open");
    const results = (scripted?.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results).toEqual([expect.stringContaining("Skipped.")]);
  });
});

function fakeHost(over: Partial<OnboardingDeskHost> = {}) {
  const values = new Map<string, unknown>();
  const store: KeptValues = { get: (key) => values.get(key), put: (key, value) => void values.set(key, value) };
  const said: string[] = [];
  const texts: string[] = [];
  const told: ServerFrame[] = [];
  const failures: unknown[] = [];
  const state = { ready: true };
  const host: OnboardingDeskHost = {
    kept: store,
    ready: () => state.ready,
    say: async (text, messageId) => {
      said.push(messageId);
      texts.push(text);
    },
    names: () => ({ name: "Maple", person: undefined }),
    broadcast: (frame) => void told.push(frame),
    sendTo: (_socket, frame) => void told.push(frame),
    log: () => undefined,
    failed: (error) => void failures.push(error),
    ...over,
  };
  return { host, store, said, texts, told, state, failures };
}

describe("the desk alone", () => {
  it("owes the opening while no keys are held, answers a skip at once and says every beat once they are", async () => {
    const { host, said, told, state } = fakeHost();
    state.ready = false;
    const desk = new OnboardingDesk(host);
    await desk.begin();
    expect(said).toEqual([]);
    expect(desk.frame()).toEqual({ type: "onboarding", email: "open", import: "open" });
    state.ready = true;
    await desk.drain();
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3"]);
    expect(desk.frame()).toEqual({ type: "onboarding", email: "asked", import: "open" });
    state.ready = false;
    await desk.answer({} as WebSocket, { type: "onboarding_answer", opId: "s-1", step: "email", answer: "skip" });
    expect(told.at(-1)).toEqual({ type: "onboarding", email: "skipped", import: "open" });
    expect(told).toContainEqual({ type: "onboarding_result", opId: "s-1", outcome: "done" });
    expect(said).toHaveLength(3);
    state.ready = true;
    await desk.drain();
    expect(said.slice(3)).toEqual(["onb1-5", "onb1-6"]);
    expect(desk.prompt()).toEqual({ email: "skipped", import: "asked" });
  });

  it("moves an asked email step on when an account is connected, says the placeholder and then the import, and ignores one at any other time", async () => {
    const { host, said } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.connected("gmail");
    expect(said).toEqual([]);
    await desk.begin();
    await desk.connected("gmail");
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3", "onb1-4", "onb1-6"]);
    expect(desk.frame()).toEqual({ type: "onboarding", email: "checked", import: "asked" });
    await desk.connected("gmail");
    expect(said).toHaveLength(5);
  });

  it("says beats 8 and 9 again for a second import after one that brought in nothing, under ids of their own, so the store keeps them", async () => {
    const { host, said } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.begin();
    await desk.connected("gmail");
    await desk.importStarted("import-a");
    await desk.importEnded("import-a", 0, [], 0);
    // "You can paste something else in": the person does
    await desk.importStarted("import-b");
    await desk.importEnded("import-b", 12, [], 12);
    const imports = said.slice(5);
    expect(imports).toHaveLength(4);
    // a message committed under an id already kept is the one kept (rule 287), and is never sent again: each must be new
    expect(new Set(said).size).toBe(said.length);
  });

  it("says one message when an import ends outside the guided start, under the run's id, so the same run ended twice is the one message (G11)", async () => {
    const { host, said, texts } = fakeHost();
    const desk = new OnboardingDesk(host);
    const words = "All done! Your memories are in your Mepedia.";
    await desk.importEnded("import-hist", 22, [], 30, false, words);
    await desk.importEnded("import-hist", 22, [], 30, false, words);
    expect(texts).toEqual([words, words]);
    // the id is the run's, which the store keeps once (rule 287): both tellings are the one message
    expect(said).toEqual([importEndedMessageId("import-hist"), importEndedMessageId("import-hist")]);
    await desk.importEnded("import-other", 0, [], 20, false, "Nothing new. You brought in these 20 messages on Nov 8.");
    expect(said.at(-1)).toBe(importEndedMessageId("import-other"));
    expect(new Set(said).size).toBe(2);
  });

  it("says the failed words for an import that failed, and none for one that was stopped or cut (G11)", async () => {
    const { host, texts } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.importEnded("import-f", 0, [], 0, true, "I couldn't read that just now. You can try it again from Mepedia.");
    expect(texts).toEqual(["I couldn't read that just now. You can try it again from Mepedia."]);
    await desk.importEnded("import-s", 3, [], 3, false, undefined);
    expect(texts).toHaveLength(1);
  });

  it("says exactly one message inside the guided start, beat 9 with the words, and a run told again says no other (G11)", async () => {
    const { host, said, texts } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.begin();
    await desk.connected("gmail");
    await desk.importStarted("import-g");
    const words = "Nothing new. You brought in these 20 messages on Nov 8.";
    await desk.importEnded("import-g", 0, [], 20, false, words);
    await desk.drain();
    expect(texts.at(-1)).toBe(`${words} What's first on your plate?`);
    const sent = said.length;
    // the deep import's end is told again (a restart, a second `ended`): beat 9 owns the run, so there is no message of its own
    await desk.importEnded("import-g", 0, [], 20, false, words);
    await desk.drain();
    expect(said).toHaveLength(sent);
    expect(said.filter((id) => id.startsWith("import-ended"))).toEqual([]);
  });

  it("says none twice across a restart: a new desk over the same storage goes on from what is owed", async () => {
    const first = fakeHost();
    const failing = new OnboardingDesk({
      ...first.host,
      say: async (_text, messageId) => {
        first.said.push(messageId);
        if (messageId === "onb1-2") {
          throw new Error("storage went away");
        }
      },
    });
    await failing.begin();
    expect(first.failures).toHaveLength(1);
    expect(first.said).toEqual(["onb1-1", "onb1-2"]);
    const restarted = new OnboardingDesk(first.host);
    await restarted.drain();
    // Beat 2's commit was repeated under its id (the store returns what it kept), and nothing already said is said again.
    expect(first.said).toEqual(["onb1-1", "onb1-2", "onb1-2", "onb1-3"]);
  });

  it("starts over under new message ids, from no marker", async () => {
    const { host, said } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.begin();
    await desk.restart();
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3", "onb2-1", "onb2-2", "onb2-3"]);
  });

  it("reports a beat it could not commit and leaves it owed, without failing what asked for it", async () => {
    const calls = { made: 0 };
    const { host, said, failures } = fakeHost({
      say: async (_text, messageId) => {
        calls.made += 1;
        if (calls.made === 1) {
          throw new Error("the store is away");
        }
        said.push(messageId);
      },
    });
    const desk = new OnboardingDesk(host);
    await expect(desk.begin()).resolves.toBeUndefined();
    expect(failures).toHaveLength(1);
    expect(said).toEqual([]);
    await desk.drain();
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3"]);
  });

  it("says a beat owed by a call that comes as a drain ends", async () => {
    const { host, said, state } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.begin();
    await desk.skip("email");
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3", "onb1-5", "onb1-6"]);
    // A skip that lands while the drain is on its last check is still said, not left for the next connection.
    state.ready = true;
    const last = desk.skip("import");
    const again = desk.drain();
    await Promise.all([last, again]);
    expect(said.at(-1)).toBe("onb1-7");
  });

  it("does not take a beat said under the start before it when the start is begun again meanwhile", async () => {
    let restart: (() => Promise<void>) | undefined;
    const { host, said, store } = fakeHost({
      say: async (_text, messageId) => {
        if (messageId === "onb1-1") {
          await restart?.();
        }
        said.push(messageId);
      },
    });
    const desk = new OnboardingDesk(host);
    restart = async () => {
      restart = undefined;
      store.put("onboarding", ["open", "open", [1, 2, 3], 2]);
    };
    await desk.begin();
    // The beat said under the first start leaves the second start's owed beats as they were; the second is said in full under its own ids.
    expect(said).toEqual(["onb1-1", "onb2-1", "onb2-2", "onb2-3"]);
  });

  it("moves the email step for the email provider's account alone", async () => {
    const { host, said } = fakeHost();
    const desk = new OnboardingDesk(host);
    await desk.begin();
    await desk.connected("calendar");
    expect(desk.frame()).toEqual({ type: "onboarding", email: "asked", import: "open" });
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3"]);
    await desk.connected("gmail");
    expect(desk.frame()).toEqual({ type: "onboarding", email: "checked", import: "asked" });
  });
});

describe("the place step (client protocol, change opening_place)", () => {
  const placed = (over: Partial<OnboardingDeskHost> = {}) => fakeHost({ openingPlace: () => true, ...over });

  it("asks where the person is based after the import step, in a mode that does and for a connection that speaks it", async () => {
    const { host, said, texts, told } = placed();
    const desk = new OnboardingDesk(host);
    await desk.begin(true);
    await desk.skip("email");
    await desk.skip("import");
    expect(said).toEqual(["onb1-1", "onb1-2", "onb1-3", "onb1-5", "onb1-6", "onb1-7", "onb1-10"]);
    // beat 7 leaves the plate question to the place beats
    expect(texts[5]).toBe("No worries, you can do it later from Mepedia.");
    expect(texts[6]).toContain("where are you based?");
    expect(desk.frame()).toEqual({ type: "onboarding", email: "skipped", import: "skipped", place: "asked" });
    expect(told.at(-1)).toEqual({ type: "onboarding", email: "skipped", import: "skipped", place: "asked" });
  });

  it("says beat 11 when the person's place is told while the step is asked, and beat 12 when they skip it", async () => {
    const told = placed();
    const desk = new OnboardingDesk(told.host);
    await desk.begin(true);
    await desk.skip("email");
    await desk.skip("import");
    await desk.placeSet();
    expect(told.said.at(-1)).toBe("onb1-11");
    expect(told.texts.at(-1)).toContain("Every morning at 7:30");
    expect(told.texts.at(-1)).toContain("What's first on your plate?");
    expect(desk.frame()?.place).toBe("set");
    // a place told again, outside the step, moves nothing and says nothing
    const said = told.said.length;
    await desk.placeSet();
    expect(told.said).toHaveLength(said);

    const skipped = placed();
    const other = new OnboardingDesk(skipped.host);
    await other.begin(true);
    await other.skip("email");
    await other.skip("import");
    await other.answer({} as WebSocket, { type: "onboarding_answer", opId: "p-1", step: "place", answer: "skip" });
    expect(skipped.said.at(-1)).toBe("onb1-12");
    expect(skipped.texts.at(-1)).toBe("No problem, you can tell me anytime. What's first on your plate?");
    expect(skipped.told).toContainEqual({ type: "onboarding_result", opId: "p-1", outcome: "done" });
    expect(other.frame()?.place).toBe("skipped");
  });

  it("logs a place told while the step is not asked as ignored, and a refused one with its code and no words", async () => {
    const logged: [string, unknown][] = [];
    const told = placed({ log: (event, fields) => void logged.push([event, fields]) });
    const desk = new OnboardingDesk(told.host);
    await desk.begin(true);
    await desk.placeSet();
    desk.placeRefused("locked");
    desk.placeRefused("not_place");
    expect(logged.filter(([event]) => event === "onboarding.place")).toEqual([
      ["onboarding.place", { stage: "ignored" }],
      ["onboarding.place", { stage: "refused", code: "locked" }],
      ["onboarding.place", { stage: "refused", code: "not_place" }],
    ]);
  });

  it("asks nothing of the place in the default mode even for a connection that speaks it, nor in lab for one that does not", async () => {
    const plain = fakeHost();
    const desk = new OnboardingDesk(plain.host);
    await desk.begin(true);
    await desk.skip("email");
    await desk.skip("import");
    expect(plain.said.at(-1)).toBe("onb1-7");
    expect(plain.texts.at(-1)).toBe(BEAT_7);
    expect(desk.frame()).toEqual({ type: "onboarding", email: "skipped", import: "skipped" });
    await desk.placeSet();
    expect(plain.said.at(-1)).toBe("onb1-7");

    const silent = placed();
    const lab = new OnboardingDesk(silent.host);
    await lab.begin(false);
    await lab.skip("email");
    await lab.skip("import");
    expect(silent.texts.at(-1)).toBe(BEAT_7);
    expect(lab.frame()?.place).toBeUndefined();
  });
});
