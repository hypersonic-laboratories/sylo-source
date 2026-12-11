// One-time codes on a sign-in, the half that keeps a code across a restart and judges a message by its shape while the keys are away
// (signin-code.test.ts holds the rest, test-signin-code.ts the shared rig). Split in two so each file reports inside the harness' per-file time.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FakeGmail } from "@sylo/cli/fake-gmail";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { SIGNIN_CODE_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACK_KEY } from "../home/back.ts";
import { exportPackage } from "../package.ts";
import { syloStub } from "../sylo.ts";
import { anyStub, Blobs, fill as fillStorage, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys } from "../test-package.ts";
import { SignInFlows } from "./signin-flow.ts";
import { ATTEMPTS_KEY, CODE_TAIL_MS, CODE_WINDOW_KEY, HELD_IDS_KEY, SIGNINS_KEY, SigninKeeper } from "./signin-keeper.ts";
import { REQUEST_LOST, SignIns } from "./signins.ts";
import { dumpOf, LOGIN, type Mocked, setUp, signin, WAIT_MS } from "./test-signin.ts";
import {
  CODE,
  CODE_TASK,
  codeAsCode,
  codeBroker,
  holdsNoDigit,
  NOT_SENT,
  REPLY,
  reconnect,
  serving,
  shutWindow,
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
    "never admits a message that is a code before the keys are back after a restart, notes its id, and takes it for the restored request once they are (G3)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the object restarts (a deploy or an eviction): its requests come back with the keys, which no device has sent yet
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      // not acknowledged and not stored: the device is asked for a session instead, and sends it again
      const asked = await phone.until((frame) => frame.type === "rekey" || frame.type === "ack", WAIT_MS);
      expect(asked.frame.type).toBe("rekey");
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
      expect((await windowOf(world.person.name))?.ids.map(([id]) => id)).toEqual(["m-2"]);
      phone.send(session);
      await signin(phone, "open");
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      await phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("Sent your code"), WAIT_MS);
      await signin(phone, "filled");
      expect(opened).toEqual([CODE]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      // however it ended, no digit is in what a model read, a frame, a log or the record
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(JSON.stringify(phone.arrivals)).not.toMatch(codeAsCode());
      expect(world.logged.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "keeps a code deferred before the keys as the code's after its request ended: the resend gets the line that it was not sent, never the conversation (G4)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await phone.until((frame) => frame.type === "rekey", WAIT_MS);
      phone.send(session);
      const request = await signin(phone, "open");
      // the request ends before the device sends it again (declined on the phone)
      phone.send({ type: "signin_decline", requestId: request.requestId });
      await signin(phone, "declined");
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      const said = await phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("That looked like"), WAIT_MS);
      expect(said.frame).toMatchObject({ text: NOT_SENT });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(opened).toEqual([]);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(JSON.stringify(phone.arrivals)).not.toMatch(codeAsCode());
      expect(world.logged.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "keeps a code the line only when the restore of the requests throws: nothing is admitted, filled or sent on (G5)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      vi.spyOn(SignIns.prototype, "restore").mockImplementation(() => {
        throw new Error("restore broke");
      });
      // the kept attempt would open its request again on its own (signin-flow.ts); here it fails too, so no request is open and only the window judges the code
      vi.spyOn(SignInFlows.prototype, "restore").mockImplementation(() => {
        throw new Error("restore broke");
      });
      const { phone, session } = await reconnect(world);
      phone.send(session);
      await phone.drain();
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      const said = await phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("That looked like"), WAIT_MS);
      expect(said.frame).toMatchObject({ text: NOT_SENT });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(opened).toEqual([]);
      // the task waited on the request this object forgot: it is told so once (rule 105), which is its one call since, and the code is in no call
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(4), { timeout: WAIT_MS });
      expect(JSON.stringify(world.task.calls.at(-1)?.messages)).toContain(REQUEST_LOST);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(JSON.stringify(phone.arrivals)).not.toMatch(codeAsCode());
      expect(world.logged.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "keeps the id of a try that was not acknowledged across a restart: sent again with its request ended and the window shut, it is still the code's (G7)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // keys held, and the try goes unacknowledged: nothing of it is stored and the device is asked to send it again
      const first = await reconnect(world);
      first.phone.send(first.session);
      await signin(first.phone, "open");
      vi.spyOn(SignIns.prototype, "typedCode").mockRejectedValueOnce(new Error("broke"));
      first.phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(first.phone.arrivals.some(({ frame }) => frame.type === "ack" && frame.clientMessageId === "m-2")).toBe(false);
      expect((await windowOf(world.person.name))?.ids.map(([id]) => id)).toEqual(["m-2"]);

      // a restart, the request ends meanwhile, and a long time passes (the window shut): only the id remembers
      const second = await reconnect(world);
      second.phone.send(second.session);
      const request = await signin(second.phone, "open");
      second.phone.send({ type: "signin_decline", requestId: request.requestId });
      await signin(second.phone, "declined");
      const kept = await windowOf(world.person.name);
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.put(CODE_WINDOW_KEY, { until: 0, ids: kept?.ids }));
      second.phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await second.phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      await second.phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("That looked like"), WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(opened).toEqual([]);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(JSON.stringify([first.phone.arrivals, second.phone.arrivals])).not.toMatch(codeAsCode());
      expect(world.logged.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 5,
  );

  it(
    "counts a request kept before the window was kept as open: a message that is a code, sent before the keys, is deferred and not admitted (G8)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the build before this one kept the request and no window
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete(CODE_WINDOW_KEY));
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      const asked = await phone.until((frame) => frame.type === "rekey" || frame.type === "ack", WAIT_MS);
      expect(asked.frame.type).toBe("rekey");
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      // the first judgment writes the window's record: a second code-shaped message, a new id, before the keys is judged too (not stored, not acknowledged)
      phone.send({ type: "send", clientMessageId: "m-3", text: "654321" });
      await vi.waitFor(() => expect(phone.arrivals.filter(({ frame }) => frame.type === "rekey").length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      expect(await dumpOf(world.person.name)).not.toContain("654321");
      expect((await windowOf(world.person.name))?.ids.map(([id]) => id)).toEqual(["m-2", "m-3"]);
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
      phone.send(session);
      await signin(phone, "open");
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await signin(phone, "filled");
      expect(opened).toEqual([CODE]);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "judges a code typed by a device that cannot say what it tapped, whatever the tap filters guess: with the filters unseeded it is not acknowledged before the session and no digit is kept (G13)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // an erase, a failed seed or a new filter key leaves the past unkept: the filters then judge every message an outside tap
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete("taps.seeded"));
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      const asked = await phone.until((frame) => frame.type === "rekey" || frame.type === "ack", WAIT_MS);
      expect(asked.frame.type).toBe("rekey");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
      phone.send(session);
      await signin(phone, "open");
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await signin(phone, "filled");
      expect(opened).toEqual([CODE]);
      expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
      expect(JSON.stringify(phone.arrivals)).not.toMatch(codeAsCode());
      expect(world.logged.join("\n")).not.toMatch(codeAsCode());
      expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
    },
    WAIT_MS * 4,
  );

  it(
    "stores and acknowledges a number that looks like a code when no code has been awaited, though the keys are not back, as any message without keys is (G12)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const { phone } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: "2025" });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      expect(JSON.stringify(phone.arrivals)).not.toContain("That looked like");
      expect(await dumpOf(world.person.name)).not.toContain("That looked like");
      // no window is open: nothing awaited a code
      expect((await windowOf(world.person.name))?.until ?? 0).toBeLessThanOrEqual(Date.now());
      expect((await windowOf(world.person.name))?.ids ?? []).toEqual([]);
    },
    WAIT_MS * 3,
  );

  it(
    "notes a reply that is only a code when it is sent before the keys are back, so its resend after the request ended and the window shut is the code's (G14)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // a restart, and a reply that holds the code arrives before any session: the reply's lookup cannot read the message it answers, and used to answer first
      // (the text opens with the quote of the message it answers, and names it: the probe's shape, not a bare number)
      expect(REPLY.text).toBe(`> Sign me in at Example\n\n${CODE}`);
      expect(REPLY.replyTo).toEqual({ messageId: "m-1", quote: "Sign me in at Example" });
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", ...REPLY });
      const asked = await phone.until((frame) => frame.type === "rekey" || frame.type === "ack", WAIT_MS);
      expect(asked.frame.type).toBe("rekey");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      expect((await windowOf(world.person.name))?.ids.map(([id]) => id)).toEqual(["m-2"]);

      // the session comes, the request ends, a long time passes: the resend is still the code's
      phone.send(session);
      const request = await signin(phone, "open");
      phone.send({ type: "signin_decline", requestId: request.requestId });
      await signin(phone, "declined");
      await shutWindow(world.person.name);
      phone.send({ type: "send", clientMessageId: "m-2", ...REPLY });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      const said = await phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.text.startsWith("That looked like"), WAIT_MS);
      expect(said.frame).toMatchObject({ text: NOT_SENT });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(opened).toEqual([]);
      await holdsNoDigit(world, [phone], modelSaw);
    },
    WAIT_MS * 5,
  );

  it(
    "judges a send and a steer that are only a code by shape alone while the Sylo is held back from a computer, with no window, no request and no sign-in record, noting their ids, so their resends after a take-back that brings a shut window are the code's (G16)",
    async () => {
      const opened: string[] = [];
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker(opened), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      const modelSaw = spyOnModel(mocked);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const first = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });

      // the state a Sylo has after the move home wiped the cloud object (`wipeAllButRelay`): no window, no sign-in record, no request; the back record holds
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        state.storage.kv.delete(CODE_WINDOW_KEY);
        state.storage.kv.delete(SIGNINS_KEY);
        state.storage.kv.delete(ATTEMPTS_KEY);
        state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "waiting", cleared: true });
      });
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      phone.send({ type: "steer", clientMessageId: "m-3", runId: first.runId, text: CODE });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);
      const noted = await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => ({
        held: state.storage.kv.get(HELD_IDS_KEY) as { ids: [string, number][] } | undefined,
        window: state.storage.kv.get(CODE_WINDOW_KEY),
        requests: state.storage.kv.get(SIGNINS_KEY),
      }));
      expect(noted.held?.ids.map(([id]) => id)).toEqual(["m-2", "m-3"]);
      expect(noted.window).toBeUndefined();
      expect(noted.requests).toBeUndefined();

      // the take-back brings a shut window (what a package made before the request, or a tail after it, holds) and the hold ends; the ids stay (G18, G19)
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        state.storage.kv.put(CODE_WINDOW_KEY, { until: 0, ids: [] });
        state.storage.kv.delete(BACK_KEY);
      });
      phone.send(session);
      await new Promise((resolve) => setTimeout(resolve, 300));
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2", WAIT_MS);
      phone.send({ type: "steer", clientMessageId: "m-3", runId: first.runId, text: CODE });
      await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-3", WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const lines = phone.arrivals.flatMap(({ frame }) =>
        frame.type === "message" && frame.from === "person" && frame.text !== "Sign me in at Example" ? [frame.text] : [],
      );
      expect(lines).toEqual([NOT_SENT, NOT_SENT]);
      expect(opened).toEqual([]);
      await holdsNoDigit(world, [phone], modelSaw);
      // the next save folded the ids into the window
      const after = await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.get(HELD_IDS_KEY));
      expect(after).toBeUndefined();
    },
    WAIT_MS * 5,
  );

  it(
    "keeps the ids judged a code while the Sylo was held back through the real take-back, the package's own window shut: the Sylo's import and the move back's kept set (G19)",
    async () => {
      const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: new FakeGmail().answer });
      const world = await setUp(mocked, serving(server), LOGIN, { configure: codeBroker([]), task: CODE_TASK, minor: SIGNIN_CODE_MINOR });
      // a home period in the person's chain, a package made in it, and the head that brings the Sylo back to the cloud
      const person = homePerson(world.person);
      const blobs = new Blobs();
      await runInDurableObject(anyStub(), async (_instance, state) => {
        const keys = await keysFor(state.storage, person);
        makeEveryTable(state.storage);
        // this object has written a row of its own already
        state.storage.sql.exec("DELETE FROM diagnostics");
        fillStorage(state.storage);
        const done = await exportPackage({
          storage: state.storage,
          keys: packageKeys(keys, person),
          signer: homeSigner(person),
          sink: blobs,
          purpose: "backup",
          now: () => Date.now(),
        });
        if (!done.ok) {
          throw new Error(`the export was refused: ${done.code}`);
        }
      });
      const last = person.chain.last();
      const statement = person.device.sign(
        "home",
        { account: person.account, prev: last.head, seq: last.seq + 1, from: person.chain.home(), at: Date.now() - 1000 },
        "passcode",
      );
      if (!statement.ok) {
        throw new Error("no statement");
      }
      const head = person.device.signHomeHead({ chain: person.chain, statement: statement.signed, home: null, at: Date.now() - 1000 });
      if (!head.ok) {
        throw new Error("no head");
      }
      person.chain.extend(head.head);
      person.heads.push(head.head);
      for (const [id, bytes] of blobs.held) {
        world.backend.blobs.set(`${encodeBase64url(person.account)}/${id}`, { scope: "core", envelope: bytes });
      }

      // the cloud object as the move home leaves it, held back: no window, no sign-in record; a code is sent
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        state.storage.kv.delete(CODE_WINDOW_KEY);
        state.storage.kv.delete(SIGNINS_KEY);
        state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "waiting", cleared: true });
      });
      const { phone, session } = await reconnect(world);
      phone.send({ type: "send", clientMessageId: "m-2", text: CODE });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(phone.arrivals.some(({ frame }) => frame.type === "ack")).toBe(false);

      // the session comes, and the Sylo takes the package: the computer's storage replaces this one's
      phone.send(session);
      const read = async () =>
        runInDurableObject(syloStub(env, world.person.name), (_instance, state) => ({
          stage: (state.storage.kv.get(BACK_KEY) as { stage?: string } | undefined)?.stage,
          held: state.storage.kv.get(HELD_IDS_KEY) as { ids: [string, number][] } | undefined,
        }));
      // the first look at the packages can come before the backend has the session's intent registered (as the app's does); the session sent again is the next try
      await vi.waitFor(
        async () => {
          if (!["imported", "done"].includes((await read()).stage ?? "")) {
            phone.send(session);
          }
          expect(["imported", "done"]).toContain((await read()).stage);
        },
        { timeout: WAIT_MS, interval: 1000 },
      );
      // it was a real import: the computer's storage replaced this one's
      expect(world.logged.join("\n")).toContain('"event":"package.imported","purpose":"back"');
      // the package brought no window and no sign-in record of its own, and the id noted in the hold is still judged
      const after = await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        const keeper = new SigninKeeper({
          kv: {
            get: (key) => state.storage.kv.get(key),
            put: (key, value) => state.storage.kv.put(key, value),
            delete: (key) => void state.storage.kv.delete(key),
          },
          keys: () => undefined,
        });
        const later = Date.now() + 10 * CODE_TAIL_MS;
        return { judged: keeper.judge("m-2", later), other: keeper.judge("m-9", later) };
      });
      expect(after).toEqual({ judged: true, other: false });
    },
    WAIT_MS * 5,
  );
});
