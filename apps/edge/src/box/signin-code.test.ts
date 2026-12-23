// One-time codes on a sign-in end to end in workerd (the client protocol, rules 736 to 744): a browser task's call is refused for a code field
// the box offers as a group of six, a fake broker holding a fill key the crypto core made; a phone stand-in seals a code to it, or taps "Fill
// the emailed code" and your Sylo takes the code from a fake Gmail's mail and seals it itself; the broker opens the seal with its key. An older
// app hears neither the parts nor the look, and the code is in no log, no frame, no storage and nothing the model reads.
import { runInDurableObject } from "cloudflare:test";
import { FakeGmail, type FakeMessage } from "@sylo/cli/fake-gmail";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import { SIGNIN_CODE_MINOR, SIGNIN_LINK_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SealedStore, SealedStoreLocked } from "../sealed-store.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { anyStub, keysFor } from "../test-package.ts";
import { CODE_TAIL_MS } from "./signin-keeper.ts";
import { holding, searchedAll, sinksOf, watchSeals } from "./test-secret-sinks.ts";
import { dumpOf, LOGIN, type Mocked, setUp, signin, signins, WAIT_MS } from "./test-signin.ts";
import {
  CODE,
  CODE_TASK,
  codeAsCode,
  codeBroker,
  connectGmail,
  endedBy,
  holdsNoCode,
  holdsNoDigit,
  mailFrames,
  phoneSeals,
  REPLY,
  serving,
  spyOnModel,
  windowOf,
} from "./test-signin-code.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));
// a press is judged against what the person asked (the commands spec, rule 85): here the judge reads every press as one that commits nothing
vi.mock("../model/press-judge.ts", async (original) => ({
  ...(await original<typeof import("../model/press-judge.ts")>()),
  pressJudgeFromEnv: () => async () => "none",
}));

beforeEach(() => {
  // what a test sets up (the models, a spy on them) is gone with it: nothing of an earlier test's is left for this one to hear
  expect(mocked.streamFn).toBeUndefined();
  expect(mocked.reach).toBeUndefined();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("one-time codes on a sign-in", () => {
  it(
    "offers a code's group with its parts to devices of minor 64 alone, and fills a code the phone sealed to the box's key",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      // No mail is connected, so the request offers no emailed code; the older app hears it without the parts.
      expect(request).toMatchObject({ field: "code", username: false, parts: 6, origin: "https://login.example.com" });
      expect(request).not.toHaveProperty("mail");
      expect(await signin(world.laptop, "open")).toEqual(request);
      const { parts: _, ...older } = request;
      expect(await signin(world.older, "open")).toEqual(older);
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      world.phone.send({ type: "signin_answer", requestId: request.requestId, sealed: phoneSeals(request, CODE) });
      expect(await signin(world.phone, "filled")).toEqual({ ...request, state: "filled", mine: true });
      expect(opened).toEqual([CODE]);
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(endedBy(world)).toBe(true);
      await holdsNoCode(world);
    },
    WAIT_MS * 3,
  );

  it(
    "fills the emailed code: the phone's tap starts the look, your Sylo takes the code from the site's mail and seals it, and the phone's is mine",
    async () => {
      const opened: string[] = [];
      const sealed = watchSeals();
      const gmail = new FakeGmail();
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: gmail.answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const saw = spyOnModel(mocked);
      await connectGmail(world, server);
      const other: FakeMessage = {
        id: "18c0000000000010",
        threadId: "18c0000000000010",
        from: "Other <codes@example.net>",
        to: "me@example.com",
        subject: "Your verification code",
        date: Date.now(),
        text: "Your verification code is 551234.",
      };
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      expect(request).toMatchObject({ field: "code", parts: 6, mail: true });
      const { parts: _, mail: __, ...older } = request;
      expect(await signin(world.older, "open")).toEqual(older);
      gmail.add("google-me", other, {
        id: "18c0000000000011",
        threadId: "18c0000000000011",
        from: "Example <no-reply@accounts.example.com>",
        to: "me@example.com",
        subject: "Your Example verification code",
        date: Date.now(),
        text: `Your verification code is ${CODE}. It expires in 10 minutes.`,
      });
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      world.phone.send({ type: "signin_mail", requestId: request.requestId });
      await world.laptop.until((frame) => frame.type === "signin_mail", WAIT_MS);
      expect(await signin(world.phone, "filled")).toEqual({ ...request, state: "filled", mine: true });
      expect(await signin(world.laptop, "filled")).toEqual({ ...request, state: "filled" });
      // The code of the site's own mail, never another domain's, reached the box, through a seal it opened with its key.
      expect(opened).toEqual([CODE]);
      expect(mailFrames(world.phone.arrivals)).toEqual([{ type: "signin_mail", requestId: request.requestId, state: "looking" }]);
      expect(mailFrames(world.laptop.arrivals)).toEqual([{ type: "signin_mail", requestId: request.requestId, state: "looking" }]);
      expect(mailFrames(world.older.arrivals)).toEqual([]);
      expect(gmail.requests).toEqual(["GET /messages", "GET /messages/18c0000000000011", "GET /messages/18c0000000000010"]);

      // An ask once it filled gets the request as it ended; one from the older app's connection is a frame it doesn't speak.
      await world.laptop.drain();
      world.laptop.send({ type: "signin_mail", requestId: request.requestId });
      expect((await world.laptop.drain()).filter((frame) => frame.type === "signin" || frame.type === "signin_mail")).toEqual([
        { ...request, state: "filled" },
      ]);
      world.older.send({ type: "signin_mail", requestId: request.requestId });
      expect((await world.older.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "unknown_frame" })]);
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(endedBy(world)).toBe(true);
      expect(signins(world.older).map((frame) => frame.state)).toEqual(["open", "filling", "filled"]);
      await holdsNoCode(world);
      // Your Sylo held the code in the clear to seal it: it is in none of what it sealed for itself or the backend, its checkpoints among them.
      const sinks = await sinksOf(world, saw, sealed);
      searchedAll(sinks);
      expect(holding(sinks, CODE)).toEqual([]);
    },
    WAIT_MS * 3,
  );

  it(
    "takes a code typed in the chat for the sign-in that waits for one: filled, recorded as sent with no digit, and nothing of it reaches the model or a task",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the person types the code as a message, on a device that holds no card for it
      world.phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      expect(await signin(world.phone, "filled")).toEqual({ ...request, state: "filled" });
      expect(opened).toEqual([CODE]);
      await world.phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      const said = await world.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("Sent your code"), WAIT_MS);
      expect(said.frame).toMatchObject({ text: "Sent your code to the example.com sign-in" });
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(endedBy(world)).toBe(true);
      // no digit is in anything a model read from there on (the task's calls and the conversation's, the run's end included), a frame, a log or the record
      expect(modelSaw.length).toBeGreaterThan(0);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      // the line that says it was sent is the person's history alone: no turn answers it ("Done."), as no run or intake is handed it
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(modelSaw.join("\n")).not.toContain("Sent your code");
      await holdsNoCode(world);
    },
    WAIT_MS * 3,
  );

  it(
    "drops a code typed in the chat when it cannot be sealed: no digit reaches the model, a task, the record or a log, and the sign-in ends failed",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, {
        configure: codeBroker(opened, { badKey: true }),
        task: CODE_TASK,
        minor: SIGNIN_CODE_MINOR,
      });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      world.phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      expect(await signin(world.phone, "failed")).toMatchObject({ requestId: request.requestId, code: "failed" });
      await world.phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      const said = await world.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("Your code for"), WAIT_MS);
      expect(said.frame).toMatchObject({ text: "Your code for the example.com sign-in didn't go in." });
      expect(opened).toEqual([]);
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      // the words went on as no message: no turn read them, no task was steered with them, and no record, frame or log holds them
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(modelSaw.join("\n")).not.toContain("Your code for");
      await holdsNoCode(world);
    },
    WAIT_MS * 3,
  );

  it.each([
    ["a steer carrying the task reference", (runId: string) => ({ type: "steer" as const, runId, text: `> About this task: Sign in\n\n${CODE}` })],
    ["a send carrying the task reference", () => ({ type: "send" as const, text: `> About this task: Sign in\n\n${CODE}` })],
    ["a send with a reply's quote", () => ({ type: "send" as const, text: `> Can you fill in the code?\n\n${CODE}` })],
    [
      "a send with a reply's quote and the reply's id",
      () => ({ type: "send" as const, text: `> Can you fill in the code?\n\n${CODE}`, replyTo: { messageId: "m-1", quote: "Can you fill in the code?" } }),
    ],
  ])(
    "takes a code typed with %s for the sign-in that waits: filled, never a refusal, and no digit reaches the model, a task or the record",
    async (_name, make) => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      world.phone.send({ clientMessageId: "m-2", ...make(request.runId) });
      expect(await signin(world.phone, "filled")).toEqual({ ...request, state: "filled" });
      expect(opened).toEqual([CODE]);
      expect(signins(world.phone).map((frame) => frame.state)).not.toContain("declined");
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      await holdsNoCode(world);
    },
    WAIT_MS * 3,
  );

  it(
    "refuses a device's `signin_clear` for a request it never held, and hears none from a connection of 189",
    async () => {
      const gmail = new FakeGmail();
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: gmail.answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker([]), task: CODE_TASK, minor: SIGNIN_LINK_MINOR });
      await connectGmail(world, server);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      expect(request).toMatchObject({ field: "code", mail: true });
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });
      await world.phone.drain();
      world.phone.send({ type: "signin_clear", requestId: "no-such-request" });
      expect((await world.phone.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "invalid_frame" })]);
      world.older.send({ type: "signin_clear", requestId: request.requestId });
      expect((await world.older.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "unknown_frame" })]);
    },
    WAIT_MS * 3,
  );

  it(
    "keeps the request open and fills nothing when the keys were dropped with the request in memory: not acknowledged, sent again once they are back (G11)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the keys go while the request stays in memory (a session's end, the idle tail): the conversation is opened by no key
      const dropped = vi.spyOn(SyloKeys.prototype, "conversation").mockReturnValue(undefined);
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await world.phone.until((frame) => frame.type === "rekey", WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(world.phone.arrivals.some(({ frame }) => frame.type === "ack" && frame.clientMessageId === "m-2")).toBe(false);
      expect(opened).toEqual([]);
      expect(signins(world.phone).map((frame) => frame.state)).toEqual(["open"]);
      dropped.mockRestore();
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "takes a reply that is only a code for the sign-in without reading the message it answers: the reply's lookup failing for a locked store is no way past the gate (G15)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the store answers the lookup of the message a reply names with a locked store: before the gate sat at the head of the frame, the reply was answered there
      // (the devices asked for a session) and never judged
      const transcript = await runInDurableObject(anyStub(), async (_instance, state) =>
        Object.getPrototypeOf(new SealedStore(state.storage, await keysFor(state.storage, world.person)).transcript),
      );
      const looked = vi.spyOn(transcript, "byId").mockRejectedValue(new SealedStoreLocked());
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-2", ...REPLY });
      await world.phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      await world.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("Sent your code"), WAIT_MS);
      await signin(world.phone, "filled");
      expect(looked).not.toHaveBeenCalled();
      expect(opened).toEqual([CODE]);
      expect((await windowOf(world.person.name))?.ids.map(([id]) => id)).toEqual(["m-2"]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await holdsNoDigit(world, [world.phone], modelSaw);
    },
    WAIT_MS * 4,
  );

  it(
    "judges a code by the tail after its request ended: a second short of it the line says it was not sent, a second past it the number is a message (G9)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });
      world.phone.send({ type: "signin_decline", requestId: request.requestId });
      await signin(world.phone, "declined");
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      const until = (await windowOf(world.person.name))?.until ?? 0;
      expect(until).toBeGreaterThan(Date.now() + CODE_TAIL_MS - 60_000);
      expect(until).toBeLessThanOrEqual(Date.now() + CODE_TAIL_MS);
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(until - 1_000);
        world.phone.send({ type: "send", clientMessageId: "m-3", text: CODE });
        await world.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("That looked like"), WAIT_MS);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(JSON.stringify(world.phone.arrivals)).not.toMatch(codeAsCode());
        expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
        vi.setSystemTime(until + 1_000);
        world.phone.send({ type: "send", clientMessageId: "m-4", text: CODE });
        await world.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === CODE, WAIT_MS);
        expect(opened).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
    WAIT_MS * 4,
  );

  it(
    "leaves a message that is only digits alone when no code waits: it goes to the conversation as any message does",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: CODE });
      await world.phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-1", WAIT_MS);
      await vi.waitFor(() => expect(modelSaw.join("\n")).toContain(CODE), { timeout: WAIT_MS });
      expect(opened).toEqual([]);
      // the scripted conversation starts a sign-in task for any message, so a card may open meanwhile: what must not happen is a fill from the digits
      expect(signins(world.phone).filter((frame) => frame.state === "filled")).toEqual([]);
    },
    WAIT_MS * 3,
  );
  // the restart tests are last in the file: a restart leaves the object it aborted to be torn down by the next test
});
