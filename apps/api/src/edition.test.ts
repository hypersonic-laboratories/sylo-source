// A gate of the edition's that throws refuses what it guards, as any failure of a route does: the email start makes no code and sends nothing,
// and a pairing request is answered `internal` before its route runs. A customer end that throws, or none, holds the purge before any row goes. A
// renewal end's try marks only the deletion it was made for, never one asked again while it ran.
import { afterEach, describe, expect, it } from "vitest";
import type { CodeSendGate, PairingGate, PendingDeletion } from "./edition.ts";
import { openEdition } from "./edition-open.ts";
import { type BackendOptions, devSignIn, json, startBackend, type TestBackend } from "./test/backend.ts";
import { approver, approverRead, b64, bytesOf, joinerSend, pairingBackend } from "./test/pairing.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const broken = (part: string) => (): never => {
  throw new Error(`the gate's ${part} broke`);
};

/** The open edition's gate, but for the one step that throws. */
function sendsBreakingAt(step: "ask" | "overall"): CodeSendGate {
  const gate = openEdition().codeSends();
  return {
    ask: step === "ask" ? broken(step) : (source, email, now, review) => gate.ask(source, email, now, review),
    refused: (email, now) => gate.refused(email, now),
    overall: step === "overall" ? broken(step) : (sent) => gate.overall(sent),
    reviewStopped: (source, now) => gate.reviewStopped(source, now),
    reviewWrong: (source, now) => gate.reviewWrong(source, now),
  };
}

function pairingBreakingAt(step: "joiner" | "appLookup"): PairingGate {
  const gate = openEdition().pairing();
  return {
    joiner: step === "joiner" ? broken(step) : (source, now) => gate.joiner(source, now),
    joinerMissed: (source, now) => gate.joinerMissed(source, now),
    appLookup: step === "appLookup" ? broken(step) : (user, now) => gate.appLookup(user, now),
    appMissed: (user, now) => gate.appMissed(user, now),
  };
}

async function started(edition: NonNullable<BackendOptions["edition"]>): Promise<TestBackend> {
  const { backend } = await pairingBackend({ edition });
  backends.push(backend);
  return backend;
}

describe("an edition's gate that throws", () => {
  it.each(["ask", "overall"] as const)("refuses an email start when the code-send gate's %s throws, making no code and sending nothing", async (step) => {
    const backend = await started({ ...openEdition(), codeSends: () => sendsBreakingAt(step) });
    const answer = await backend.send(json("POST", "/auth/email/start", { email: "person@example.com" }));
    expect([answer.status, answer.json]).toEqual([500, { error: "internal" }]);
    expect(backend.emails).toEqual([]);
    expect((await backend.pool.query("SELECT 1 FROM api.email_codes")).rowCount).toBe(0);
    expect(backend.logged).toContainEqual({ event: "auth.request", fields: expect.objectContaining({ route: "/auth/email/start", status: 500 }) });
  });

  it("refuses a joiner's request when the pairing gate's count throws, before the route makes anything", async () => {
    const backend = await started({ ...openEdition(), pairing: () => pairingBreakingAt("joiner") });
    const pairing = { id: b64(bytesOf("pairing", 16)), kind: "device", share: b64(bytesOf("Ya", 32)), ticket: b64(bytesOf("ticket", 32)) };
    const made = await joinerSend(backend, "POST", "/v1/pairings", { ...pairing, exp: backend.clock.now + 60_000 });
    expect([made.status, made.json]).toEqual([500, { error: "internal" }]);
    expect((await backend.pool.query("SELECT 1 FROM api.pairings")).rowCount).toBe(0);
    expect(backend.logged).toContainEqual({ event: "request.failed", fields: expect.objectContaining({ err_name: "Error" }) });
  });

  it("refuses an app's lookup when the pairing gate's check throws", async () => {
    const backend = await started({ ...openEdition(), pairing: () => pairingBreakingAt("appLookup") });
    const phone = await approver(backend);
    const found = await approverRead(backend, phone, "/v1/pairings/find/2222");
    expect([found.status, found.json]).toEqual([500, { error: "internal" }]);
  });
});

describe("an edition's customer end", () => {
  const Customer = "cus_FAKEONE";

  // An account with a Stripe customer, its deletion due now.
  async function dueWithCustomer(backend: TestBackend): Promise<string> {
    const { user } = await devSignIn(backend, "dev-test");
    await backend.pool.query("INSERT INTO api.billing_accounts (user_id, customer_id, created) VALUES ($1, $2, 1)", [user, Customer]);
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
      [user, backend.clock.now],
    );
    return user;
  }

  async function rowsOf(backend: TestBackend, user: string): Promise<Record<string, number>> {
    const count = async (sql: string) => (await backend.pool.query(sql, [user])).rows[0].n as number;
    return {
      users: await count("SELECT count(*)::int AS n FROM api.users WHERE id = $1"),
      billing: await count("SELECT count(*)::int AS n FROM api.billing_accounts WHERE user_id = $1"),
      deletions: await count("SELECT count(*)::int AS n FROM api.deletions WHERE user_id = $1"),
      sessions: await count("SELECT count(*)::int AS n FROM api.sessions WHERE user_id = $1"),
    };
  }

  it("that throws stops the purge before any row of the account's goes, and the next pass tries again", async () => {
    const asked: string[] = [];
    const end: { failing: boolean } = { failing: true };
    const edition = {
      ...openEdition(),
      endCustomer: () => async (customer: string) => {
        asked.push(customer);
        if (end.failing) {
          throw new Error("the customer end broke");
        }
      },
    };
    const backend = await startBackend({ edition });
    backends.push(backend);
    const user = await dueWithCustomer(backend);
    expect((await backend.purge()).purged).toBe(0);
    expect(asked).toEqual([Customer]);
    expect(await rowsOf(backend, user)).toEqual({ users: 1, billing: 1, deletions: 1, sessions: 1 });
    expect(backend.logged).toContainEqual({ event: "deletion.failed", fields: { user, err_name: "Error" } });
    end.failing = false;
    expect((await backend.purge()).purged).toBe(1);
    expect(asked).toEqual([Customer, Customer]);
    expect(await rowsOf(backend, user)).toEqual({ users: 0, billing: 0, deletions: 0, sessions: 0 });
  });
});

describe("an edition's renewal end", () => {
  const Week = 7 * 86_400_000;

  async function ask(backend: TestBackend, user: string, requested: number): Promise<void> {
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $3)",
      [user, requested, requested + Week],
    );
  }

  async function renewalOf(backend: TestBackend, user: string) {
    const { rows } = await backend.pool.query("SELECT requested, renewal_ended, renewal_tries, renewal_next FROM api.deletions WHERE user_id = $1", [user]);
    return rows;
  }

  // A renewal end during whose try the person cancels the deletion and asks again: the old row goes, a new one with a later `requested` comes.
  async function racing(outcome: "ended" | "throws") {
    const held: { backend?: TestBackend } = {};
    const edition = {
      ...openEdition(),
      endRenewal: () => async (deletion: PendingDeletion) => {
        const running = held.backend as TestBackend;
        await running.pool.query("DELETE FROM api.deletions WHERE user_id = $1", [deletion.user]);
        await ask(running, deletion.user, deletion.requested + 1_000);
        if (outcome === "throws") {
          throw new Error("the renewal end broke");
        }
        return "ended" as const;
      },
    };
    const backend = await startBackend({ edition });
    held.backend = backend;
    backends.push(backend);
    const { user } = await devSignIn(backend, "dev-test");
    await ask(backend, user, backend.clock.now);
    return { backend, user };
  }

  it("that ends a deletion cancelled and asked again during its try leaves the new one to be done", async () => {
    const { backend, user } = await racing("ended");
    expect((await backend.purge()).renewalsEnded).toBe(0);
    expect(await renewalOf(backend, user)).toEqual([{ requested: backend.clock.now + 1_000, renewal_ended: null, renewal_tries: 0, renewal_next: null }]);
    expect(backend.logged.some((line) => line.event === "deletion.renewal_ended")).toBe(false);
  });

  it("that fails for a deletion cancelled and asked again during its try leaves the new one's tries as they were", async () => {
    const { backend, user } = await racing("throws");
    expect((await backend.purge()).renewalsEnded).toBe(0);
    expect(await renewalOf(backend, user)).toEqual([{ requested: backend.clock.now + 1_000, renewal_ended: null, renewal_tries: 0, renewal_next: null }]);
  });
});
