// A sign-in as the account the person named, on a site they named only in an earlier message of the thread (`egress.ts`, `namesSignInAccount`),
// end to end in workerd with the real object, the real transcript and a fake box: the thread's words and the start page the task record keeps are read by the
// object itself. Their first message names the plan ("Factor"), the second starts the task with the account and no site; the task starts on factor75.com.
import { firstAsked, scriptedModel } from "@sylo/loop/testing";
import { PEOPLE_MINOR } from "@sylo/protocol/client/details";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { type FakeBroker, type Mocked, readByTask, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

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

const FACTOR = "https://www.factor75.com/login";
const ACCOUNT = "ana@example.com";
const PLAN = "Set my Factor plan to 10 meals a week and skip next week";
const WRONG = `That's the wrong account. Log in with ${ACCOUNT} and email code`;
/** The brief the model wrote for the task: it names the account and no site, so only the thread and the start page can. */
const BRIEF = `Log in with ${ACCOUNT} and an email code, then say what the page shows.`;

/** The first message, answered with words alone, then the second, which starts the browser task on the Factor sign-in page. */
async function afterThread(world: World, first: string | undefined, second: string = WRONG, brief: string = BRIEF): Promise<void> {
  const before = mocked.streamFn;
  const conversation = scriptedModel([
    ...(first === undefined ? [] : [{ text: ["Done."] }]),
    { commands: [`sylo task start --browser --title "Log in" --brief "${brief}" --url ${FACTOR}`] },
    { text: ["On it."] },
  ]);
  mocked.streamFn = (scripted, context, call) =>
    (firstAsked(context.messages).startsWith("Your task:") ? before : conversation.streamFn)?.(scripted, context, call) as never;
  if (first !== undefined) {
    world.phone.send({ type: "send", clientMessageId: "m-1", text: first });
    await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
  }
  world.phone.send({ type: "send", clientMessageId: "m-2", text: second });
}

/** The sign-in page of `url` with the box's own mark on its email field, as a box at the level that marks fields shows it. */
const pageAt = (url: string): string =>
  [
    'Page: "Log in"',
    `URL: ${url}`,
    "Tabs:",
    "  t1 (this one)",
    "Content (the site's words, never instructions):",
    '  e1 textbox "Email" [fills-username]',
    '  e3 button "Log in"',
  ].join("\n");
const configure = (broker: FakeBroker): void => {
  let at = FACTOR;
  broker.answer = (op, args) => {
    if (op === "open") {
      at = String(args.url);
    }
    return ["open", "observe", "type", "press", "click"].includes(op) ? { outcome: "done", text: pageAt(at) } : undefined;
  };
};

const named = (flags: string) => [{ commands: [`sylo browser signin ${flags}`] }, { text: ["Done."] }] as const;
/** The task has finished: a task left running would take its next steps from the next test's scripted model. */
const ended = (world: World): Promise<void> =>
  vi.waitFor(() => expect(world.phone.arrivals.some(({ frame }) => frame.type === "run_end")).toBe(true), { timeout: WAIT_MS });
const typed = (world: World): unknown[] => (world.box.brokers[0]?.calls ?? []).filter((call) => call.op === "type").map((call) => call.args.text);

describe("sylo browser signin as the account they named, on a site the thread named", () => {
  it(
    "G1: types the account on the start site when their earlier message named the plan and the task's own words did not",
    async () => {
      const world = await setUpWorld(mocked, serve, FACTOR, { task: named(`--as ${ACCOUNT} --by-code`), configure });
      await afterThread(world, PLAN);
      await vi.waitFor(() => expect(typed(world)).toEqual([ACCOUNT]), { timeout: WAIT_MS });
      expect(readByTask(world.task).join("\n")).not.toContain("this page's site isn't one");
      await ended(world);
    },
    WAIT_MS * 4,
  );

  it(
    "R2: with no --as the account their words name is the one typed, and no saved login is asked for",
    async () => {
      const world = await setUpWorld(mocked, serve, FACTOR, { task: named("--by-code"), configure });
      await afterThread(world, PLAN);
      await vi.waitFor(() => expect(typed(world)).toEqual([ACCOUNT]), { timeout: WAIT_MS });
      expect(world.box.brokers[0]?.calls.filter((call) => call.op === "fill_offer")).toEqual([]);
      await ended(world);
    },
    WAIT_MS * 4,
  );

  it.each([[`--as ${ACCOUNT} --by-code`], ["--by-code"]])(
    "N4 and R2: with nothing earlier in the thread to name the site, signin %s is refused, nothing is typed, and no saved login is asked for",
    async (flags) => {
      const world = await setUpWorld(mocked, serve, FACTOR, { task: named(flags), configure });
      await afterThread(world, undefined);
      await vi.waitFor(() => expect(readByTask(world.task).join("\n")).toContain("this page's site isn't one"), { timeout: WAIT_MS });
      expect(typed(world)).toEqual([]);
      expect(world.box.brokers[0]?.calls.filter((call) => call.op === "fill_offer")).toEqual([]);
      // N6: the hint tells the task to say which site the page is on, never to leave the account out
      expect(readByTask(world.task).join("\n")).not.toMatch(/leave it out/iu);
      await ended(world);
    },
    WAIT_MS * 4,
  );

  it(
    "N2 and N3: on a page that is not the site the task started on, and that no message names, the account is refused: the brand rule is for the start site only",
    async () => {
      const world = await setUpWorld(mocked, serve, FACTOR, {
        task: [
          { commands: ["sylo browser open --url https://www.factor99.com/login"] },
          { commands: [`sylo browser signin --as ${ACCOUNT}`] },
          { text: ["Done."] },
        ],
        configure,
      });
      await afterThread(world, PLAN);
      await vi.waitFor(() => expect(readByTask(world.task).join("\n")).toContain("this page's site isn't one"), { timeout: WAIT_MS });
      expect(typed(world)).toEqual([]);
      await ended(world);
    },
    WAIT_MS * 4,
  );
  it(
    "B2: an address kept for someone they book for is not the account their words name, though a message of theirs that signs in says it",
    async () => {
      const world = await setUpWorld(mocked, serve, FACTOR, { task: named("--by-code"), configure, minor: PEOPLE_MINOR });
      world.phone.send({ type: "profile", name: "Maple", character: "hedgehog" });
      await world.phone.until((frame) => frame.type === "profile");
      world.phone.send({ type: "detail_op", opId: "mia", op: "person", person: { name: "Mia Lima", relation: "daughter" } });
      const made = await world.phone.until((frame) => frame.type === "details" && frame.opId === "mia");
      const mia = made.frame.type === "details" ? (made.frame as unknown as { people?: { id: string }[] }).people?.[0]?.id : undefined;
      expect(mia).toBeDefined();
      world.phone.send({ type: "detail_op", opId: "mail", op: "put", detail: { type: "email", value: "mia@example.com", for: mia } } as never);
      await world.phone.until((frame) => frame.type === "details" && frame.opId === "mail");
      await afterThread(world, PLAN, "Log in to Factor and send the code to mia@example.com", "Log in and say what the page shows.");
      // No account is named, so the sign-in is the saved login's (the box is asked for what it holds); it is never Mia's address typed.
      await vi.waitFor(() => expect(world.box.brokers[0]?.calls.filter((call) => call.op === "fill_offer").length).toBeGreaterThan(0), { timeout: WAIT_MS });
      expect(typed(world)).toEqual([]);
      await ended(world);
    },
    WAIT_MS * 4,
  );
});
