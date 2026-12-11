// RESULT-9, "Account named": the first name the person gave their Sylo (not a Personal Info detail) and a task that signed in with the Chrome's own session
// (no sign-in request ever opened) left the guard of a sign-in task's words (`SignedInRuns`) holding nothing. A task the person's words ask to sign in is
// held to it from its first word, with the name among the ids.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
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

const NAME = "Dana";
const STEP = `${NAME}'s workspace is open`;

const setUp = (options?: SetUpOptions): Promise<World> => setUpWorld(mocked, serve, LOGIN, { ...options, modes: true });

/** The labels of the steps the task showed the person's phone, once the task ended. */
async function stepsShown(world: World): Promise<string[]> {
  world.phone.send(
    { type: "profile", name: "Pip", character: "hedgehog", personName: NAME },
    { type: "send", clientMessageId: "m-1", text: "Sign me in at Example" },
  );
  await world.phone.until((arrived) => arrived.type === "run_end", WAIT_MS);
  return world.phone.arrivals.flatMap(({ frame }) => (frame.type === "run_step" ? [frame.label] : []));
}

const task = [{ commands: [`sylo task step --label "${STEP}"`] }, { text: ["Signed in."] }] as const;

describe("a task that signed in with no sign-in request, named by the person's first name", () => {
  it(
    "says your account for the name, where the person's words ask to sign in",
    async () => {
      const world = await setUp({ task });
      expect(await stepsShown(world)).toContain("your account's workspace is open");
    },
    WAIT_MS * 3,
  );
});
