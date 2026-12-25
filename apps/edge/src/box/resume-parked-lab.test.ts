// A browser task whose browser parked while it waited on the person, end to end in workerd with the real object and a fake box: once they answer, its sign-in opens the
// site in a new browser. The fake box's page is blank until something is opened in it, so a sign-in that trusted the old browser's page would find nothing.
import { env, runInDurableObject } from "cloudflare:test";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { WAITING_TAIL_MS } from "./life.ts";
import { type FakeBroker, type Mocked, setUp as setUpWorld, WAIT_MS } from "./test-signin.ts";

const mocked = vi.hoisted((): Mocked => ({ streamFn: undefined, reach: undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => mocked.streamFn, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => mocked.reach }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SITE = "https://www.example.com/login";
const modes = (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES;

function serve(backend: TestBackend): readonly string[] {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return [];
}

function boxHeld(name: string): Promise<string | undefined> {
  return runInDurableObject(modes.get(modes.idFromName(name)), (_instance, state) => state.storage.kv.get<{ held?: string }>("box")?.held);
}

describe("a browser task whose browser parked while it waited on the person", () => {
  it(
    "opens the site in a new browser for the sign-in it does next",
    async () => {
      const world = await setUpWorld(mocked, serve, SITE, {
        modes: true,
        minor: PROTOCOL_MINOR,
        caps: ["signin_answers", "signin_hold"],
        configure: (broker: FakeBroker) => {
          broker.marked = true;
        },
        task: [
          { commands: ['sylo task ask --question "Shall I go on?"'] },
          { commands: ["sylo browser signin --site example.com"] },
          { text: ["Say when you're ready."] },
        ],
      });
      world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign in to example.com and tell me when you're in." });
      const { frame } = await world.phone.until((each) => each.type === "run_update" && each.state === "waiting", WAIT_MS);
      await vi.waitFor(async () => expect(await boxHeld(world.person.name)).toBe("waiting"), { timeout: WAIT_MS });

      // The browser parks at the end of its wait, which its object's alarm brings (it is not waited for: it goes on with passes of its own until the test's end).
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + WAITING_TAIL_MS + 60_000 });
      runInDurableObject(modes.get(modes.idFromName(world.person.name)), async (instance) => await instance.alarm?.()).catch(() => undefined);
      await vi.waitFor(
        async () => {
          expect(world.box.isRunning).toBe(false);
          expect(await boxHeld(world.person.name)).toBeUndefined();
        },
        { timeout: WAIT_MS },
      );
      vi.useRealTimers();
      expect(world.box.brokers).toHaveLength(1);

      world.phone.send({ type: "steer", runId: frame.type === "run_update" ? frame.runId : "", text: "Yes, go on.", clientMessageId: "m-2" });
      await world.phone.until((each) => each.type === "signin", WAIT_MS);
      expect(world.box.brokers).toHaveLength(2);
      const opened = world.box.brokers[1]?.calls.find((call) => call.op === "open");
      expect(new URL(String((opened?.args as { url?: unknown } | undefined)?.url)).hostname).toMatch(/(^|\.)example\.com$/);
    },
    WAIT_MS * 3,
  );
});
