// A sign-in or consent page at the level, end to end in workerd (docs/specs/commands/changes/signin-level-lab.md, rule 85): a task acts on a Google consent page, whichever
// site it names, with no hand-over, at any level. The page is the browser's own address, never a word of it.

import { env } from "cloudflare:workers";
import { CONSENT_OTHER_SITE, HELD_PRESS, IDENTITY_PAGE } from "@sylo/cli/namespaces/browser";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { LOGIN, type Mocked, readByTask, type SetUpOptions, setUp as setUpWorld, signins, WAIT_MS, type World } from "./test-signin.ts";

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

/** Google's consent page as a site sends the tab to it, asking to share the account with `site`. */
const consentFor = (site: string, more = ""): string =>
  `"https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(`https://${site}/cb`)}${more}"`;

/** The task opens the person's site first (`LOGIN`, www.example.com), and its sign-in sends the tab to Google's consent page for `site`; it then presses on that page. */
const taskFor = (site: string, more = ""): NonNullable<SetUpOptions["task"]> => [
  { commands: [`sylo browser open --url ${consentFor(site, more)}`] },
  { commands: ["sylo browser click --ref e3"] },
  { text: ["Done."] },
];

const lab = (site: string, more = ""): SetUpOptions => ({
  task: taskFor(site, more),
  modes: true,
});

/** The person chooses Transcendence from a device that acts first (the level a sign-in is decided at), as `signin.test.ts` does. */
async function atTranscendence(world: World, inLab: boolean): Promise<void> {
  // the object of the account is the one `setUp` made: the one that takes its bindings from `globalThis`
  const via = inLab ? { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES } : env;
  const marked = await connect(world.person.name, via);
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
}

async function ran(world: World): Promise<string> {
  world.phone.send({ type: "send", clientMessageId: "m-1", text: "Sign me in at example.com with my Google account" });
  await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(4), { timeout: WAIT_MS });
  return readByTask(world.task).join("\n");
}

async function setUp(options: SetUpOptions, transcend: boolean): Promise<World> {
  const world = await setUpWorld(mocked, serve, LOGIN, options);
  if (transcend) {
    await atTranscendence(world, options.modes !== undefined);
  }
  return world;
}

describe("a Google consent page, at the level", () => {
  it(
    "lab at Transcendence: acts on the consent page of the site the person named, with no hand-over and no card",
    async () => {
      const world = await setUp(lab("www.example.com"), true);
      const read = await ran(world);
      // past the page check, the press is read as any other; lab has no gates, so a press nothing could read goes
      expect(read).not.toContain(HELD_PRESS.message);
      expect(world.box.brokers[0]?.ops()).toContain("click");
      expect(read).not.toContain(CONSENT_OTHER_SITE.message);
      expect(read).not.toContain(IDENTITY_PAGE.message);
      // nothing was handed over (a hand-over watches the page for a move, one more list of tabs) and no sign-in card opened: the one list of tabs is the observe's, and the cloud's
      // browser is not asked for another before the press
      expect(world.box.brokers[0]?.ops().filter((op) => op === "tabs_list")).toHaveLength(1);
      expect(signins(world.phone)).toHaveLength(0);
    },
    WAIT_MS * 4,
  );

  it(
    "lab at Transcendence: acts, with no hand-over, at a consent page that shares their account with a site they did not name (no gates)",
    async () => {
      // a site of another name, and one with the named site's name under another top-level domain
      for (const site of ["www.somewhere-else.test", "www.example.xyz"]) {
        const world = await setUp(lab(site), true);
        const read = await ran(world);
        expect(read, site).not.toContain(CONSENT_OTHER_SITE.message);
        expect(read).not.toContain(IDENTITY_PAGE.message);
        expect(world.box.brokers[0]?.ops()).toContain("click");
        expect(world.box.brokers[0]?.ops().filter((op) => op === "tabs_list")).toHaveLength(1);
        expect(signins(world.phone)).toHaveLength(0);
      }
    },
    WAIT_MS * 8,
  );

  it(
    "lab at Transcendence: acts at a consent for a whole organisation too (no gates)",
    async () => {
      const world = await setUp(lab("www.example.com", "&prompt=admin_consent"), true);
      const read = await ran(world);
      expect(read).not.toContain(CONSENT_OTHER_SITE.message);
      expect(read).not.toContain(IDENTITY_PAGE.message);
      expect(world.box.brokers[0]?.ops()).toContain("click");
      expect(signins(world.phone)).toHaveLength(0);
    },
    WAIT_MS * 4,
  );

  it(
    "lab below Transcendence has no gates either: the page is not handed over, and the press goes",
    async () => {
      const world = await setUp(lab("www.example.com"), false);
      const read = await ran(world);
      expect(read).not.toContain(IDENTITY_PAGE.message);
      expect(world.box.brokers[0]?.ops()).toContain("click");
    },
    WAIT_MS * 4,
  );
});
