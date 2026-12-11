// A sign-in is for the site the person's own words name: "Sign me in to Perplexity with Google" types no address, so the brand their word names binds the site the call
// names. The end-to-end half runs in workerd with the real object, the real run and a fake box for the page and the lookalike; the pure rule (`bindSite`) is read directly.

import { env } from "cloudflare:workers";
import { CONSENT_OTHER_SITE, HELD_PRESS } from "@sylo/cli/namespaces/browser";
import { firstAsked, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { bindSite } from "./named-site.ts";
import { namedWordsOf } from "./press-recipients.ts";
import { type Mocked, readByTask, type SetUpOptions, setUp as setUpWorld, WAIT_MS, type World } from "./test-signin.ts";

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

const WORDS = "Sign me in to Perplexity with Google";
const PERPLEXITY = "https://www.perplexity.ai/login";
const consentFor = (site: string): string =>
  `"https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&response_type=code&scope=openid&redirect_uri=${encodeURIComponent(`https://${site}/cb`)}"`;

/** The task opens `opens` in turn, then the provider's request that returns to `site`, and presses on it. */
const taskFor = (site: string, opens: readonly string[] = []): NonNullable<SetUpOptions["task"]> => [
  ...opens.map((url) => ({ commands: [`sylo browser open --url ${url}`] })),
  { commands: [`sylo browser open --url ${consentFor(site)}`] },
  { commands: ["sylo browser click --ref e3"] },
  { text: ["Done."] },
];

async function atTranscendence(world: World): Promise<void> {
  const via = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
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

/** Their one message, the task it starts (on `entry` through the first open of its script), and what the task read of each command. */
async function ran(entry: string, task: NonNullable<SetUpOptions["task"]>, options: { level: boolean }): Promise<{ read: string; world: World }> {
  const world = await setUpWorld(mocked, serve, entry, { task, modes: true as const });
  if (options.level) {
    await atTranscendence(world);
  }
  const before = mocked.streamFn;
  const conversation = scriptedModel([{ commands: [`sylo task start --browser --title "Sign in" --brief "${WORDS}"`] }, { text: ["On it."] }]);
  mocked.streamFn = (scripted, context, call) =>
    (firstAsked(context.messages).startsWith("Your task:") ? before : conversation.streamFn)?.(scripted, context, call) as never;
  world.phone.send({ type: "send", clientMessageId: "m-1", text: WORDS });
  await vi.waitFor(() => expect(world.task.calls.length).toBeGreaterThanOrEqual(task.length), { timeout: WAIT_MS });
  return { read: readByTask(world.task).join("\n"), world };
}

describe("a site named by its brand, end to end", () => {
  // Lab has no gates: another company's sign-in page is open like any page, so a named site, a lookalike and an unnamed entry all press the same, and no
  // press is held for want of a name. The default mode keeps the page closed to the task, whatever the level and the words.
  it(
    "presses Google's request in lab whatever the words name: the named site, the lookalike and a page the task was sent to",
    async () => {
      const named = await ran(PERPLEXITY, taskFor("www.perplexity.ai"), { level: true });
      expect(named.read).not.toContain(HELD_PRESS.message);
      expect(named.read).not.toContain(CONSENT_OTHER_SITE.message);
      expect(named.world.box.brokers[0]?.ops()).toContain("click");
      const lookalike = await ran("https://www.example.com/login", taskFor("perplexity.xyz", ["https://perplexity.xyz"]), { level: true });
      expect(lookalike.read).not.toContain(CONSENT_OTHER_SITE.message);
      expect(lookalike.world.box.brokers[0]?.ops()).toContain("click");
    },
    WAIT_MS * 8,
  );

  it(
    "presses below Transcendence too: the page is the person's",
    async () => {
      const open = await ran(PERPLEXITY, taskFor("www.perplexity.ai"), { level: false });
      expect(open.world.box.brokers[0]?.ops()).toContain("click");
    },
    WAIT_MS * 8,
  );
});

describe("the site a sign-in is bound to from his words", () => {
  const bound = (words: readonly string[], hint: string): string => {
    const result = bindSite(words, hint);
    return `${result.bound}:${result.site}`;
  };

  it("G1: his words name Perplexity and the call names perplexity.ai: brand, from his words alone (the function takes no ownBrief, no entry and no level)", () => {
    expect(bindSite.length).toBe(2);
    expect(bound(["Sign me in to Perplexity with Google in my Chrome"], "perplexity.ai")).toBe("brand:perplexity.ai");
    expect(bound(["Sign me in to Perplexity with Google in my Chrome"], "www.perplexity.ai")).toBe("brand:perplexity.ai");
  });

  it("G2: the brand words of the second trial bind with their real sites, a shared host's bare apex included", () => {
    expect(bound(["Sign me in to Perplexity with Google in my Chrome"], "perplexity.ai")).toBe("brand:perplexity.ai");
    expect(bound(["Sign me in to Perplexity in my Chrome"], "perplexity.ai")).toBe("brand:perplexity.ai");
    expect(bound(["Sign me in to Perplexity with Google"], "perplexity.ai")).toBe("brand:perplexity.ai");
    expect(bound(["Sign me in to Substack in my Chrome"], "substack.com")).toBe("brand:substack.com");
    expect(bound(["Sign me in to Coursera in my Chrome"], "coursera.org")).toBe("brand:coursera.org");
    expect(bound(["Sign me in to Letterboxd in my Chrome"], "letterboxd.com")).toBe("brand:letterboxd.com");
    // a lookalike under another ending of the brand is the accepted residual, bound as the brand
    expect(bound(["Sign me in to Perplexity in my Chrome"], "perplexity.xyz")).toBe("brand:perplexity.xyz");
  });

  it("G2: nothing he says is ever refused: a tenant of a shared host, another site than the brand, or a name no domain matches binds the call's own site", () => {
    expect(bound(["Sign me in to Substack in my Chrome"], "x.substack.com")).toBe("hint:x.substack.com");
    expect(bound(["Sign me in to Perplexity in my Chrome"], "example.com")).toBe("hint:example.com");
    expect(bound(["Perplexity"], "example.com")).toBe("hint:example.com");
    expect(bound(["Sign me in to Perplexity with Google"], "google.com")).toBe("hint:google.com");
    expect(bound(["Sign me in to Gmail"], "google.com")).toBe("hint:google.com");
    expect(bound(["Sign me in to Hacker News"], "news.ycombinator.com")).toBe("hint:ycombinator.com");
    expect(bound(["Sign me in to Perplexity"], "perplexity.github.io")).toBe("hint:perplexity.github.io");
    // a provider's own site is the brand their words name only when they name it as the site, not as the way in
    expect(bound(["Sign me in to Google"], "google.com")).toBe("brand:google.com");
  });

  it("G2: a host his words type binds as typed, under any subdomain, and wins over the call's site when the call names another", () => {
    expect(bound(["Sign me in to perplexity.ai in my Chrome"], "perplexity.ai")).toBe("typed:perplexity.ai");
    expect(bound(["Sign me in to https://login.example.com/start"], "example.com")).toBe("typed:example.com");
    expect(bound(["Sign me in to substack.com in my Chrome"], "substack.com")).toBe("typed:substack.com");
    expect(bound(["Sign me in to perplexity.ai in my Chrome"], "example.com")).toBe("typed:perplexity.ai");
    expect(bound(["Sign me in to perplexity.ai or example.com"], "example.com")).toBe("typed:example.com");
  });

  it("G2: words that name no site leave the call's own site standing (hint); a way in, a browser and `my account` are no site", () => {
    for (const said of [
      "sign me in there",
      "Sign me in with Google in my Chrome",
      "Please log me in",
      "Sign me in to my account",
      "Sign me in to the site",
      "log into my work account",
      "Thanks",
    ]) {
      expect(bound([said], "example.com"), said).toBe("hint:example.com");
    }
    expect(bound([], "www.example.com")).toBe("hint:example.com");
  });

  it("G-phrasing binds the brand whatever order he says the way in: with Google first, last or after the name", () => {
    for (const said of [
      "Sign me in with Google to Perplexity",
      "Sign me in with my Google account to Perplexity in my Chrome",
      "Sign me in to Perplexity with Google in my Chrome",
      "Log into Perplexity using Google",
      "please log me in to Perplexity via Google, then check my queue",
      "log into my Perplexity account",
    ]) {
      expect(bound([said], "perplexity.ai"), said).toBe("brand:perplexity.ai");
      expect(bound([said], "example.com"), said).toBe("hint:example.com");
    }
  });

  it("G-multiword binds a brand said in several words, and a short brand said whole", () => {
    expect(bound(["Sign me in to the New York Times"], "nytimes.com")).toBe("brand:nytimes.com");
    expect(bound(["Sign me in to New York Times with Google"], "nytimes.com")).toBe("brand:nytimes.com");
    expect(bound(["Sign me in with Google to the Wall Street Journal in my Chrome"], "wsj.com")).toBe("brand:wsj.com");
    expect(bound(["Sign me in to the Financial Times"], "ft.com")).toBe("brand:ft.com");
    expect(bound(["Sign me in to Hello Fresh"], "hellofresh.com")).toBe("brand:hellofresh.com");
    expect(bound(["Sign me in to Zoom"], "zoom.us")).toBe("brand:zoom.us");
    expect(bound(["Sign me in to Etsy in my Chrome"], "etsy.com")).toBe("brand:etsy.com");
  });

  it("reads his own turns and answers, and only those words: a name in a page's words never reaches the function", () => {
    expect(bound(["log into my Substack account"], "substack.com")).toBe("brand:substack.com");
    expect(bound(["Login to Coursera please"], "coursera.org")).toBe("brand:coursera.org");
    expect(bound(["sign in on Letterboxd"], "letterboxd.com")).toBe("brand:letterboxd.com");
    const question = "Sign in to perplexity.ai with your Google account?";
    const said = (answer: string): readonly string[] => namedWordsOf(["sign me in"], { words: [], exchanges: [{ question, answer }] });
    expect(bound(said("Yes"), "perplexity.ai")).toBe("typed:perplexity.ai");
    expect(bound(said("No"), "perplexity.ai")).toBe("hint:perplexity.ai");
  });

  it("is total: it never throws and never refuses, whatever the call's site", () => {
    for (const hint of ["", "localhost", "http://[::1]", "a.b", "🙂.example", "perplexity"]) {
      expect(() => bindSite(["Sign me in to Perplexity", "sign me in there"], hint)).not.toThrow();
      expect(["typed", "brand", "hint"]).toContain(bindSite(["Sign me in to Perplexity"], hint).bound);
    }
  });
});
