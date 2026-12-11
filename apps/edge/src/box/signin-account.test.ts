// A task that opened a sign-in request never names the person's account (the sign-in re-spec, section D), end to end in workerd with the real sign-in request, a
// fake box and Personal Info kept by the phone: the task reads the page's words, asks, and reports with the person's email and name in them, and what reaches
// the devices (its question, its step, its finish lists and the end it reports) says "your account". A task that opened no request keeps its words as they were.
import { PEOPLE_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import type { Device } from "../test-device.ts";
import { LOGIN, type Mocked, type SetUpOptions, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): readonly string[] {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return [];
}

const EMAIL = "ana.lima@example.com";
const NAME = "Ana Lima";

/** The phone names the Sylo and keeps the person's email and name in Personal Info. */
async function keepDetails(world: World): Promise<void> {
  world.phone.send({ type: "profile", name: "Maple", character: "hedgehog" } as ClientFrame);
  await world.phone.until((frame) => frame.type === "profile", WAIT_MS);
  world.phone.send({ type: "detail_op", opId: "o-1", op: "put", detail: { type: "email", value: EMAIL } } as ClientFrame);
  await world.phone.until((frame) => frame.type === "details" && frame.opId === "o-1", WAIT_MS);
  world.phone.send({ type: "detail_op", opId: "o-2", op: "put", detail: { type: "name", value: NAME } } as ClientFrame);
  await world.phone.until((frame) => frame.type === "details" && frame.opId === "o-2", WAIT_MS);
}

const SAYS_ACCOUNT: SetUpOptions = {
  task: [
    { commands: ["sylo browser fill --ref e2"] },
    { commands: [`sylo task ask --question "Is ${EMAIL} the right account for ${NAME}?"`] },
    { commands: [`sylo task step --label "User dropdown menu for ${NAME}"`] },
    { text: [`The menu on the page names ${NAME} (${EMAIL}).`] },
  ],
};

/** Every frame the phone heard of the task, as text. */
const heard = (device: Device): string =>
  JSON.stringify(device.arrivals.map(({ frame }) => frame).filter((frame: ServerFrame) => frame.type !== "details" && frame.type !== "profile"));

/** Steers the task at each of the `times` times it waits (a question holds it), then waits for its end. `first` numbers the steering message. */
async function steer(world: World, times = 1, first = 2): Promise<void> {
  const waits = (): ServerFrame[] => world.phone.arrivals.map(({ frame }) => frame).filter((each) => each.type === "run_update" && each.state === "waiting");
  for (let time = 1; time <= times; time += 1) {
    await vi.waitFor(() => expect(waits().length).toBeGreaterThanOrEqual(time), { timeout: WAIT_MS });
    const runId = (waits()[time - 1] as { runId: string }).runId;
    world.phone.send({ type: "steer", runId, text: "Yes, go on.", clientMessageId: `m-${time + first - 1}` } as ClientFrame);
  }
  await world.phone.until((each) => each.type === "run_end", WAIT_MS);
}

describe("a task that opened a sign-in request", () => {
  it(
    "says your account for the email and name in its question, step and reply, and the devices never hear them",
    async () => {
      // (the page marks a sign-in's fields as the box does: an unmarked password field is a sign-up's new one, which opens no request on the phone)
      const world = await setUpWorld(mocked, serve, LOGIN, {
        ...SAYS_ACCOUNT,
        minor: PEOPLE_MINOR,
        configure: (broker) => {
          broker.marked = true;
        },
      });
      await keepDetails(world);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      const open = await world.phone.until((frame) => frame.type === "signin" && frame.state === "open", WAIT_MS);
      // nothing waits on the person for a sign-in, so the request holds the task quietly: the person's words close it, and the task goes on to its question
      world.phone.send({ type: "steer", runId: (open.frame as { runId: string }).runId, text: "Yes, go on.", clientMessageId: "m-2" } as ClientFrame);
      await steer(world, 1, 3);
      const text = heard(world.phone);
      expect(text).not.toContain("ana.lima");
      expect(text).not.toContain("Ana Lima");
      expect(text).toContain("Is your account the right account for your account?");
      expect(text).toContain("User dropdown menu for your account");
      expect(text).toContain("The menu on the page names your account (your account).");
    },
    WAIT_MS * 4,
  );

  it(
    "leaves a task that opened none, and whose own words do not ask to sign in, as it was",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, {
        minor: PEOPLE_MINOR,
        title: "Read the account name",
        brief: "Read the account name off the site",
        task: [
          { commands: [`sylo task ask --question "Is ${EMAIL} the right account for ${NAME}?"`] },
          { commands: [`sylo task step --label "User dropdown menu for ${NAME}"`] },
          { text: [`The menu on the page names ${NAME} (${EMAIL}).`] },
        ],
      });
      await keepDetails(world);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Read my account name off Example" });
      await steer(world);
      const text = heard(world.phone);
      expect(text).toContain(`Is ${EMAIL} the right account for ${NAME}?`);
      expect(text).toContain(`User dropdown menu for ${NAME}`);
    },
    WAIT_MS * 4,
  );

  it(
    "says your account for a task whose own words ask to sign in, though it opened no request (the person's own Chrome signs in with no request)",
    async () => {
      const world = await setUpWorld(mocked, serve, LOGIN, {
        minor: PEOPLE_MINOR,
        task: [
          { commands: [`sylo task ask --question "Is ${EMAIL} the right account for ${NAME}?"`] },
          { commands: [`sylo task step --label "User dropdown menu for ${NAME}"`] },
          { text: [`The menu on the page names ${NAME} (${EMAIL}).`] },
        ],
      });
      await keepDetails(world);
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at Example" });
      await steer(world);
      const text = heard(world.phone);
      expect(text).not.toContain("ana.lima");
      expect(text).not.toContain("Ana Lima");
      expect(text).toContain("Is your account the right account for your account?");
    },
    WAIT_MS * 4,
  );
});
