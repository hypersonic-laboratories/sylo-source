// The Slack install record against the real database: a workspace's row is its own, a reinstall replaces it alone, an uninstall deletes it, and
// an install state works once and only while it is good.
import { routes } from "@sylo/protocol/api/routes";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, type RawAnswer, startBackend, type TestBackend } from "../test/backend.ts";
import { serviceRequest } from "../test/fake-requests.ts";
import { NO_ACCOUNT, person } from "../test/people.ts";
import { deleteSlackInstall, getSlackInstall, issueSlackState, putSlackInstall, sweepSlackStates, takeSlackState } from "./slack-install.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});
async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend(options);
  backends.push(backend);
  return backend;
}

const installBody = (ct: string) => ({
  team_name: "Acme",
  app_id: "A0SYLO0001",
  bot_user_id: "U0BOT0001",
  bot_token_ct: ct.padEnd(48, "x"),
  scopes: ["chat:write"],
});

describe("slack_installs", () => {
  it("keeps each workspace's row, replaces a reinstall's own row only, and deletes on uninstall", async () => {
    const { pool } = await started();
    await putSlackInstall(pool, "T0TEAMAAAA", installBody("a1"), 10);
    await putSlackInstall(pool, "T0TEAMBBBB", installBody("b1"), 11);
    await putSlackInstall(pool, "T0TEAMAAAA", installBody("a2"), 20);
    expect((await getSlackInstall(pool, "T0TEAMAAAA"))?.bot_token_ct).toBe("a2".padEnd(48, "x"));
    expect((await getSlackInstall(pool, "T0TEAMAAAA"))?.installed_at).toBe(20);
    expect((await getSlackInstall(pool, "T0TEAMBBBB"))?.bot_token_ct).toBe("b1".padEnd(48, "x"));
    expect(await deleteSlackInstall(pool, "T0TEAMAAAA")).toBe(true);
    expect(await deleteSlackInstall(pool, "T0TEAMAAAA")).toBe(false);
    expect(await getSlackInstall(pool, "T0TEAMAAAA")).toBeUndefined();
    expect(await getSlackInstall(pool, "T0TEAMBBBB")).toBeDefined();
  });
  it("refuses a team id that is not a Slack team's", async () => {
    const { pool } = await started();
    await expect(putSlackInstall(pool, "x'; --", installBody("a"), 1)).rejects.toThrow(RangeError);
  });
});

describe("slack_install_states", () => {
  const hash = "h".repeat(43);
  it("is taken once, and not after it expired", async () => {
    const { pool } = await started();
    await issueSlackState(pool, hash, 1000);
    expect(await takeSlackState(pool, hash, 999)).toBe(true);
    expect(await takeSlackState(pool, hash, 999)).toBe(false);
    await issueSlackState(pool, hash, 1000);
    expect(await takeSlackState(pool, hash, 1000)).toBe(false);
    await issueSlackState(pool, hash, 5);
    expect(await sweepSlackStates(pool, 6)).toBe(1);
  });
});

// The Slack gateway's class at the backend: the whole request path, with the real pipeline.
const teamPath = (team: string) => `/v1/slack/installs/${team}`;
const STATE = "s".repeat(43);

function slack(backend: TestBackend, method: string, target: string, body?: unknown, init: { key?: string; account?: Uint8Array } = {}): Promise<RawAnswer> {
  return backend.send(
    serviceRequest(backend, {
      method,
      target,
      account: init.account ?? NO_ACCOUNT,
      key: init.key ?? "slack",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}
const install = (ct: string) => ({
  team_name: "Acme",
  app_id: "A0SYLO0001",
  bot_user_id: "U0BOT0001",
  bot_token_ct: ct.padEnd(48, "x"),
  scopes: ["chat:write"],
});
const refused = (answer: RawAnswer) => [answer.status, answer.json];

describe("the slack caller class (rule 216)", () => {
  it("stores, reads, replaces and removes each workspace's install, for no account", async () => {
    const backend = await started();
    const users = async () => (await backend.pool.query("SELECT count(*)::int AS n FROM api.users")).rows[0].n;
    const before = await users();
    expect((await slack(backend, "PUT", teamPath("T0TEAMAAAA"), install("a1"))).json).toEqual({});
    expect((await slack(backend, "PUT", teamPath("T0TEAMBBBB"), install("b1"))).json).toEqual({});
    await slack(backend, "PUT", teamPath("T0TEAMAAAA"), install("a2"));
    const a = await slack(backend, "GET", teamPath("T0TEAMAAAA"));
    expect(a.json).toMatchObject({ install: { bot_token_ct: "a2".padEnd(48, "x"), team_name: "Acme", scopes: ["chat:write"] } });
    expect(JSON.stringify(a.json)).not.toContain("T0TEAMAAAA");
    expect((await slack(backend, "GET", teamPath("T0TEAMBBBB"))).json).toMatchObject({ install: { bot_token_ct: "b1".padEnd(48, "x") } });
    expect((await slack(backend, "DELETE", teamPath("T0TEAMAAAA"))).json).toEqual({ removed: true });
    expect((await slack(backend, "DELETE", teamPath("T0TEAMAAAA"))).json).toEqual({ removed: false });
    expect((await slack(backend, "GET", teamPath("T0TEAMAAAA"))).json).toEqual({});
    expect((await slack(backend, "GET", teamPath("T0TEAMBBBB"))).json).toMatchObject({ install: {} });
    expect(await users()).toBe(before);
  });

  it("takes an install state once, within ten minutes", async () => {
    const backend = await started();
    const now = backend.clock.now;
    const put = (expires: number) => slack(backend, "PUT", `/v1/slack/states/${STATE}`, { expires_at: expires });
    expect(refused(await put(now + 11 * 60_000))).toEqual([400, { error: "invalid_request" }]);
    expect((await put(now + 60_000)).json).toEqual({});
    expect((await slack(backend, "POST", `/v1/slack/states/${STATE}/take`)).json).toEqual({ taken: true });
    expect((await slack(backend, "POST", `/v1/slack/states/${STATE}/take`)).json).toEqual({ taken: false });
  });

  it("is refused to every other caller on the Slack routes: the edge's key, the review page's, the key-release Worker's, an app and no key", async () => {
    const backend = await started({ devNames: ["dev-a"] });
    const target = teamPath("T0TEAMAAAA");
    for (const key of ["edge-1", "review", "keyrelease-1"]) {
      expect(refused(await slack(backend, "PUT", target, install("a"), { key })), key).toEqual([403, { error: "caller_not_allowed" }]);
    }
    const signed = await person(backend, "dev-a");
    const app = await backend.send({ method: "GET", target, headers: [bearer(signed.token)] });
    expect(refused(app)).toEqual([403, { error: "caller_not_allowed" }]);
    expect(refused(await slack(backend, "GET", target, undefined, { key: "slack-unknown" }))).toEqual([401, { error: "unknown_service_key" }]);
    expect((await backend.send({ method: "GET", target })).status).toBeGreaterThanOrEqual(400);
    expect((await slack(backend, "GET", target)).json).toEqual({});
  });

  it("makes no request but the Slack routes': its key reaches no other route, for any account", async () => {
    const backend = await started({ devNames: ["dev-a"] });
    const signed = await person(backend, "dev-a");
    const accounts = [NO_ACCOUNT, signed.account];
    let walked = 0;
    for (const route of routes.filter((one) => !one.callers.includes("slack"))) {
      const target = route.path.replaceAll(/\{[a-z]+\}/gu, "A".repeat(22));
      for (const account of accounts) {
        const answer = await slack(backend, route.method, target, route.body === undefined ? undefined : {}, { account });
        expect(answer.status, `${route.name} ${account === NO_ACCOUNT ? "zero" : "person"}`).not.toBe(200);
        expect(answer.json?.error, route.name).toMatch(/^(caller_not_allowed|not_found|method_not_allowed|invalid_request)$/u);
        walked += 1;
      }
    }
    expect(walked).toBeGreaterThan(100);
  });

  it("refuses a request naming an account, even on a Slack route, and every Slack route where the backend holds no Slack key", async () => {
    const backend = await started({ devNames: ["dev-a"] });
    const signed = await person(backend, "dev-a");
    expect(refused(await slack(backend, "GET", teamPath("T0TEAMAAAA"), undefined, { account: signed.account }))).toEqual([
      403,
      { error: "caller_not_allowed" },
    ]);
    const bare = await started({ slackKeys: false });
    expect(refused(await slack(bare, "GET", teamPath("T0TEAMAAAA")))).toEqual([403, { error: "caller_not_allowed" }]);
    expect(refused(await slack(bare, "GET", teamPath("T0TEAMAAAA"), undefined, { key: "edge-1" }))).toEqual([403, { error: "caller_not_allowed" }]);
  });
});
