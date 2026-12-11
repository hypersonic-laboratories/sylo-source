// `sylo browser fill` end to end in workerd: a browser task asks the person's devices to fill a password field with no call refused first,
// your Sylo asks a fake broker for that field's offer and opens the same sign-in request a refusal does, the task waits on it, handed over,
// and reads that the field was filled once a device's seal went to the box; with none of the person's apps connected, they are notified as
// of a card. For a field the box fills nothing into, or with no offer, no request opens and the task reads
// what to do instead.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { VAULT_HANDOVER_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_TAG } from "../hosts.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { NEEDS_STEP } from "./signin-flow.ts";
import { FILLED } from "./signins.ts";
import {
  BANK,
  fillVectors,
  LOGIN,
  type Mocked,
  readByTask as readFenced,
  type SetUpOptions,
  setUp as setUpWorld,
  signin,
  signins,
  WAIT_MS,
  type World,
} from "./test-signin.ts";

/** The loop fences what a page handed the task (`fence-outside.ts`); these tests are about the text inside, so the two marker lines are taken off. */
const unfenced = (body: string): string =>
  body.replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "").replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");
const readByTask = (task: Parameters<typeof readFenced>[0]): string[] => readFenced(task).map(unfenced);

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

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

/** A promise a test settles when it chooses: what a scripted reply waits on before it ends. */
function gate(): { readonly held: Promise<void>; readonly release: () => void } {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** Waits until the Sylo has let go of every client connection the test closed. */
function noClients(name: string): Promise<void> {
  return vi.waitFor(async () => {
    const open = await runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets(CLIENT_TAG).length);
    expect(open).toBe(0);
  });
}

// The commands spec's words (rules 105 and 106).
const ASKED = "Their device asks them to fill it in. End your reply now and wait: what comes of it is your next message.";
const FILLED_BY_LEVEL = FILLED.replace(
  " The page as it is now:",
  " Their level lets it sign in without asking, so once you see you're signed in, tell them in your reply. The page as it is now:",
);
const FILL_THEN_ANSWER = [{ commands: ["sylo browser fill --ref e2"] }, { text: ["You're signed in."] }] as const;

describe("sylo browser fill", () => {
  it(
    "opens a sign-in request for the field it names with no call refused, and the task waits on it, handed over, until it fills",
    async () => {
      const world = await setUp(LOGIN, { task: FILL_THEN_ANSWER });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const opened = await signin(world.phone, "open");
      expect(opened).toMatchObject({ state: "open", fill: FILL_ID, key: FILL_KEY, origin: "https://login.example.com", field: "password" });
      const broker = world.box.brokers[0];
      // The box was asked for the field the command named, as the task last saw it, and typed nothing.
      expect(broker?.calls.find((call) => call.op === "fill_offer")?.args).toEqual({ run: opened.runId, ref: "e2", role: "password", name: "Password" });
      expect(broker?.ops()).not.toContain("type");
      // The task waits on the request, asking the person to take over, and makes no model call while it does.
      // (the attempt's own "Signing in" update comes first; a device that says nothing of its requests has the card as the person's from the start)
      const { frame: waiting } = await world.phone.until(
        (frame) => frame.type === "run_update" && frame.state === "waiting" && frame.handover === true,
        WAIT_MS,
      );
      expect(waiting).toMatchObject({ runId: opened.runId, handover: true });
      // a connection below the minor that added `vault` is not told (rule 915)
      expect(waiting).not.toHaveProperty("vault");
      expect(world.task.calls).toHaveLength(2);

      world.phone.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      expect(await signin(world.laptop, "filled")).toEqual({ ...opened, state: "filled" });
      expect(broker?.calls.filter((call) => call.op === "fill").map((call) => call.args)).toEqual([{ fill: FILL_ID, sealed: SEAL }]);
      const ended = await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(ended.frame).toMatchObject({ runId: opened.runId, outcome: "done" });
      // What the task read: its command's words, then that the field is filled and the page as it is now.
      expect(world.task.calls).toHaveLength(3);
      // (the loop signs in by itself: it is told what went in and that the site has not been seen to accept it, and its level lets it tell them afterwards)
      expect(readByTask(world.task).slice(1).map(unfenced)).toEqual([ASKED, `${FILLED_BY_LEVEL}\n${broker?.page()}`]);
      expect(JSON.stringify(world.task.calls.map((call) => call.messages))).not.toContain(SEAL.slice(0, 40));
      expect(signins(world.older)).toEqual([]);
      // The person's apps were connected throughout: nothing asked to notify them.
      expect(world.backend.notified).toEqual([]);
    },
    WAIT_MS * 3,
  );

  it(
    "says on the task's hand-over that it waits on a request only a full device's Vault answers, to a connection that reads it (rule 915), and no longer once it is answered",
    async () => {
      const world = await setUp(LOGIN, { task: FILL_THEN_ANSWER, minor: VAULT_HANDOVER_MINOR });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      const opened = await signin(world.phone, "open");
      const { frame: waiting } = await world.phone.until(
        (frame) => frame.type === "run_update" && frame.state === "waiting" && frame.handover === true && frame.vault === true,
        WAIT_MS,
      );
      expect(waiting).toMatchObject({ runId: opened.runId, state: "waiting", handover: true, vault: true });
      world.phone.send({ type: "signin_answer", requestId: opened.requestId, sealed: SEAL });
      const ended = await world.phone.until((frame) => frame.type === "run_end", WAIT_MS);
      expect(ended.frame).toMatchObject({ runId: opened.runId, outcome: "done" });
    },
    WAIT_MS * 3,
  );

  it(
    "notifies the person when a request opens while none of their apps is connected, as a card does, naming only the kind",
    async () => {
      const filling = gate();
      const world = await setUp(LOGIN, { task: [{ commands: ["sylo browser fill --ref e2"], hold: filling.held }, { text: ["You're signed in."] }] });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example with my saved login" });
      // The conversation's reply lands while the phone is there, and the task holds its fill until every app has closed.
      await world.phone.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
      for (const device of [world.phone, world.laptop, world.older]) {
        device.close(1000);
      }
      await noClients(world.person.name);
      filling.release();
      await vi.waitFor(
        () =>
          expect(world.backend.notified).toEqual([
            { account: expect.any(String), body: { kind: "card", notice: { id: expect.any(String), envelope: expect.any(String) } } },
          ]),
        {
          timeout: WAIT_MS,
        },
      );
      expect(world.box.brokers[0]?.ops()).toContain("fill_offer");
      expect(JSON.stringify(world.backend.notified)).not.toContain("example.com");
      // What was sent holds the kind alone: no sealed fill, no fill key, whatever the Worker logged either.
      expect(JSON.stringify([world.backend.notified, world.logged])).not.toContain(SEAL.slice(0, 40));
      expect(JSON.stringify(world.backend.notified)).not.toContain(FILL_KEY);
    },
    WAIT_MS * 3,
  );

  it(
    "asks the box for the field's offer and opens a sign-in request on a bank's page like on any other: no list of ours refuses it",
    async () => {
      const world = await setUp(BANK, { task: FILL_THEN_ANSWER });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at my bank" });
      const opened = await signin(world.phone, "open");
      expect(opened).toMatchObject({ state: "open", field: "password" });
      expect(world.box.brokers[0]?.ops()).toContain("fill_offer");
    },
    WAIT_MS * 2,
  );

  it(
    "tells the task the page shows nothing to sign in with when the box makes no offer for any field, and opens no request",
    async () => {
      const world = await setUp(LOGIN, {
        configure: (broker) => {
          broker.offerAnswer = (args) => (args.ref === "e1" ? { outcome: "refused", code: "wrong_kind" } : { outcome: "refused", code: "unsafe_frame" });
        },
        task: [{ commands: ["sylo browser fill --ref e1"] }, { commands: ["sylo browser fill --ref e2"] }, { text: ["Over to you."] }],
      });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await vi.waitFor(() => expect(world.task.calls).toHaveLength(4), { timeout: WAIT_MS });
      // Each `fill` starts the attempt, which picks the field itself by the box's marks; the box offered nothing, so the task is told what to do.
      // The loop tells the first ask what to do, and a second ask at the same page that the field is theirs to fill (a refusal): no request opens either time.
      const reads = readByTask(world.task).slice(1).map(unfenced);
      expect(reads.slice(0, 2)).toEqual([ASKED, NEEDS_STEP]);
      expect(reads[2]).toMatch(/^error hand_over: /u);
      expect(world.box.brokers[0]?.calls.filter((call) => call.op === "fill_offer").map((call) => call.args.ref)).toEqual(["e2", "e2"]);
      // Nothing was typed or filled into the page by either ask.
      expect(world.box.brokers[0]?.ops().filter((op) => op === "type" || op === "fill")).toEqual([]);
      expect(signins(world.phone)).toEqual([]);
    },
    WAIT_MS * 2,
  );
});
