// A routine's allowances are for what waits for the person (commands spec, rule 37): an action that reaches no one else and pays nothing needs
// none, so it never consults, records or spends one, even where an allowance would cover it and the routine is signed with them.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Proposal } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type AllowanceKeys, type AllowedRoutine, RoutineAllowances } from "./routine-allowances.ts";
import { syloStub } from "./sylo.ts";

const ROUTINE: AllowedRoutine = { routine: "r1", root: new Uint8Array([1]), rootId: "root-1", tz: "UTC", allowances: new Uint8Array([2]) };
const EVENT: Proposal = { namespace: "calendar", action: "add", kind: "event", members: { title: "Coffee", start: 1, end: 2 }, connection: "conn" };
const DELETE: Proposal = { namespace: "app", action: "act", kind: "delete", members: { what: "task", items: ["a"] }, connection: "conn" };
const APP: Proposal = {
  namespace: "app",
  action: "act",
  kind: "app",
  members: { app: "todoist", tool: "x.y", version: "20261023_00", fields: [] },
  connection: "conn",
  onlyYou: true,
};
const SEND: Proposal = { namespace: "mail", action: "send", kind: "send", members: { to: ["ana@example.com"], text: "Hi" }, connection: "conn" };
const WAITS: Proposal = { ...SEND, namespace: "test", waits: true };

async function withAllowances(run: (desk: RoutineAllowances, asked: string[]) => Promise<void>, covers = true) {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const asked: string[] = [];
    // Keys that cover every action, and say so whenever they are asked.
    const keys = {
      account: new Uint8Array(32),
      encodeAction: () => {
        asked.push("encode");
        return { ok: true, bytes: new Uint8Array([3]), id: new Uint8Array([4]) };
      },
      decodeObject: () => ({ ok: true, object: { allow: [{}] } }),
      useKey: () => new Uint8Array(16),
      coversRoutineAction: async () => {
        asked.push("covers");
        return covers ? { ok: true, covers: true, allowance: 0 } : { ok: true, covers: false, why: "not_covered" };
      },
    } as unknown as AllowanceKeys;
    const desk = new RoutineAllowances({ storage: state.storage, keys, heads: async () => [], now: () => Date.now(), log: () => undefined });
    await run(desk, asked);
  });
}

describe("a routine's allowances and an action that waits for no one", () => {
  it.for([
    ["a send", SEND],
    ["an event", EVENT],
    ["a delete", DELETE],
    ["an app action whose tool reaches only the person", APP],
  ] as const)("never consult an allowance for %s: it goes to the desk as it is", async ([, proposal]) => {
    await withAllowances(async (desk, asked) => {
      const proposed: Proposal[] = [];
      const cards = {
        propose: async (each: Proposal) => {
          proposed.push(each);
          return { placed: true as const, under: "direct" as const, result: "Added." };
        },
      };
      let carried = 0;
      const approvals = desk.approvalsFor(
        "run-1",
        () => ROUTINE,
        cards,
        async () => {
          carried += 1;
          return { text: "carried", error: undefined, action: "x" };
        },
      );
      expect(await approvals.propose(proposal, new AbortController().signal)).toEqual({ placed: true, under: "direct", result: "Added." });
      expect(proposed).toEqual([proposal]);
      expect(asked).toEqual([]);
      expect(carried).toBe(0);
    });
  });

  it("does consult them for an action that waits for the person, so the test above would notice the check gone", async () => {
    await withAllowances(async (desk, asked) => {
      const cards = { propose: async () => ({ cardId: "card" }) };
      const approvals = desk.approvalsFor(
        "run-1",
        () => ROUTINE,
        cards,
        async () => ({ text: "carried", error: undefined, action: "x" }),
      );
      expect(await approvals.propose(WAITS, new AbortController().signal)).toEqual({ cardId: "card" });
      expect(asked).toContain("covers");
    }, false);
  });
});
