// The diagnostic traces' store (client protocol, rules 649 to 652): kept only for the accounts a deployment lists, sealed to the trace key alone, pruned and deleted.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto, type TraceKey } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { DebugTraces, readDebugConfig, TRACE_AGE_MS, type TraceSealer } from "./debug-traces.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const ACCOUNT = "acct-debug-1";
const WORDS = "I prefer soju, the plum kind";

const seal: TraceSealer = (input) => {
  const sealed = core.sealTrace(input);
  if (!sealed.ok) {
    throw new Error(sealed.code);
  }
  return sealed.envelope;
};

interface World {
  readonly team: TraceKey;
  readonly clock: { now: number };
  make(vars?: { readonly DEBUG_TEAM_RECIPIENT?: string; readonly DEBUG_ACCOUNTS?: string }, account?: string | null): DebugTraces;
  readonly sql: SqlStorage;
}

async function inWorld(use: (world: World) => void): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`debug-${crypto.randomUUID()}`)), (_instance, state) => {
    const team = core.createTraceKey();
    const clock = { now: Date.UTC(2026, 9, 20, 12) };
    const make = (vars = { DEBUG_TEAM_RECIPIENT: encodeBase64url(team.public), DEBUG_ACCOUNTS: ACCOUNT }, account: string | null = ACCOUNT) =>
      new DebugTraces(
        state.storage,
        readDebugConfig(vars),
        () => seal,
        () => account ?? undefined,
        () => clock.now,
      );
    use({ team, clock, make, sql: state.storage.sql });
  });
}

function opened(team: TraceKey, account: string, id: string, sealed: string): string | undefined {
  const result = team.open({ account, id, envelope: decodeBase64url(sealed) ?? new Uint8Array() });
  return result.ok ? new TextDecoder().decode(result.plaintext) : undefined;
}

describe("diagnostic traces", () => {
  it("are kept for no one without a trace key, or without a listed account", async () => {
    await inWorld(({ make, team }) => {
      const key = encodeBase64url(team.public);
      const keyless = make({ DEBUG_ACCOUNTS: ACCOUNT });
      expect(keyless.on).toBe(false);
      expect(keyless.keep({ account: ACCOUNT, id: "t1", kind: "turn", text: WORDS })).toBe(false);
      expect(keyless.count()).toBe(0);
      // A key and no accounts: nobody's.
      expect(make({ DEBUG_TEAM_RECIPIENT: key }).on).toBe(false);
      // An account the deployment doesn't list, and an object that doesn't yet know whose it is.
      expect(make({ DEBUG_TEAM_RECIPIENT: key, DEBUG_ACCOUNTS: "acct-someone-else" }).on).toBe(false);
      expect(make(undefined, null).on).toBe(false);
      expect(make({ DEBUG_TEAM_RECIPIENT: key, DEBUG_ACCOUNTS: `acct-a, ${ACCOUNT},,bad id` }).on).toBe(true);
    });
  });

  it("keeps a trace only the team trace key opens, for that account and id, and nothing of it in the clear", async () => {
    await inWorld(({ make, team, sql }) => {
      const debug = make();
      expect(debug.keep({ account: ACCOUNT, id: "turn-1", kind: "turn", text: WORDS })).toBe(true);
      const { traces, more } = debug.read(0);
      expect(more).toBe(false);
      expect(traces).toHaveLength(1);
      const [trace] = traces;
      expect(trace).toMatchObject({ id: "turn-1", kind: "turn" });
      expect(opened(team, ACCOUNT, "turn-1", trace?.sealed ?? "")).toBe(WORDS);
      expect(opened(team, "acct-other", "turn-1", trace?.sealed ?? "")).toBeUndefined();
      expect(opened(team, ACCOUNT, "turn-2", trace?.sealed ?? "")).toBeUndefined();
      expect(opened(core.createTraceKey(), ACCOUNT, "turn-1", trace?.sealed ?? "")).toBeUndefined();
      const stored = sql.exec<{ sealed: ArrayBuffer }>("SELECT sealed FROM debug_traces").toArray();
      const bytes = new TextDecoder("latin1").decode(new Uint8Array(stored[0]?.sealed ?? new ArrayBuffer(0)));
      expect(bytes).not.toContain("soju");
      expect(debug.count()).toBe(1);
    });
  });

  it("lists at most sixteen accounts and only well-formed ones", async () => {
    await inWorld(({ team }) => {
      const key = encodeBase64url(team.public);
      const many = Array.from({ length: 20 }, (_, index) => `acct-${index}`).join(",");
      const config = readDebugConfig({ DEBUG_TEAM_RECIPIENT: key, DEBUG_ACCOUNTS: many });
      expect(config.accounts.size).toBe(16);
      expect(readDebugConfig({ DEBUG_TEAM_RECIPIENT: key, DEBUG_ACCOUNTS: "a b,c.d, ok-1" }).accounts).toEqual(new Set(["ok-1"]));
    });
  });

  // Breaks if production seals to staging's trace key when it is set there (as a secret, say): every holder of staging's key file could then open
  // the turns of production's listed people (client protocol, rule 650: production's key is its own).
  it("takes staging's trace key as no key on production alone", async () => {
    await inWorld(({ team }) => {
      // biome-ignore lint/security/noSecrets: staging's trace key's public half, written in staging's section, not a secret
      const staging = "juPj0kiV6wE04JOlh9uXzXV7j7tKk0qk_RHIWmeulQQ";
      const own = encodeBase64url(team.public);
      expect(readDebugConfig({ SYLO_ENV: "production", DEBUG_TEAM_RECIPIENT: staging, DEBUG_ACCOUNTS: ACCOUNT }).key).toBeUndefined();
      expect(readDebugConfig({ SYLO_ENV: "production", DEBUG_TEAM_RECIPIENT: ` ${staging}\n`, DEBUG_ACCOUNTS: ACCOUNT }).key).toBeUndefined();
      expect(readDebugConfig({ SYLO_ENV: "production", DEBUG_TEAM_RECIPIENT: own, DEBUG_ACCOUNTS: ACCOUNT }).key).toEqual(team.public);
      expect(readDebugConfig({ SYLO_ENV: "staging", DEBUG_TEAM_RECIPIENT: staging, DEBUG_ACCOUNTS: ACCOUNT }).key).toEqual(decodeBase64url(staging));
    });
  });

  it("keeps no trace of work that began before this object started", async () => {
    await inWorld(({ make, clock }) => {
      const before = clock.now - 10;
      clock.now += 5_000;
      const started = make();
      // The object started after the work did: the work was carried through a restart, and its trace would miss what it read.
      expect(started.forgotSince(before)).toBe(true);
      expect(started.forgotReason(before)).toBe("began_before_start");
      expect(started.forgotSince(clock.now + 1)).toBe(false);
      expect(started.forgotReason(clock.now + 1)).toBeUndefined();
    });
  });

  it("forgets the traces of turns and runs when words go, and any begun before keep none; audit events stay", async () => {
    await inWorld(({ make, clock }) => {
      const debug = make();
      debug.keep({ account: ACCOUNT, id: "t1", kind: "turn", text: WORDS });
      debug.keep({ account: ACCOUNT, id: "r1", kind: "run", text: WORDS });
      debug.keep({ account: ACCOUNT, id: "e1", kind: "event", text: "{}" });
      clock.now += 1000;
      debug.forgetContent();
      expect(debug.read(0).traces.map((trace) => trace.id)).toEqual(["e1"]);
      // A turn that began a second ago began before the words went; one that begins now doesn't.
      expect(debug.forgotSince(clock.now - 500)).toBe(true);
      expect(debug.forgotReason(clock.now - 500)).toBe("content_deleted");
      expect(debug.forgotSince(clock.now + 1)).toBe(false);
    });
  });

  it("remembers, by number alone, the messages that may quote a sensitive fact and the tasks that read one, across a restart", async () => {
    await inWorld(({ make }) => {
      const debug = make();
      expect(debug.taintedAfter(0)).toBe(false);
      debug.taint(10);
      debug.markRun("run-a");
      const restarted = make();
      expect(restarted.taintedAfter(9)).toBe(true);
      expect(restarted.taintedAfter(10)).toBe(false);
      expect(restarted.runCarries("run-a")).toBe(true);
      expect(restarted.runCarries("run-b")).toBe(false);
      for (let n = 0; n < 300; n += 1) {
        restarted.markRun(`r-${n}`);
        restarted.taint(100 + n);
      }
      expect(restarted.runCarries("r-299")).toBe(true);
      expect(restarted.runCarries("run-a")).toBe(false);
      expect(restarted.taintedAfter(398)).toBe(true);
    });
  });

  it("reads on after a trace by its id when several ended in one millisecond", async () => {
    await inWorld(({ make, clock }) => {
      const debug = make();
      for (const id of ["a", "b", "c"]) {
        debug.keep({ account: ACCOUNT, id, kind: "turn", text: WORDS });
      }
      const all = debug.read(0).traces.map((trace) => trace.id);
      expect(all).toEqual(["a", "b", "c"]);
      expect(debug.read(clock.now, "a").traces.map((trace) => trace.id)).toEqual(["b", "c"]);
      expect(debug.read(clock.now, "c").traces).toEqual([]);
    });
  });

  it("deletes what a list that no longer names the account, or a key taken away, no longer allows, as the object starts", async () => {
    await inWorld(({ make, team }) => {
      make().keep({ account: ACCOUNT, id: "t1", kind: "turn", text: WORDS });
      const off = make({ DEBUG_TEAM_RECIPIENT: encodeBase64url(team.public), DEBUG_ACCOUNTS: "acct-someone-else" });
      off.settle();
      expect(off.count()).toBe(0);
      make().keep({ account: ACCOUNT, id: "t2", kind: "turn", text: WORDS });
      const keyless = make({ DEBUG_ACCOUNTS: ACCOUNT });
      keyless.settle();
      expect(keyless.count()).toBe(0);
    });
  });

  it("drops traces older than 14 days, and the oldest past 400", async () => {
    await inWorld(({ make, clock }) => {
      const debug = make();
      debug.keep({ account: ACCOUNT, id: "old", kind: "turn", text: WORDS });
      clock.now += TRACE_AGE_MS + 1;
      debug.keep({ account: ACCOUNT, id: "new", kind: "turn", text: WORDS });
      expect(debug.read(0).traces.map((trace) => trace.id)).toEqual(["new"]);
      for (let i = 0; i < 400; i += 1) {
        clock.now += 1;
        debug.keep({ account: ACCOUNT, id: `t${i}`, kind: "turn", text: "x" });
      }
      expect(debug.count()).toBe(400);
      const first = debug.read(0);
      expect(first.traces[0]?.id).toBe("t0");
      expect(first.more).toBe(true);
    });
  });
});
