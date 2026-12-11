// The evidence of how wide Sylo got a grant (connectors spec, rules 74, 78 and 79, from 1.32): raised by a flow, lowered by what the provider shows, spent by
// revoking, kept by connector and subject, with the subject never in the clear. A flow whose subject was never read is held under its own account and is nobody's
// note until the provider names whose it is.
import { describe, expect, it } from "vitest";
import { GrantEvidence, type Pending } from "./evidence.ts";

function storage() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: (key: string) => map.get(key),
    put: (key: string, value: unknown) => void map.set(key, value),
    delete: (key: string) => map.delete(key),
    list: ({ prefix }: { prefix: string }) => [...map].filter(([key]) => key.startsWith(prefix)),
  };
}

function flow(evidence: GrantEvidence, account: string, reach: Pending["reach"] = "act"): Pending {
  const since = evidence.tick();
  const held = { account, auth: "ac_x", reach, since, sinceMs: 1_000 };
  evidence.hold("slack", held);
  return { ...held, misses: 0 };
}

describe("the evidence of how wide Sylo got a grant", () => {
  it("starts from what the records say for a subject with no note, and keeps that as the note", async () => {
    const evidence = new GrantEvidence(storage());
    expect(await evidence.reach("slack", "T1:U1", () => "beyond")).toBe("beyond");
    // the seed is the note from then on: the records are not asked again
    expect(await evidence.reach("slack", "T1:U1", () => "none")).toBe("beyond");
    // no subject, no grant
    expect(await evidence.reach("slack", undefined, () => "beyond")).toBe("none");
  });

  it("keeps the subject out of the storage key", async () => {
    const kv = storage();
    await new GrantEvidence(kv).show("slack", "T1:U1", "act", 1, "granted");
    const keys = [...kv.map.keys()].filter((key) => key.startsWith("composioGrantEvidence:"));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^composioGrantEvidence:slack:[0-9a-f]{32}$/);
    expect(keys[0]).not.toContain("T1");
  });

  it("raises on a flow, never lowers on one, and is kept by connector", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    await evidence.raise("slack", "T1:U1", "act", evidence.tick(), () => "none");
    await evidence.raise("slack", "T1:U1", "read", evidence.tick(), () => "none");
    expect(await evidence.reach("slack", "T1:U1", () => "none")).toBe("act");
    expect(await evidence.own("notion", "T1:U1")).toBeUndefined();
  });

  it("is lowered by a reading asked after the raise, and set by a grant a flow read within its level", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.raise("slack", "T1:U1", "act", evidence.tick(), () => "none");
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "observed");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    // an observation never raises, and one that finds a subject with no note makes one at the level
    await evidence.show("slack", "T1:U1", "act", evidence.tick(), "observed");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    await evidence.show("slack", "T2:U2", "read", evidence.tick(), "observed");
    expect(await evidence.own("slack", "T2:U2")).toBe("read");
    // a grant read within the level is the level, whatever the note was, even spent
    await evidence.spend("slack", "T1:U1");
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
  });

  it("is not lowered by a reading that was asked before a flow raised it: a connect that finishes late cannot take back what a flow added while it waited", async () => {
    const evidence = new GrantEvidence(storage());
    const asked = evidence.tick();
    await evidence.raise("slack", "T1:U1", "act", evidence.tick(), () => "none");
    await evidence.show("slack", "T1:U1", "read", asked, "granted");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
  });

  it("is changed by no reading asked before the latest one or a revocation, whenever its answer comes: readings are ordered by when they were asked", async () => {
    const evidence = new GrantEvidence(storage());
    const older = evidence.tick();
    await evidence.show("slack", "T1:U1", "act", evidence.tick(), "granted");
    // an older reading of a lower level, answered later, neither lowers nor sets the note
    await evidence.show("slack", "T1:U1", "read", older, "granted");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
    await evidence.show("slack", "T1:U1", "read", older, "observed");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
    // nor does one asked before a revocation bring back what it spent
    const before = evidence.tick();
    await evidence.spend("slack", "T1:U1");
    await evidence.show("slack", "T1:U1", "act", before, "granted");
    expect(await evidence.own("slack", "T1:U1")).toBe("none");
    // a revocation asked at the time given (taken before it was sent) is spent as of then
    const sent = evidence.tick();
    await evidence.show("slack", "T1:U1", "act", evidence.tick(), "granted");
    await evidence.spend("slack", "T1:U1", sent);
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
  });

  it("is spent for the subject and no other", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.show("slack", "T1:U1", "act", evidence.tick(), "granted");
    await evidence.show("slack", "T2:U2", "act", evidence.tick(), "granted");
    await evidence.spend("slack", "T1:U1");
    expect(await evidence.own("slack", "T1:U1")).toBe("none");
    expect(await evidence.own("slack", "T2:U2")).toBe("act");
    // a flow whose subject is unknown has none to spend
    await evidence.spend("slack", undefined);
    expect(await evidence.own("slack", "T2:U2")).toBe("act");
  });

  it("reads a note from before the times as settled at the beginning", async () => {
    const kv = storage();
    const evidence = new GrantEvidence(kv);
    await evidence.show("slack", "T1:U1", "act", 1, "granted");
    const [key] = [...kv.map.keys()].filter((each) => each.startsWith("composioGrantEvidence:"));
    kv.map.set(key ?? "", "read");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    await evidence.raise("slack", "T1:U1", "act", evidence.tick(), () => "none");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
  });
});

describe("the flows whose subject was never read", () => {
  it("are held one key each, so flows that settle together keep each other's", async () => {
    const evidence = new GrantEvidence(storage());
    const first = flow(evidence, "ca_1");
    flow(evidence, "ca_2", "read");
    evidence.release("slack", first.account);
    expect(evidence.pending("slack")).toEqual([expect.objectContaining({ account: "ca_2", reach: "read", misses: 0 })]);
    expect(evidence.pending("notion")).toEqual([]);
  });

  it("count for no subject until one is named, and then for that subject only", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    await evidence.show("slack", "T2:U2", "read", evidence.tick(), "granted");
    const held = flow(evidence, "ca_1");
    expect(await evidence.reach("slack", "T1:U1", () => "none")).toBe("read");
    expect(await evidence.reach("slack", "T2:U2", () => "none")).toBe("read");
    await evidence.fold("slack", "T2:U2", held, () => "none");
    expect(await evidence.own("slack", "T2:U2")).toBe("act");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    expect(evidence.pending("slack")).toEqual([]);
  });

  it("are not folded into a subject whose grant was read or revoked after they came back: that reading already holds what they added", async () => {
    const evidence = new GrantEvidence(storage());
    const held = flow(evidence, "ca_1");
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    await evidence.fold("slack", "T1:U1", held, () => "none");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    const spent = flow(evidence, "ca_2");
    await evidence.raise("slack", "T1:U1", "act", spent.since, () => "none");
    await evidence.spend("slack", "T1:U1");
    await evidence.fold("slack", "T1:U1", spent, () => "none");
    expect(await evidence.own("slack", "T1:U1")).toBe("none");
  });

  it("once folded are a raise at the time they came back: a reading asked before that, and answered after it, does not take them back", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    const asked = evidence.tick();
    const held = flow(evidence, "ca_1");
    await evidence.fold("slack", "T1:U1", held, () => "none");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
    await evidence.show("slack", "T1:U1", "read", asked, "observed");
    expect(await evidence.own("slack", "T1:U1")).toBe("act");
    // one asked after they came back does
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "observed");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
  });

  it("make every subject's reach at least theirs, except the flows still under way, without writing it into any note", async () => {
    const evidence = new GrantEvidence(storage());
    await evidence.show("slack", "T1:U1", "read", evidence.tick(), "granted");
    flow(evidence, "ca_1", "act");
    flow(evidence, "ca_2", "read");
    expect(evidence.unattributed("slack", new Set())).toBe("act");
    expect(evidence.unattributed("slack", new Set(["ca_1"]))).toBe("read");
    expect(evidence.unattributed("slack", new Set(["ca_1", "ca_2"]))).toBe("none");
    expect(evidence.unattributed("notion", new Set())).toBe("none");
    expect(await evidence.reach("slack", "T1:U1", () => "none", "act")).toBe("act");
    expect(await evidence.reach("slack", "T2:U2", () => "read", "act")).toBe("act");
    // a floor is a floor and no more
    expect(await evidence.reach("slack", "T1:U1", () => "none", "none")).toBe("read");
    expect(await evidence.own("slack", "T1:U1")).toBe("read");
    expect(await evidence.reach("slack", undefined, () => "none", "act")).toBe("none");
  });

  it("count a miss each, and keep what they asked", () => {
    const evidence = new GrantEvidence(storage());
    const held = flow(evidence, "ca_1", "act");
    evidence.missed("slack", held);
    evidence.missed("slack", { ...held, misses: 1 });
    expect(evidence.pending("slack")).toEqual([expect.objectContaining({ account: "ca_1", reach: "act", auth: "ac_x", misses: 2 })]);
  });

  it("are dropped when their stored form is not one: a held flow is never read as a reach it was not", () => {
    const kv = storage();
    const evidence = new GrantEvidence(kv);
    kv.map.set("composioGrantPending:slack:ca_bad", { reach: "beyond", auth: "x", since: 1, sinceMs: 1, misses: 0 });
    kv.map.set("composioGrantPending:slack:ca_worse", "act");
    expect(evidence.pending("slack")).toEqual([]);
  });
});
