// The sensitivity table: one row per kind of reach, and a row removed from the table fails here.
import { checkBundle } from "@sylo/bundle/check";
import { describe, expect, test } from "vitest";
import { appWithServer, bundle, type Draft, gateOf as known } from "./fixtures.ts";
import { type GateOf, type Reach, reachOf } from "./reach.ts";
import { needsReview, SENSITIVITY_CODES, sensitivityOf } from "./sensitive.ts";

async function reachFor(files: ReturnType<typeof bundle>, gateOf: GateOf = known): Promise<Reach> {
  const checked = await checkBundle(files);
  if (!checked.ok) {
    throw new Error(JSON.stringify(checked.problems));
  }
  return reachOf(checked.manifest, checked.files, { gateOf });
}

const app = (capabilities: object[], more: (manifest: Draft) => void = () => undefined) =>
  bundle("app", (manifest) => {
    manifest.app.capabilities = capabilities;
    more(manifest);
  });
const skill = (...uses: string[]) =>
  bundle("skill", (manifest) => {
    manifest.skill.uses = uses;
  });

const codes = async (files: ReturnType<typeof bundle>, gateOf?: GateOf): Promise<string[]> =>
  sensitivityOf(await reachFor(files, gateOf)).reasons.map((each) => each.code);

describe("what is sensitive", () => {
  test.each([
    ["host.files", app([{ api: "host.files", why: "reads a file" }])],
    ["host.fetch", app([{ api: "host.fetch", why: "fetches a page" }])],
    ["host.exec", app([{ api: "host.exec", why: "runs a program" }])],
    [
      "keys",
      app([{ api: "net", why: "talks to a service", origins: ["https://example.com"] }], (manifest) => {
        manifest.app.secrets = [{ name: "token", label: "Token", origins: ["https://example.com"] }];
      }),
    ],
    ["chat.post", app([{ api: "chat.post", why: "says something" }])],
    ["vault", skill("vault list")],
    ["money", skill("browser pay")],
    ["sends", skill("mail send")],
    ["code", appWithServer("eval(x)")],
  ])("%s", async (code, files) => {
    expect(await codes(files)).toContain(code);
  });

  test("a command the catalogue does not know is sensitive: the check fails closed", async () => {
    expect(await codes(skill("note add"), () => undefined)).toEqual(["unknown-command"]);
  });

  test("ai with net and no keys, a soul and a plain skill are not sensitive", async () => {
    expect(
      await codes(
        app([
          { api: "ai", why: "answers" },
          { api: "net", why: "reads", origins: ["https://example.com"] },
        ]),
      ),
    ).toEqual([]);
    expect(await codes(bundle("soul"))).toEqual([]);
    expect(await codes(skill("note add"), () => "write")).toEqual([]);
  });

  test("the model's needs_human makes any version sensitive, and its ok never makes one not", async () => {
    const plain = await reachFor(bundle("soul"));
    expect(sensitivityOf(plain, { summary: "", reaches: [], concerns: [], verdict: "needs_human" }).reasons.map((each) => each.code)).toEqual(["audit"]);
    const host = await reachFor(app([{ api: "host.exec", why: "runs a program" }]));
    expect(sensitivityOf(host, { summary: "", reaches: [], concerns: [], verdict: "ok" }).sensitive).toBe(true);
  });

  test("every row of the table has a test above", () => {
    expect([...SENSITIVITY_CODES].sort()).toEqual(
      ["audit", "chat.post", "code", "host.exec", "host.fetch", "host.files", "keys", "money", "sends", "unknown-command", "vault"].sort(),
    );
  });
});

describe("who reviews", () => {
  const sensitive = { sensitive: true, reasons: [{ code: "keys", says: "x" }] };
  test("a listed sensitive version always does; an unlisted one does unless its owner is trusted", () => {
    expect(needsReview(sensitive, { listed: true, trusted: true })).toBe(true);
    expect(needsReview(sensitive, { listed: false, trusted: false })).toBe(true);
    expect(needsReview(sensitive, { listed: false, trusted: true })).toBe(false);
    expect(needsReview({ sensitive: false, reasons: [] }, { listed: true, trusted: false })).toBe(false);
  });
});
