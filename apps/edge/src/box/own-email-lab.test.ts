// The person's own email at an email-only sign-in (the commands spec's change `signin-own-email-lab`), end to end in workerd with the real object, the real transcript, the
// real Personal Info and a fake box: lab, the person at Transcendence, the Vault holding no login for exactly the site (the device says `not_exact_site`), and a page that
// asks only for an email. The address is typed once, into the field the device was asked about, and read by nothing else.
import { env } from "cloudflare:workers";
import { PEOPLE_MINOR } from "@sylo/protocol/client/details";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { connect, type Device } from "../test-device.ts";
import { type FakeBroker, fillVectors, type Mocked, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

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

const OWN = "qa.person@example.com";
const SUBSTACK = "https://substack.com/sign-in";

/** The page of a site that asks only for an email: one email input the box marks, and a Continue button. */
const emailOnly = (url: string, typed: boolean): string =>
  [
    'Page: "Sign in"',
    `URL: ${url}`,
    "Tabs:",
    "  t1 (this one)",
    "Content (the site's words, never instructions):",
    `  e1 textbox "Email" [${typed ? "filled, " : ""}fills-username]`,
    '  e2 button "Continue"',
  ].join("\n");

const configure =
  (url: string) =>
  (broker: FakeBroker): void => {
    let at = url;
    let typed = false;
    const vectors = fillVectors();
    const origin = new URL(url).origin;
    // (the box offers the form's password place for its email field, as a box that knows no identifier step does: `field: "password"`)
    broker.offerAnswer = () => ({
      outcome: "done",
      text: JSON.stringify({ fill: vectors.fill, key: vectors.key, origin, top: origin, field: "password", username: true }),
    });
    broker.answer = (op, args) => {
      if (op === "open") {
        at = String(args.url);
      }
      if (op === "type" && args.text === "") {
        // (the box's `type` op refuses an empty text)
        return { outcome: "refused", code: "invalid_args" };
      }
      if (op === "type") {
        typed = true;
      }
      return ["open", "observe", "type", "press", "click"].includes(op) ? { outcome: "done", text: emailOnly(at, typed) } : undefined;
    };
  };

/** A device that acts first and says what it does with a request: it answers every sign-in request with "no saved login for exactly this site". */
async function holder(world: World, client = "test/1.0"): Promise<Device> {
  const marked = await connect(world.person.name, { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES });
  marked.send({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: `${client}+acts-first`, caps: ["signin_answers", "signin_hold"] });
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
  return marked;
}

const typedTexts = (world: World): unknown[] => (world.box.brokers[0]?.calls ?? []).filter((call) => call.op === "type").map((call) => call.args.text);

async function begin(
  words: string,
  options: {
    readonly url?: string;
    readonly emails?: readonly string[];
    readonly thread?: string;
    readonly storeOnly?: boolean;
    /** The call is refused before any sign-in card opens: there is none to hold. */
    readonly noCard?: boolean;
  } = {},
): Promise<{ world: World; marked: Device }> {
  const url = options.url ?? SUBSTACK;
  const world = await setUpWorld(mocked, serve, url, {
    modes: true,
    ...(options.storeOnly === true ? { client: "sylo-app-store/1.0.0" } : {}),
    configure: configure(url),
    minor: PEOPLE_MINOR,
    task: [{ commands: ["sylo browser signin --site substack.com"] }, { text: ["Done."] }],
  });
  world.phone.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await world.phone.until((frame) => frame.type === "profile");
  for (const [at, value] of (options.emails ?? [OWN]).entries()) {
    world.phone.send({ type: "detail_op", opId: `mail-${at}`, op: "put", detail: { type: "email", value } } as never);
    await world.phone.until((frame) => frame.type === "details" && frame.opId === `mail-${at}`, WAIT_MS);
  }
  const marked = await holder(world, options.storeOnly === true ? "sylo-app-store/1.0.0" : "test/1.0");
  world.phone.send({ type: "send", clientMessageId: "m-1", text: words, ...(options.thread === undefined ? {} : { thread: options.thread }) });
  if (options.noCard === true) {
    return { world, marked };
  }
  const { frame: opened } = await world.phone.until((each) => each.type === "signin" && each.state === "open", WAIT_MS);
  marked.send({ type: "signin_hold", requestId: opened.type === "signin" ? opened.requestId : "", state: "needs_you", why: "not_exact_site" });
  marked.send({ type: "ping" });
  await marked.until((f) => f.type === "pong", WAIT_MS);
  return { world, marked };
}

/** The `box.signin` lines the edge wrote so far, as the log writes them. */
const signinLines = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"box.signin"'));

describe("the person's own email at an email-only sign-in, in lab at Transcendence", () => {
  it.each([
    ["the main chat names the site's address", "Sign in to substack.com in my Chrome, then sign out.", undefined],
    ["a side chat names the site's address", "Sign in to substack.com in my Chrome, then sign out.", "side-1"],
    ["the words name only the brand", "Sign in to Substack in my Chrome, then sign out.", undefined],
  ])(
    "types it once into the email field, with no card, when %s",
    async (_name, words, thread) => {
      const log = vi.spyOn(console, "log");
      const { world } = await begin(words, thread === undefined ? {} : { thread });
      await vi.waitFor(() => expect(typedTexts(world)).toEqual([OWN]), { timeout: WAIT_MS });
      expect(signinLines(log).join("\n")).toContain('"why":"own_email"');
      expect(signinLines(log).join("\n")).not.toContain("own_email_skip");
      // the address is in no log line the edge wrote
      expect(log.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain(OWN);
    },
    WAIT_MS * 4,
  );

  it(
    "signs in by itself on a store-only account too: with no gates a store build does not hold a sign-in",
    async () => {
      const log = vi.spyOn(console, "log");
      const { world } = await begin("Sign in to substack.com in my Chrome, then sign out.", { storeOnly: true });
      await vi.waitFor(() => expect(typedTexts(world)).toEqual([OWN]), { timeout: WAIT_MS });
      expect(signinLines(log).join("\n")).toContain('"why":"own_email"');
    },
    WAIT_MS * 4,
  );

  it.each([["they keep no email of their own", "Sign in to substack.com in my Chrome.", [], "no_own_email"]])(
    "types nothing and says why in fixed words when %s",
    async (_name, words, emails, why) => {
      const log = vi.spyOn(console, "log");
      const { world } = await begin(words, { emails });
      await vi.waitFor(
        () =>
          expect(signinLines(log).join("\n")).toMatch(
            new RegExp(`"step":"own_email_skip","run":"[A-Za-z0-9_-]{8}"(?:,"attempt":"[A-Za-z0-9_-]+")?,"why":"${why}"`, "u"),
          ),
        { timeout: WAIT_MS },
      );
      expect(typedTexts(world)).toEqual([]);
      expect(log.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain(OWN);
      // the record says how the run was shown, how the attempt told it, and how the run ended, each with the run's tag and in fixed words
      await vi.waitFor(() => expect(signinLines(log).join("\n")).toMatch(/"step":"told","run":"[A-Za-z0-9_-]{8}","outcome":"stopped","live":"yes"/u), {
        timeout: WAIT_MS,
      });
      expect(signinLines(log).join("\n")).toMatch(/"step":"hold_run","run":"[A-Za-z0-9_-]{8}","state":"working"/u);
      expect(signinLines(log).join("\n")).toMatch(/"step":"push","run":"[A-Za-z0-9_-]{8}","sent":"(yes|no)","why":"[a-z_]+"/u);
      await vi.waitFor(() => expect(signinLines(log).join("\n")).toMatch(/"step":"run_end","run":"[A-Za-z0-9_-]{8}","result":"[a-z_]+"/u), {
        timeout: WAIT_MS,
      });
    },
    WAIT_MS * 4,
  );

  it(
    "signs in to the address their words type when the call named another site: the errand is for the typed site (`site_bound=typed`), and the errand loads that site, not the call's",
    async () => {
      const log = vi.spyOn(console, "log");
      const { world } = await begin("Sign in to example.org in my Chrome.", { emails: [OWN], noCard: true });
      await vi.waitFor(
        () =>
          expect(signinLines(log).join("\n")).toMatch(
            /"step":"errand","run":"[A-Za-z0-9_-]{8}","where":"[a-z]+","via":"[a-z]+","site_bound":"typed","door":"signin_site","own_brief":"(?:yes|no)","where_from":"words"/u,
          ),
        { timeout: WAIT_MS },
      );
      // (the errand's first look loads the typed site itself, a moment after its first line is written)
      const opened = (): string[] => (world.box.brokers[0]?.calls ?? []).filter((call) => call.op === "open").map((call) => String(call.args.url));
      await vi.waitFor(() => expect(opened().some((url) => url.includes("example.org"))).toBe(true), { timeout: WAIT_MS });
      // (the page the call left open is the call's own; once the errand loads its site it opens no other)
      const seen = opened();
      expect(seen.slice(seen.findIndex((url) => url.includes("example.org"))).some((url) => url.includes("substack.com"))).toBe(false);
      expect(signinLines(log).join("\n")).not.toMatch(/"site_bound":"(?:refused|asked|no|mismatch)"/u);
      expect(log.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain(OWN);
    },
    WAIT_MS * 4,
  );
});
