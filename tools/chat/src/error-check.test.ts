import { STAGING_EDGE_CONNECT, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import {
  type CheckDeps,
  type CheckOptions,
  CheckSetupError,
  checkUrl,
  type Fetch,
  glitchtipOrigin,
  loadApiToken,
  parseCheckArgs,
  runCheck,
} from "./error-check.ts";

const DEV_TOKEN = "dev-token-for-the-check-0000000000000";
const API_TOKEN = "glitchtip-api-token-000000000000";
const CANARY = "canary-0f3c9e1a-check";
const EVENT_ID = "ab".repeat(16);
const GLITCHTIP = "https://example-1a2b.up.railway.app";
const STAGING: CheckOptions = {
  env: "staging",
  user: "dev-me",
  organization: "hypersonic",
  project: "staging",
  glitchtip: GLITCHTIP,
  timeoutMs: 10_000,
};

describe("the check's arguments", () => {
  it("default to dev-me, the hypersonic organization, the environment's project and 90 s", () => {
    expect(parseCheckArgs(["--env", "staging", "--glitchtip", GLITCHTIP], {})).toEqual({ ...STAGING, timeoutMs: 90_000 });
    const given = ["--env", "staging", "--glitchtip", `${GLITCHTIP}/`, "--organization", "acme", "--project", "edge", "--timeout", "30"];
    expect(parseCheckArgs(given, {})).toEqual({ ...STAGING, organization: "acme", project: "edge", timeoutMs: 30_000 });
    expect(parseCheckArgs(["--help"], {})).toBe("help");
  });

  it("take the dev user from SYLO_DEV_USER when --user is left out, dev-me when it's unset or empty, and refuse one that isn't a user id", () => {
    const argv = ["--env", "staging", "--glitchtip", GLITCHTIP];
    expect(parseCheckArgs(argv, { SYLO_DEV_USER: "dev-test" })).toMatchObject({ user: "dev-test" });
    expect(parseCheckArgs([...argv, "--user", "dev-other"], { SYLO_DEV_USER: "dev-test" })).toMatchObject({ user: "dev-other" });
    expect(parseCheckArgs(argv, { SYLO_DEV_USER: "" })).toMatchObject({ user: "dev-me" });
    expect(parseCheckArgs(argv, {})).toMatchObject({ user: "dev-me" });
    expect(() => parseCheckArgs(argv, { SYLO_DEV_USER: "dev me" })).toThrow(CheckSetupError);
    expect(() => parseCheckArgs(argv, { SYLO_DEV_USER: "dev me" })).toThrow("SYLO_DEV_USER takes a user id: 1 to 64 letters, digits, - and _");
  });

  it.for([
    ["--env", "staging"],
    ["--env", "local"],
    ["--env", "production"],
    [],
    ["--env", "preview", "--glitchtip", GLITCHTIP],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--preview", "x"],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--project", "Has Spaces"],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--organization", "Bad Org"],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--timeout", "0"],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--timeout", "1.5"],
    ["--env", "staging", "--glitchtip", GLITCHTIP, "--unknown"],
  ])("refuses %j", (argv) => {
    expect(() => parseCheckArgs(argv, {})).toThrow(CheckSetupError);
  });
});

describe("the check's addresses and tokens", () => {
  it("sends the API token only to our GlitchTip: production's, or one on an address Railway generated", () => {
    expect(glitchtipOrigin("https://errors.sylo.im")).toBe("https://errors.sylo.im");
    expect(glitchtipOrigin("https://example-1a2b.up.railway.app/")).toBe("https://example-1a2b.up.railway.app");
    for (const address of [
      undefined,
      "http://errors.sylo.im",
      "https://errors.sylo.im:8443",
      "https://errors.sylo.im/api",
      "https://user@errors.sylo.im",
      "https://errors.sylo.im?x=1",
      "https://a.example.up.railway.app",
      "https://example.up.railway.app.example.com",
      "https://example.com",
      "https://errorsxsylo.im",
      "https://glitchtip-up.railway.app",
    ]) {
      expect(() => glitchtipOrigin(address)).toThrow(CheckSetupError);
    }
  });

  it("asks the host /connect is on", () => {
    expect(checkUrl(STAGING_EDGE_CONNECT)).toBe(`${STAGING_EDGE_ORIGIN}/dev/error-check`);
    expect(checkUrl("ws://127.0.0.1:8787/connect?x=1")).toBe("http://127.0.0.1:8787/dev/error-check");
  });

  it("takes the API token from the environment or the file, and never quotes it when it refuses one", () => {
    expect(loadApiToken("/home/dev", { GLITCHTIP_API_TOKEN: API_TOKEN })).toBe(API_TOKEN);
    expect(loadApiToken("/home/dev", {}, () => `${API_TOKEN}\n`)).toBe(API_TOKEN);
    expect(() =>
      loadApiToken("/home/dev", {}, () => {
        throw new Error("ENOENT");
      }),
    ).toThrow(/no GlitchTip API token/);
    const bad = `${API_TOKEN} with spaces`;
    expect(() => loadApiToken("/home/dev", { GLITCHTIP_API_TOKEN: bad })).toThrow(CheckSetupError);
    try {
      loadApiToken("/home/dev", { GLITCHTIP_API_TOKEN: bad });
    } catch (error) {
      expect(String(error)).not.toContain(API_TOKEN);
    }
  });
});

interface Call {
  readonly url: string;
  readonly authorization: string | null;
}

/** The edge and GlitchTip as the check meets them: the edge's answer, then GlitchTip's answers in turn. */
function world(edge: Response, glitchtip: readonly (() => Response)[]): { readonly deps: CheckDeps; readonly calls: Call[]; readonly slept: number[] } {
  const calls: Call[] = [];
  const slept: number[] = [];
  let clock = 0;
  let next = 0;
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, authorization: new Headers(init.headers).get("authorization") });
    if (!url.startsWith(GLITCHTIP)) {
      return edge;
    }
    const answer = glitchtip[Math.min(next, glitchtip.length - 1)];
    next += 1;
    return answer === undefined ? new Response(null, { status: 404 }) : answer();
  };
  const sleep = async (ms: number): Promise<void> => {
    slept.push(ms);
    clock += ms;
  };
  return { deps: { fetch, devToken: DEV_TOKEN, apiToken: API_TOKEN, canary: CANARY, sleep, now: () => clock }, calls, slept };
}

function edgeAnswer(answer: object): Response {
  return Response.json(answer);
}

const SENT = { reporting: "on", eventId: EVENT_ID, sent: true };
const notYet = (): Response => new Response("{}", { status: 404 });
const detail =
  (extra = ""): (() => Response) =>
  () =>
    Response.json({ id: EVENT_ID, groupId: "12", title: `Error${extra}` });
const raw =
  (extra = ""): (() => Response) =>
  () =>
    Response.json({ exception: { values: [{ type: `Error${extra}` }] } });

describe("the live check", () => {
  it("passes once the event shows in GlitchTip without the canary, sending each token only to its own host", async () => {
    const { deps, calls, slept } = world(edgeAnswer(SENT), [notYet, notYet, detail(), raw()]);
    expect(await runCheck(STAGING, deps)).toEqual({ passed: true, eventId: EVENT_ID });
    expect(slept).toHaveLength(2);
    expect(calls.map((call) => call.url)).toEqual([
      `${STAGING_EDGE_ORIGIN}/dev/error-check`,
      `${GLITCHTIP}/api/0/projects/hypersonic/staging/events/${EVENT_ID}/`,
      `${GLITCHTIP}/api/0/projects/hypersonic/staging/events/${EVENT_ID}/`,
      `${GLITCHTIP}/api/0/projects/hypersonic/staging/events/${EVENT_ID}/`,
      `${GLITCHTIP}/api/0/organizations/hypersonic/issues/12/events/${EVENT_ID}/json/`,
    ]);
    expect(calls[0]?.authorization).toBe(`Bearer ${DEV_TOKEN}`);
    expect(calls.slice(1).every((call) => call.authorization === `Bearer ${API_TOKEN}`)).toBe(true);
  });

  it("fails when the canary is in GlitchTip's copy, in the detail or the raw event", async () => {
    for (const answers of [
      [detail(CANARY), raw()],
      [detail(), raw(CANARY)],
    ]) {
      const result = await runCheck(STAGING, world(edgeAnswer(SENT), answers).deps);
      expect(result).toMatchObject({ passed: false, eventId: EVENT_ID, reason: expect.stringContaining("the scrubber let it through") });
    }
  });

  it.for([
    [{ reporting: "off", eventId: null, sent: false }, "its GLITCHTIP_DSN secret isn't set"],
    [{ reporting: "refused", eventId: null, sent: false }, "refused its GLITCHTIP_DSN"],
    [{ reporting: "on", eventId: EVENT_ID, sent: false }, `couldn't send event ${EVENT_ID}`],
    [{ reporting: "on", eventId: "nope", sent: true }, "without an event id"],
  ] as const)("fails, saying why, when the edge answers %j", async ([answer, reason]) => {
    const result = await runCheck(STAGING, world(edgeAnswer(answer), []).deps);
    expect(result).toMatchObject({ passed: false, reason: expect.stringContaining(reason) });
  });

  it("fails when the edge has no check, GlitchTip refuses the token, or the event never shows", async () => {
    const missing = await runCheck(STAGING, world(new Response("Not found\n", { status: 404 }), []).deps);
    expect(missing).toMatchObject({ passed: false, reason: expect.stringContaining("offers no error check") });
    const refused = await runCheck(STAGING, world(edgeAnswer(SENT), [() => new Response(null, { status: 403 })]).deps);
    expect(refused).toMatchObject({ passed: false, reason: expect.stringContaining("needs event:read") });
    const never = await runCheck(STAGING, world(edgeAnswer(SENT), [notYet]).deps);
    expect(never).toMatchObject({ passed: false, reason: expect.stringContaining("not found under hypersonic/staging: check the organization") });
    const down = await runCheck(STAGING, world(edgeAnswer(SENT), [notYet, () => new Response(null, { status: 502 })]).deps);
    expect(down).toMatchObject({ passed: false, reason: expect.stringContaining("didn't show in GlitchTip's staging project") });
    for (const result of [missing, refused, never, down]) {
      expect(JSON.stringify(result)).not.toContain(DEV_TOKEN);
      expect(JSON.stringify(result)).not.toContain(API_TOKEN);
    }
  });
});
