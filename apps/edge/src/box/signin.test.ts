// Signing in from a device end to end in workerd: a browser task's call is refused for a password field, your Sylo asks a fake broker for a
// fill offer and opens a sign-in request on the person's full devices, one of them answers with a seal from the crypto objects spec's
// vectors, which goes to the box's `fill` unread, and the task reads that the field was filled and the page as it is now. Never on a site
// your Sylo doesn't fill; and the seal is in no log, no storage, no other frame and nothing the model reads.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { COMPANION_MINOR, PING_WIRE, SIGNIN_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { PREFS_CHROMES_MINOR } from "@sylo/protocol/client/prefs";
import { VISIBILITY_MINOR } from "@sylo/protocol/client/visibility";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CLIENT_SILENT_MS } from "../clients-heard.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, type TestBackend, TestBrowser } from "../test-backend.ts";
import { connect, connectCompanion, type Device } from "../test-device.ts";
import { notShownLine, stoppedLine } from "./signin-flow.ts";
import { CLOSED_BY_WORDS, SIGNIN_MAX_MS } from "./signins.ts";
import {
  BANK,
  dumpOf,
  fillVectors,
  LOGIN,
  type Mocked,
  readByTask,
  type SetUpOptions,
  setUp as setUpWorld,
  signin,
  signins,
  WAIT_MS,
  type World,
} from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

const { fill: FILL_ID, key: FILL_KEY, seal: SEAL } = fillVectors();

/** The backend's answers in place of the network, and what the Worker logged, which the list it returns holds. */
function serve(backend: TestBackend): readonly string[] {
  const logged: string[] = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
  const log = console.log;
  vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
    logged.push(lines.map(String).join(" "));
    log(...lines);
  });
  return logged;
}

const setUp = (site: string, options?: SetUpOptions): Promise<World> => setUpWorld(mocked, serve, site, options);

/** The card notifications the backend was asked for. */
const cardsPushed = (world: World): number => world.backend.notified.filter(({ body }) => (body as { kind?: string }).kind === "card").length;

/** A task that fills the password field from the saved login and ends its reply: the request waits on the person, and the task asks nothing beside it. */
const FILL_THEN_ANSWER = [{ commands: ["sylo browser fill --ref e2"] }, { text: ["You're signed in."] }] as const;

/** A browser's web login, connected as a companion at `minor`: it holds no key and gets no sign-in request. */
async function webLogin(world: World, minor = COMPANION_MINOR): Promise<Device> {
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = world.person.grant(browser.publicKey);
  world.backend.putDeposit(world.person, grant);
  const web = await connectCompanion(world.person.name, encodeBase64url(grant.id));
  const welcome = (await web.open(0, minor)).find((frame) => frame.type === "welcome");
  const proof = await browser.proof({
    account: world.person.account,
    grant: grant.id,
    activationKey: welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "",
    challenge: welcome?.type === "welcome" ? (welcome.challenge ?? "") : "",
  });
  web.send({ type: "companion", grant: grant.intent, proof });
  await web.answered();
  return web;
}

describe("signing in from a device", () => {
  it(
    "opens a sign-in request for a refused password field, relays the first device's seal to the box unread, and the task reads it filled",
    async () => {
      const world = await setUp(LOGIN);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      expect(opened).toEqual({
        type: "signin",
        requestId: opened.requestId,
        state: "open",
        runId: opened.runId,
        fill: FILL_ID,
        key: FILL_KEY,
        origin: "https://login.example.com",
        top: "https://www.example.com",
        field: "password",
        username: true,
        expires: opened.expires,
      });
      // a request has no clock of its own: it is open as long as its task waits, a day at most
      expect(opened.expires - Date.now()).toBeLessThanOrEqual(SIGNIN_MAX_MS);
      expect(await signin(world.laptop, "open")).toEqual(opened);
      const broker = world.box.brokers[0];
      // The box was asked for the very field the refused call named, for the task's run.
      expect(broker?.calls.find((call) => call.op === "fill_offer")?.args).toEqual({ run: opened.runId, ref: "e2", role: "password", name: "Password" });
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      // (the refused call's words are the CLI's own, tested there; here the task makes no third call until the attempt tells it how the sign-in ended)

      world.phone.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect(await signin(world.phone, "filling")).toEqual({ ...opened, state: "filling", mine: true });
      expect(await signin(world.laptop, "filling")).toEqual({ ...opened, state: "filling" });
      expect(await signin(world.phone, "filled")).toEqual({ ...opened, state: "filled", mine: true });
      expect(await signin(world.laptop, "filled")).toEqual({ ...opened, state: "filled" });
      expect(broker?.calls.filter((call) => call.op === "fill").map((call) => call.args)).toEqual([{ fill: FILL_ID, sealed: SEAL }]);

      // The task reads, as the answer to its question, that the field is filled and the page as it is now; then it ends, and the box drops
      // the run's fill key.
      const ended = await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(ended.frame).toMatchObject({ runId: opened.runId, outcome: "done" });
      // (the attempt loads the site anew after its submit; the fake box's page still shows a sign-in form, so the answer is that the site does not show them signed in)
      expect(readByTask(world.task).at(-1)).toBe(notShownLine("example.com"));
      await vi.waitFor(() => expect(broker?.ops()).toContain("fill_end"), { timeout: WAIT_MS });
      expect(broker?.calls.find((call) => call.op === "fill_end")?.args).toEqual({ run: opened.runId });

      // The laptop's late answer gets the request as it ended, and changes nothing; one for a request never held is refused.
      await world.laptop.drain();
      world.laptop.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      world.laptop.send({ type: "signin_answer", requestId: "no-such-request", sealed: SEAL });
      const answered = await world.laptop.drain();
      expect(answered.filter((frame) => frame.type === "signin")).toEqual([{ ...opened, state: "filled" }]);
      expect(answered.filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "invalid_frame" })]);
      expect(broker?.ops().filter((op) => op === "fill")).toHaveLength(1);

      // An older app's connection gets none of it; and the seal is in nothing your Sylo kept, logged or told anyone.
      expect(signins(world.older)).toEqual([]);
      expect(JSON.stringify([...world.phone.arrivals, ...world.laptop.arrivals, ...world.older.arrivals])).not.toContain(SEAL.slice(0, 40));
      expect(world.logged.join("\n")).not.toContain(SEAL.slice(0, 40));
      expect(world.logged.join("\n")).not.toContain((opened.key ?? "").slice(0, 40));
      expect(JSON.stringify(world.task.calls.map((call) => call.messages))).not.toContain(SEAL.slice(0, 40));
      expect(await dumpOf(world.person.name)).not.toContain(SEAL.slice(0, 40));
      // The password the seal holds (the vectors' own) is in no command result, no context, no log and nothing kept either: only the device and the box ever hold it.
      const everything = [
        readByTask(world.task).join("\n"),
        JSON.stringify(world.task.calls.map((call) => call.messages)),
        world.logged.join("\n"),
        await dumpOf(world.person.name),
      ].join("\n");
      expect(everything).not.toContain("correct horse battery staple");
    },
    WAIT_MS * 3,
  );

  it(
    "sends the cloud box's request to every full device whatever minor it speaks, ignores a switch an older device sets on the account, and takes the answer of an older build as of any other",
    async () => {
      const world = await setUp(LOGIN, { minor: PREFS_CHROMES_MINOR });
      const older = await connect(world.person.name);
      await older.open(0, PREFS_CHROMES_MINOR - 1);
      // a device that still has the retired switch turns it on: nothing is kept, and nothing is told back
      world.phone.send({ type: "prefs_set", chromesOnly: true });
      const told = await world.laptop.until((frame) => frame.type === "prefs", WAIT_MS);
      expect(told.frame).toEqual({ type: "prefs", at: 0 });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      expect(await signin(world.laptop, "open")).toEqual(opened);
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      // the older build is sent it too, and its answer fills
      expect(await signin(older, "open")).toEqual(opened);
      older.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect(await signin(world.phone, "filled")).toEqual({ ...opened, state: "filled" });
      expect(world.box.brokers[0]?.ops().filter((op) => op === "fill")).toHaveLength(1);
      // the task's turn ends before the test does, so it takes nothing from the next test's task
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
    },
    WAIT_MS * 3,
  );

  it(
    "tells the task when the box couldn't fill it, the request ending failed with the box's code",
    async () => {
      const world = await setUp(LOGIN, {
        configure: (broker) => {
          broker.fillAnswer = () => ({ outcome: "refused", code: "unsafe_frame" });
        },
      });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      world.laptop.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect(await signin(world.laptop, "failed")).toEqual({ ...opened, state: "failed", code: "unsafe_frame", mine: true });
      expect(await signin(world.phone, "failed")).toEqual({ ...opened, state: "failed", code: "unsafe_frame" });
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      // (the attempt stops where the box took nothing, with its fixed words: no way in on this page)
      expect(readByTask(world.task).at(-1)).toBe(stoppedLine("no_way_in", "example.com"));
    },
    WAIT_MS * 3,
  );

  it(
    "closes every device's card when a browser's web login answers the task in words, and the task reads that nothing was filled, then the words",
    async () => {
      const world = await setUp(LOGIN);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      // A browser's web login holds no key and gets no request: its "Not now" on the hand-over is words to the task (client protocol, rule 342).
      const web = await webLogin(world);
      web.send({ type: "steer", runId: opened.runId, text: "Not now.", clientMessageId: "m-2" });
      expect(await signin(world.phone, "declined")).toEqual({ ...opened, state: "declined" });
      expect(await signin(world.laptop, "declined")).toEqual({ ...opened, state: "declined" });
      // The browser holds no key: it is told of no request, before or after.
      expect(signins(web)).toEqual([]);
      // The task resumes and reads that the request closed with nothing filled, then the person's words.
      await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThan(2), { timeout: WAIT_MS });
      const read = JSON.stringify(world.task.calls.at(-1)?.messages);
      expect(read).toContain(CLOSED_BY_WORDS);
      // and is never left thinking the page stays: the window ends with the task
      expect(CLOSED_BY_WORDS).toContain("Your window closes when your reply ends the task");
      expect(read).toContain("Not now.");
      expect(read.indexOf(CLOSED_BY_WORDS)).toBeLessThan(read.lastIndexOf("Not now."));
      // A seal after the words fills nothing.
      await world.phone.drain();
      world.phone.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect((await world.phone.drain()).filter((frame) => frame.type === "signin")).toEqual([{ ...opened, state: "declined" }]);
      expect(world.box.brokers[0]?.ops()).not.toContain("fill");
    },
    WAIT_MS * 3,
  );

  it(
    "asks no phone at Transcendence acting first, with every connection out of sight or closed",
    async () => {
      // Nothing waits on the person at that level, so nothing is pushed to them (rule 591); they are told after, in the chat.
      const world = await setUp(LOGIN, { task: FILL_THEN_ANSWER, minor: VISIBILITY_MINOR });
      // a device that carries the mark of acting first chooses the level, and speaks `signin_hold`, so the request waits on it instead of the task stopping at once
      const marked = await connect(world.person.name);
      marked.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0+acts-first", caps: ["signin_answers", "signin_hold"] });
      const opened = await marked.drain();
      const found = opened.find((frame) => frame.type === "welcome");
      const { id: _, ...session } = world.person.session(found?.type === "welcome" ? (found.activationKey ?? "") : "");
      marked.send(session);
      await marked.drain();
      const shown = marked.arrivals.flatMap(({ frame }) => (frame.type === "autonomy" ? [frame] : [])).at(-1);
      if (shown === undefined) {
        throw new Error("no autonomy in the sync");
      }
      marked.send({ type: "autonomy_set", opId: "op-1", level: "transcendence", version: shown.version, store: shown.store });
      await marked.until((frame) => frame.type === "autonomy_result" && frame.opId === "op-1" && frame.outcome === "done", WAIT_MS);
      for (const device of [world.phone, world.laptop, marked]) {
        device.send({ type: "visibility", hidden: true });
      }
      world.older.close();
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(0);
    },
    WAIT_MS * 4,
  );

  it(
    "asks a phone at Transcendence, once, when a device says it asks first (a login kept for another page of the site, change signin-site-asks-once)",
    async () => {
      // The ask-once card at Transcendence must not wait unseen. The request is weighed again when the device's `level` comes, after the window.
      const world = await setUp(LOGIN, { task: FILL_THEN_ANSWER, minor: VISIBILITY_MINOR });
      const marked = await connect(world.person.name);
      marked.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0+acts-first", caps: ["signin_answers", "signin_hold"] });
      const opened = await marked.drain();
      const found = opened.find((frame) => frame.type === "welcome");
      const { id: _, ...session } = world.person.session(found?.type === "welcome" ? (found.activationKey ?? "") : "");
      marked.send(session);
      await marked.drain();
      const shown = marked.arrivals.flatMap(({ frame }) => (frame.type === "autonomy" ? [frame] : [])).at(-1);
      if (shown === undefined) {
        throw new Error("no autonomy in the sync");
      }
      marked.send({ type: "autonomy_set", opId: "op-1", level: "transcendence", version: shown.version, store: shown.store });
      await marked.until((frame) => frame.type === "autonomy_result" && frame.opId === "op-1" && frame.outcome === "done", WAIT_MS);
      for (const device of [world.phone, world.laptop, marked]) {
        device.send({ type: "visibility", hidden: true });
      }
      world.older.close();
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(0);
      marked.send({ type: "signin_hold", requestId: request.requestId, state: "needs_you", why: "level" });
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      // and once: the same word again pushes nothing more
      marked.send({ type: "signin_hold", requestId: request.requestId, state: "needs_you", why: "level" });
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(1);
      expect(JSON.stringify(world.backend.notified)).not.toContain("example.com");
    },
    WAIT_MS * 5,
  );

  it(
    "keeps the request of a task's sign-in open and asks a phone when a device says it asks first, and signs in on the person's yes",
    async () => {
      const world = await setUp(LOGIN, { minor: CAPS_MINOR, caps: ["signin_answers", "signin_hold"] });
      for (const device of [world.phone, world.laptop]) {
        device.send({ type: "visibility", hidden: true });
      }
      world.older.close();
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.phone, "open");
      world.phone.send({ type: "signin_hold", requestId: request.requestId, state: "needs_you", why: "level" });
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      expect(signins(world.phone).at(-1)?.state).toBe("open");
      expect(world.box.brokers[0]?.ops()).not.toContain("fill");
      world.phone.send({ type: "signin_answer", requestId: request.requestId, sealed: SEAL });
      expect(await signin(world.phone, "filled")).toMatchObject({ requestId: request.requestId, state: "filled" });
      await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(readByTask(world.task).at(-1)).toBe(notShownLine("example.com"));
      expect(world.logged.join("\n")).not.toContain(SEAL.slice(0, 40));
    },
    WAIT_MS * 4,
  );

  it(
    "closes nothing for a steer sent again after a lost acknowledgement, even when the task has asked for a newer request since",
    async () => {
      const typing = { commands: ['sylo browser type --ref e2 --text "hunter2"'] };
      const world = await setUp(LOGIN, { task: [typing, typing, { text: ["You're signed in."] }] });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const first = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      const web = await webLogin(world);
      web.send({ type: "steer", runId: first.runId, text: "Not now.", clientMessageId: "m-2" });
      await signin(world.phone, "declined");
      // The task reads the words and types again: a newer request, which the words never saw.
      const { frame } = await world.phone.until((each) => each.type === "signin" && each.state === "open" && each.requestId !== first.requestId, WAIT_MS);
      const second = frame as SigninFrame;
      await world.phone.drain();
      // The same steer arrives again, as after a lost acknowledgement: it is only acknowledged, and the newer request stays open.
      web.send({ type: "steer", runId: first.runId, text: "Not now.", clientMessageId: "m-2" });
      await web.answered();
      expect((await world.phone.drain()).filter((each) => each.type === "signin")).toEqual([]);
      // A new message of the person's does close it.
      web.send({ type: "steer", runId: first.runId, text: "Please stop.", clientMessageId: "m-3" });
      await world.phone.until((each) => each.type === "signin" && each.requestId === second.requestId && each.state === "declined", WAIT_MS);
    },
    WAIT_MS * 3,
  );

  it(
    "stops the attempt and tells the task when the person declines, and every device hears it",
    async () => {
      const world = await setUp(LOGIN);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      world.phone.send({ type: "signin_decline", requestId: opened.requestId });
      expect(await signin(world.laptop, "declined")).toEqual({ ...opened, state: "declined" });
      // A seal after the decline fills nothing.
      await world.laptop.drain();
      world.laptop.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect((await world.laptop.drain()).filter((frame) => frame.type === "signin")).toEqual([{ ...opened, state: "declined" }]);
      expect(world.box.brokers[0]?.ops()).not.toContain("fill");
      // The attempt stops on the decline, and the task reads the one answer: they chose Not now.
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(3), { timeout: WAIT_MS });
      expect(readByTask(world.task).at(-1)).toBe(stoppedLine("declined", "example.com"));
      // A device that connects now gets no request that isn't open or filling in its sync.
      const later = await connect(world.person.name);
      expect((await later.open(0, SIGNIN_MINOR)).filter((frame) => frame.type === "signin")).toEqual([]);
    },
    WAIT_MS * 3,
  );

  it(
    "ends an open request taken when the person takes the browser over, with no decline, and every device's card hears it",
    async () => {
      const world = await setUp(LOGIN);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      world.phone.send({ type: "view_open", requestId: "open-1", runId: opened.runId });
      const { frame: offer } = await world.phone.until((frame) => frame.type === "view_offer", WAIT_MS);
      if (offer.type !== "view_offer") {
        throw new Error("no view offer");
      }
      world.phone.send({ type: "view_control", view: offer.view, take: true });
      expect(await signin(world.phone, "taken")).toEqual({ ...opened, state: "taken" });
      expect(await signin(world.laptop, "taken")).toEqual({ ...opened, state: "taken" });
      // A seal sent after it fills nothing: the device hears how the request ended.
      await world.laptop.drain();
      world.laptop.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect((await world.laptop.drain()).filter((frame) => frame.type === "signin")).toEqual([{ ...opened, state: "taken" }]);
      expect(world.box.brokers[0]?.ops()).not.toContain("fill");
    },
    WAIT_MS * 3,
  );

  // What the model reads where no request opened: the words of a field only the person types.

  it(
    "opens a request on a bank's page like on any other: no list of ours refuses it before the box is asked for an offer",
    async () => {
      const world = await setUp(BANK);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at my bank" });
      const opened = await signin(world.phone, "open");
      expect(opened).toMatchObject({ state: "open", field: "password" });
      expect(world.box.brokers[0]?.ops()).toContain("fill_offer");
    },
    WAIT_MS * 2,
  );

  it(
    "opens a request when the offer's frame is a payment provider's: the frame is judged as the person's own never-fill sites say, on their devices",
    async () => {
      const world = await setUp(LOGIN, {
        configure: (broker) => {
          broker.offerOrigin = "https://www.paypal.com";
        },
      });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const opened = await signin(world.phone, "open");
      expect(opened).toMatchObject({ state: "open", origin: "https://www.paypal.com" });
      expect(world.box.brokers[0]?.ops()).toContain("fill_offer");
    },
    WAIT_MS * 2,
  );
});

describe("a sign-in request while the device in front dies with no close", () => {
  // These objects count a silent client connection gone, as every deployment does (`CLIENT_SILENCE` is off in the tests' bindings; vitest.main.ts).
  const silenceOn = (): SetUpOptions => {
    (globalThis as { clientSilence?: true | undefined }).clientSilence = true;
    onTestFinished(() => {
      (globalThis as { clientSilence?: true | undefined }).clientSilence = undefined;
      vi.useRealTimers();
    });
    return { task: FILL_THEN_ANSWER, minor: CAPS_MINOR, caps: ["signin_answers", "signin_hold"], modes: true };
  };
  /**
   * The device in front says the request waits on the person (`signin_hold` `level`): the phones are asked only for a request no device answers by
   * itself. Returns a time just after the object heard it.
   */
  const asksFirst = async (device: Device, request: SigninFrame): Promise<number> => {
    device.send({ type: "signin_hold", requestId: request.requestId, state: "needs_you", why: "level" });
    await device.drain();
    return Date.now();
  };
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
  /** The edge's clock at `ms` past `start`; timers still run on the real clock. */
  const clockAt = (start: number, ms: number): void => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + ms);
  };
  const storedAlarm = (world: World): Promise<number | null> =>
    runInDurableObject(syloStub(modes, world.person.name), (_instance, state) => state.storage.getAlarm());
  /**
   * The person declines the request on a device that connects now (the test's own may be let go of), which stops its task: nothing is left waiting on the
   * request, so the alarm runs that drove the task end too, and are waited for. One left driving it is aborted at the test's end.
   */
  const declined = async (world: World, request: SigninFrame, runs: readonly Promise<boolean>[] = []): Promise<void> => {
    const back = await connect(world.person.name, modes);
    await back.open(0, CAPS_MINOR, undefined, ["signin_answers", "signin_hold"]);
    back.send({ type: "signin_decline", requestId: request.requestId });
    await signin(back, "declined");
    await back.until((frame) => frame.type === "run_end" && frame.runId === request.runId, WAIT_MS);
    for (const run of runs) {
      expect(await run).toBe(true);
    }
  };

  it(
    "counts a connection silent for 75 s as no one in front: the request is pushed when the last other device goes out of sight",
    async () => {
      // Breaks if `#personInFront` still counts a connection nothing has been heard on for the limit: the dead phone would hold the push back for good.
      const world = await setUp(LOGIN, silenceOn());
      world.older.close();
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      const start = await asksFirst(world.phone, request);
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(0);
      // the phone walked out of Wi-Fi after its word; the laptop, still heard, goes out of sight
      clockAt(start, CLIENT_SILENT_MS + 1_000);
      world.laptop.send({ type: "visibility", hidden: true });
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      await declined(world, request);
    },
    WAIT_MS * 4,
  );

  it(
    "is pushed at the alarm set for when the only device in front would turn silent, once",
    async () => {
      // Breaks if nothing wakes the object when the device in front turns silent: the request waits unseen until some later alarm or sync.
      const world = await setUp(LOGIN, silenceOn());
      world.older.close();
      world.laptop.close();
      await world.phone.drain();
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.phone, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      const start = await asksFirst(world.phone, request);
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(0);
      const alarm = await storedAlarm(world);
      expect(alarm).not.toBeNull();
      // the phone's own silence, not an earlier alarm of something else
      expect(alarm ?? 0).toBeGreaterThanOrEqual(start + CLIENT_SILENT_MS - 5_000);
      expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(start + CLIENT_SILENT_MS + 1_000);
      clockAt(start, CLIENT_SILENT_MS + 1_000);
      // (the alarm goes on to drive the task that waits on the request, until the request ends below)
      const ran = runDurableObjectAlarm(syloStub(modes, world.person.name)).catch(() => false);
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      // and once: none again after the window
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(1);
      await declined(world, request, [ran]);
    },
    WAIT_MS * 4,
  );

  it(
    "arms no look at the silence of the device in front once the phones were asked: they cannot be asked again for the request",
    async () => {
      // Breaks if the alarm keeps waking the object for the silence of the device in front after the push: a wake every 75 s for up to a day, each pushing nothing.
      const world = await setUp(LOGIN, silenceOn());
      world.older.close();
      world.phone.send({ type: "visibility", hidden: true });
      await world.phone.drain();
      world.laptop.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.laptop, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      await asksFirst(world.laptop, request);
      // the person walks away from the laptop: the phones are asked
      world.laptop.send({ type: "visibility", hidden: true });
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      // and comes back to it, leaving the request unanswered
      world.laptop.send({ type: "visibility", hidden: false });
      await world.laptop.drain();
      const backAt = Date.now();
      clockAt(backAt, CLIENT_SILENT_MS - 10_000);
      const steps = world.logged.length;
      const ran = runDurableObjectAlarm(syloStub(modes, world.person.name)).catch(() => false);
      // the alarm's look at the connections is over once its next step begins
      await vi.waitFor(() => expect(world.logged.slice(steps).some((line) => line.includes('"step":"vault"'))).toBe(true), { timeout: WAIT_MS });
      const alarm = await storedAlarm(world);
      expect(alarm === null || alarm < backAt + CLIENT_SILENT_MS - 5_000 || alarm > backAt + CLIENT_SILENT_MS + 5_000).toBe(true);
      await declined(world, request, [ran]);
      expect(cardsPushed(world)).toBe(1);
    },
    WAIT_MS * 5,
  );

  it.each(["keepalive", "frame"] as const)(
    "goes on looking while the device in front is heard (a %s), and pushes once it turns silent: the request still waits on the person",
    async (heardBy) => {
      // Breaks if a device in front heard after the hold ends the watch: the request then waits unseen once that device dies, for as long as it stays open.
      const world = await setUp(LOGIN, silenceOn());
      world.older.close();
      world.phone.send({ type: "visibility", hidden: true });
      await world.phone.drain();
      world.laptop.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const request = await signin(world.laptop, "open");
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      await asksFirst(world.laptop, request);
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(0);
      // the laptop in front is heard after the request opened; then its lid shuts with no word and no close
      if (heardBy === "keepalive") {
        const pongs = world.laptop.arrivals.filter(({ frame }) => frame.type === "pong").length;
        world.laptop.sendText(PING_WIRE);
        await vi.waitFor(() => expect(world.laptop.arrivals.filter(({ frame }) => frame.type === "pong").length).toBe(pongs + 1), { timeout: WAIT_MS });
      } else {
        world.laptop.send({ type: "typing" });
        await world.laptop.drain();
      }
      const heardAt = Date.now();
      const before = await storedAlarm(world);
      clockAt(heardAt, CLIENT_SILENT_MS - 10_000);
      // (each alarm goes on to drive the task that waits on the request, until the request ends below)
      const first = runDurableObjectAlarm(syloStub(modes, world.person.name)).catch(() => false);
      // the alarm came before the laptop would turn silent: the object wakes again when it would
      await vi.waitFor(
        async () => {
          const alarm = await storedAlarm(world);
          expect(alarm).not.toBe(before);
          expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(heardAt + CLIENT_SILENT_MS + 1_000);
        },
        { timeout: WAIT_MS },
      );
      expect(cardsPushed(world)).toBe(0);
      clockAt(heardAt, CLIENT_SILENT_MS + 1_000);
      const second = runDurableObjectAlarm(syloStub(modes, world.person.name)).catch(() => false);
      await vi.waitFor(() => expect(cardsPushed(world)).toBe(1), { timeout: WAIT_MS });
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      expect(cardsPushed(world)).toBe(1);
      await declined(world, request, [first, second]);
    },
    WAIT_MS * 5,
  );
});
