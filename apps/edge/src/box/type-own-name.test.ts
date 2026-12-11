// Typing the person's own sign-in name in lab, after a page was read (`egress.ts signsInAsThem`): a browser task started by their message that names the
// site by its name only ("Example", never "example.com"), whose starting turn model wrote its own brief, may type the email they keep in Personal Info
// into that site's sign-in. The task gate reads their starting words through the same door a turn does, so the site is one they named.

import { firstAsked, scriptedModel } from "@sylo/loop/testing";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { LOGIN, type Mocked, readByTask, type SetUpOptions, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

/** What a refused command used to say to the model: no run reads it any more. */
const REFUSED_WORDS = "after reading content from outside, this command would carry their private details to a place they did not name";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

// Whether the person chose the site, for the check of details typed into a page (`chosen-place.ts`), is the test's own reading: yes when their words say "Example",
// which is what a sound reading finds of "Sign me in at Example". That check stands after the egress check, and only the egress check is under test here.
vi.mock("../model/fill-judge.ts", async (original) => ({
  ...(await original<typeof import("../model/fill-judge.ts")>()),
  fillJudgeFromEnv: () => (view: { readonly said: readonly string[] }) => Promise.resolve(view.said.some((words) => /example/iu.test(words))),
}));

const EMAIL = "jack@example.org";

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

const setUp = (options: SetUpOptions): Promise<World> =>
  setUpWorld(mocked, serve, LOGIN, {
    ...options,
    configure: (broker) => {
      broker.marked = true;
    },
    minor: DETAILS_MINOR,
    modes: true,
  });

/**
 * Their email kept in Personal Info by one message, then the task a second message starts (`signIn`, which writes the email by default): the task's own brief is the model's,
 * so only their words name the site and the account.
 */
async function afterKeeping(world: World, signIn: string = `Sign in to Example with ${EMAIL}`): Promise<void> {
  world.phone.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await world.phone.until((frame) => frame.type === "profile", WAIT_MS);
  const before = mocked.streamFn;
  const keeping = scriptedModel([
    { commands: [`sylo details add --type email --value "${EMAIL}" --label Personal`] },
    { text: ["Kept."] },
    { commands: ['sylo task start --browser --title "Sign in" --brief "Sign in to the site"'] },
    { text: ["On it."] },
  ]);
  mocked.streamFn = (scripted, context, call) =>
    (firstAsked(context.messages).startsWith("Your task:") ? before : keeping.streamFn)?.(scripted, context, call) as never;
  world.phone.send({ type: "send", clientMessageId: "m-0", text: `Keep my email ${EMAIL} in Personal Info` });
  await vi.waitFor(() => expect(keeping.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
  world.phone.send({ type: "send", clientMessageId: "m-1", text: signIn });
}

/**
 * The sign-in boundary answered the refused field: the attempt it started asked the box for an offer and holds the task (two calls: the page, the type), and the
 * egress check refused nothing, which would have been a result the task read at once.
 */
async function boundaryAnswered(world: World): Promise<void> {
  await vi.waitFor(() => expect(world.box.brokers[0]?.ops()).toContain("fill_offer"), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(world.task.calls).toHaveLength(2), { timeout: WAIT_MS });
  expect(readByTask(world.task).join("\n")).not.toContain(REFUSED_WORDS);
}

describe("sylo browser type of their own email in lab, after a page was read", () => {
  it(
    "passes the egress check on a site their words name by its name, and is then answered as a field only the person fills, so the box is sent no typing of it",
    async () => {
      const world = await setUp({ task: [{ commands: [`sylo browser type --ref e1 --text ${EMAIL}`] }, { text: ["Typed."] }] });
      await afterKeeping(world);
      await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(3), { timeout: WAIT_MS });
      // The sign-in boundary (`sign-in-typing.ts`) stands after the egress check: the model never types an account at a sign-in, the sign-in attempt does, from the Vault or the account
      // their words name. The egress check does not refuse it. The sign-in's fields are marked as the box marks them; what the box is typed is the
      // attempt's own, of the account their words name (it replaces the field: `clear`), never the model's (the next test, where no account is named, has no typing at all).
      const typed = world.box.brokers[0]?.calls.filter((call) => call.op === "type") ?? [];
      expect(typed.filter((call) => (call.args as { clear?: boolean }).clear !== true)).toEqual([]);
      expect(readByTask(world.task).join("\n")).not.toContain(REFUSED_WORDS);
    },
    WAIT_MS * 4,
  );

  it(
    "does not refuse their kept email at the page Sylo opened for the job, though their words do not write it, and the sign-in boundary still answers the field: an email in Personal Info is never the account by itself",
    async () => {
      const world = await setUp({ task: [{ commands: [`sylo browser type --ref e1 --text ${EMAIL}`] }, { text: ["Typed."] }] });
      await afterKeeping(world, "Sign me in at Example");
      await boundaryAnswered(world);
      // A site Sylo opened for the job is a job site (`job-site.ts`): the egress check lets the email through. The email is still not typed: the sign-in boundary answers the field.
      expect(world.box.brokers[0]?.calls.filter((call) => call.op === "type")).toEqual([]);
    },
    WAIT_MS * 4,
  );

  it(
    "still answers the field at the same page when more than the name is typed, and sends the box no typing",
    async () => {
      const world = await setUp({ task: [{ commands: [`sylo browser type --ref e1 --text '${EMAIL} 12 Main St'`] }, { text: ["Done."] }] });
      await afterKeeping(world);
      await boundaryAnswered(world);
      expect(world.box.brokers[0]?.calls.filter((call) => call.op === "type")).toEqual([]);
    },
    WAIT_MS * 4,
  );
});
