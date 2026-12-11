// The Slack link against the real database and the whole request path (rule 219): a link needs both Slack's verified ids (the edge's half) and the
// signed-in device's confirm, for the same unused state; email is never consulted; a Slack identity is one account's; an uninstall removes that
// workspace's links and no other's; and the edge reads an account only through a stored link row.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, type RawAnswer, startBackend, type TestBackend } from "../test/backend.ts";
import { serviceRequest } from "../test/fake-requests.ts";
import { NO_ACCOUNT, type Person, person, read, write } from "../test/people.ts";
import { labelOf } from "./slack-link.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});
async function started(): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"] });
  backends.push(backend);
  return backend;
}

const TEAM_A = "T0TEAMAAAA";
const TEAM_B = "T0TEAMBBBB";
const hashOf = (state: string) => createHash("sha256").update(state).digest("base64url");
const half = (team: string, user: string, name = "hamed") => ({ team_id: team, slack_user_id: user, slack_name: name, team_name: "Acme" });

function slack(backend: TestBackend, method: string, target: string, body?: unknown, key = "slack"): Promise<RawAnswer> {
  return backend.send(serviceRequest(backend, { method, target, account: NO_ACCOUNT, key, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}
const post = (backend: TestBackend, who: Person, target: string) => backend.send({ method: "POST", target, headers: [bearer(who.token)] });
const issued = async (backend: TestBackend, who: Person) => (await post(backend, who, "/v1/slack-link/states")).json ?? {};
const codes = new Map<string, string>();
const asked = async (backend: TestBackend, who: Person) => {
  const made = await issued(backend, who);
  codes.set(String(made.state), String(made.code));
  return String(made.state);
};
const verify = (backend: TestBackend, state: string, code: string) => slack(backend, "POST", `/v1/slack/link-states/${hashOf(state)}/verify`, { code });
/** Slack's half, after the code was typed right on the edge's start page, as the edge does it. */
const putHalf = async (backend: TestBackend, state: string, body: unknown) => {
  await verify(backend, state, codes.get(state) ?? "00000000");
  return slack(backend, "PUT", `/v1/slack/link-states/${hashOf(state)}/half`, body);
};
const confirm = (backend: TestBackend, who: Person, state: string) => write(backend, who, "POST", `/v1/slack-link/states/${state}/confirm`);
const found = async (backend: TestBackend, team: string, user: string) => (await slack(backend, "GET", `/v1/slack/links/${team}/${user}`)).json;

describe("linking a Slack identity (rule 219)", () => {
  it("writes the row only when Slack's half and the device's confirm both exist for one state, and then names the account", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const state = await asked(backend, jack);
    expect(state).toHaveLength(43);
    // Before Slack's half, the state is waiting and a confirm writes nothing.
    expect((await read(backend, jack, `/v1/slack-link/states/${state}`)).json).toEqual({ status: "waiting" });
    expect((await confirm(backend, jack, state)).status).toBe(409);
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    const second = await asked(backend, jack);
    expect((await putHalf(backend, second, half(TEAM_A, "U0JACK0001"))).json).toEqual({ stored: true });
    // The half is set once: a second answer for the same state is refused.
    expect((await putHalf(backend, second, half(TEAM_A, "U0OTHER001"))).json).toEqual({ stored: false });
    expect((await read(backend, jack, `/v1/slack-link/states/${second}`)).json).toMatchObject({
      status: "ready",
      team_id: TEAM_A,
      slack_user_id: "U0JACK0001",
    });
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    expect((await confirm(backend, jack, second)).json).toMatchObject({ team_id: TEAM_A, slack_user_id: "U0JACK0001", slack_name: "hamed" });
    expect(await found(backend, TEAM_A, "U0JACK0001")).toMatchObject({ link: { account: jack.id, slack_name: "hamed" } });
    // The state is spent: confirming again finds nothing.
    expect((await confirm(backend, jack, second)).status).toBe(409);
  });

  it("never links a state whose code was not typed right: no half is stored, and five wrong codes burn the state", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const made = await issued(backend, jack);
    const state = String(made.state);
    expect(made.code).toMatch(/^[0-9]{8}$/u);
    const wrong = String(made.code) === "00000000" ? "00000001" : "00000000";
    // The forwarded-link scenario: a victim's browser reached the callback without the code, and the edge's half is refused.
    expect((await slack(backend, "PUT", `/v1/slack/link-states/${hashOf(state)}/half`, half(TEAM_A, "U0VICTIM01"))).json).toEqual({ stored: false });
    expect((await verify(backend, state, wrong)).json).toEqual({ verified: false, burned: false });
    expect((await slack(backend, "PUT", `/v1/slack/link-states/${hashOf(state)}/half`, half(TEAM_A, "U0VICTIM01"))).json).toEqual({ stored: false });
    expect((await confirm(backend, jack, state)).status).toBe(409);
    for (let i = 0; i < 3; i += 1) {
      expect((await verify(backend, state, wrong)).json).toEqual({ verified: false, burned: false });
    }
    expect((await verify(backend, state, wrong)).json).toEqual({ verified: false, burned: true });
    // Burned: the right code no longer verifies, and nothing links.
    expect((await verify(backend, state, String(made.code))).json).toEqual({ verified: false, burned: true });
    expect((await slack(backend, "PUT", `/v1/slack/link-states/${hashOf(state)}/half`, half(TEAM_A, "U0VICTIM01"))).json).toEqual({ stored: false });
    expect(await found(backend, TEAM_A, "U0VICTIM01")).toEqual({});
  });

  it("tells the edge only a label for the state's account, and nothing once the state is verified or gone", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const state = await asked(backend, jack);
    const label = (await slack(backend, "GET", `/v1/slack/link-states/${hashOf(state)}`)).json;
    expect(Object.keys(label ?? {})).toEqual(["label"]);
    expect(label).toEqual({ label: "dev-a" });
    expect(await slack(backend, "GET", `/v1/slack/link-states/${hashOf("u".repeat(43))}`).then((answer) => answer.json)).toEqual({});
    await verify(backend, state, codes.get(state) ?? "");
    expect((await slack(backend, "GET", `/v1/slack/link-states/${hashOf(state)}`)).json).toEqual({});
    expect(labelOf("jack@example.com", null)).toBe("j***@example.com");
    expect(labelOf(null, "dev-a")).toBe("dev-a");
  });

  it("stores only the code's hash", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const made = await issued(backend, jack);
    const { rows } = await backend.pool.query("SELECT code_hash FROM api.slack_link_states");
    expect(JSON.stringify(rows)).not.toContain(String(made.code));
  });

  it("takes the ids from Slack's half and never from the device, and a device's request cannot name them", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const state = await asked(backend, jack);
    await putHalf(backend, state, half(TEAM_A, "U0JACK0001"));
    // The confirm takes no body: a body that names another identity is refused before any handler.
    const crafted = await write(backend, jack, "POST", `/v1/slack-link/states/${state}/confirm`, { team_id: TEAM_B, slack_user_id: "U0EVIL0001" });
    expect(crafted.status).toBe(413);
    await confirm(backend, jack, state);
    expect(await found(backend, TEAM_B, "U0EVIL0001")).toEqual({});
    expect(await found(backend, TEAM_A, "U0JACK0001")).toMatchObject({ link: { account: jack.id } });
  });

  it("binds a state to the account that asked: another account cannot read or confirm it", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const hamed = await person(backend, "dev-b");
    const state = await asked(backend, jack);
    await putHalf(backend, state, half(TEAM_A, "U0JACK0001"));
    expect((await read(backend, hamed, `/v1/slack-link/states/${state}`)).status).toBe(409);
    expect((await confirm(backend, hamed, state)).status).toBe(409);
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    expect((await confirm(backend, jack, state)).status).toBe(200);
  });

  it("takes no Slack half for a state after ten minutes", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const state = await asked(backend, jack);
    backend.clock.now += 11 * 60_000;
    expect((await putHalf(backend, state, half(TEAM_A, "U0JACK0001"))).json).toEqual({ stored: false });
  });

  it("keeps one Slack identity to one account, and one identity per workspace to an account, until an unlink", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const hamed = await person(backend, "dev-b");
    const link = async (who: Person, team: string, user: string) => {
      const state = await asked(backend, who);
      await putHalf(backend, state, half(team, user));
      return confirm(backend, who, state);
    };
    expect((await link(jack, TEAM_A, "U0JACK0001")).status).toBe(200);
    // The same identity from another account, and another identity from the same account in that workspace, replace nothing.
    expect((await link(hamed, TEAM_A, "U0JACK0001")).status).toBe(409);
    expect((await link(jack, TEAM_A, "U0JACK0002")).status).toBe(409);
    expect(await found(backend, TEAM_A, "U0JACK0001")).toMatchObject({ link: { account: jack.id } });
    // Confirming the same link again is the link already made. Another workspace is another link, for the same user id too.
    expect((await link(jack, TEAM_A, "U0JACK0001")).status).toBe(200);
    expect((await link(hamed, TEAM_B, "U0JACK0001")).status).toBe(200);
    expect(await found(backend, TEAM_B, "U0JACK0001")).toMatchObject({ link: { account: hamed.id } });
    expect(await found(backend, TEAM_A, "U0JACK0001")).toMatchObject({ link: { account: jack.id } });
    // One tap to unlink; then the identity is free for another account.
    expect((await write(backend, jack, "DELETE", `/v1/slack-link/links/${TEAM_A}`)).status).toBe(200);
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    expect((await link(hamed, TEAM_A, "U0JACK0001")).status).toBe(200);
    expect((await read(backend, jack, "/v1/slack-link/links")).json).toEqual({ links: [] });
  });

  it("never consults an email or a name: a link row is the only way from a Slack identity to an account", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    // No link row: nothing names the account, whatever the Slack name says.
    const state = await asked(backend, jack);
    await putHalf(backend, state, half(TEAM_A, "U0JACK0001", "dev-a"));
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    const columns = (
      await backend.pool.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'api' AND table_name IN ('slack_links', 'slack_link_states')",
      )
    ).rows;
    expect(columns.map((row) => String(row.column_name)).filter((name) => /mail/u.test(name))).toEqual([]);
  });

  it("removes one workspace's links on an uninstall and no other's", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const hamed = await person(backend, "dev-b");
    for (const [who, team, user] of [
      [jack, TEAM_A, "U0JACK0001"],
      [jack, TEAM_B, "U0JACK0001"],
      [hamed, TEAM_A, "U0HAMED001"],
    ] as const) {
      const state = await asked(backend, who);
      await putHalf(backend, state, half(team, user));
      await confirm(backend, who, state);
    }
    expect((await slack(backend, "DELETE", `/v1/slack/links/${TEAM_A}`)).json).toEqual({ removed: 2 });
    expect(await found(backend, TEAM_A, "U0JACK0001")).toEqual({});
    expect(await found(backend, TEAM_A, "U0HAMED001")).toEqual({});
    expect(await found(backend, TEAM_B, "U0JACK0001")).toMatchObject({ link: { account: jack.id } });
  });

  it("is the Slack class's alone on the edge's routes, and the person's alone on the device's", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    const state = await asked(backend, jack);
    for (const key of ["edge-1", "review", "keyrelease-1"]) {
      expect((await slack(backend, "GET", `/v1/slack/links/${TEAM_A}/U0JACK0001`, undefined, key)).json, key).toEqual({ error: "caller_not_allowed" });
    }
    const app = await backend.send({ method: "GET", target: `/v1/slack/links/${TEAM_A}/U0JACK0001`, headers: [bearer(jack.token)] });
    expect(app.json).toEqual({ error: "caller_not_allowed" });
    // The Slack class reaches no device route: it names no account to act for.
    for (const [method, target] of [
      ["POST", "/v1/slack-link/states"],
      ["GET", `/v1/slack-link/states/${state}`],
      ["POST", `/v1/slack-link/states/${state}/confirm`],
      ["GET", "/v1/slack-link/links"],
      ["DELETE", `/v1/slack-link/links/${TEAM_A}`],
    ] as const) {
      expect((await slack(backend, method, target)).json, target).toEqual({ error: "caller_not_allowed" });
    }
  });

  it("holds at most five open states per account", async () => {
    const backend = await started();
    const jack = await person(backend, "dev-a");
    for (let i = 0; i < 5; i += 1) {
      expect((await post(backend, jack, "/v1/slack-link/states")).status).toBe(200);
    }
    expect((await post(backend, jack, "/v1/slack-link/states")).status).toBe(429);
  });
});
