// The vault connection's rules (client protocol, rules 1077 and 1078), the machine alone with the facts it reads stood in for: the order of the
// proof's checks, what an unlock needs, when an answer may reach the sign-in desk, and what the clock and a retire do to a connection. The
// object's wiring (what is sent to whom, what the notifier does) is `web-vault.test.ts`'s; the real core's checks are `web-vault-core.test.ts`'s.
import type { Result, SignedBy, VerifiedUnlock } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { VAULT_PROOF_WAIT_MS, type VaultConn, VaultMachine, type VaultPorts, type VaultStep } from "./web-vault-connection.ts";

const bytes = (fill: number, length: number): Uint8Array => new Uint8Array(length).fill(fill);
const DEVICE = bytes(1, 16);
const DEVICE_TEXT = encodeBase64url(DEVICE);
const OTHER = bytes(2, 16);
const AT = 1_000_000_000_000;
const HOUR = 3_600_000;
const ENTRY_UNTIL = AT + 29 * 24 * HOUR;

/** A statement the stand-in core takes as an unlock: its id, and when it ends. */
function statementOf(id: number, at = AT): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ id: encodeBase64url(bytes(id, 32)), until: at + 12 * HOUR }));
}

/** A resume the stand-in core takes as signed over one connection's challenge. */
function resumeOver(challenge: string): Uint8Array {
  return new TextEncoder().encode(challenge);
}

class Ports implements VaultPorts {
  clock = AT;
  chain = true;
  /** What `connection.verify` answers; the device it proves and the role of the key that signed. */
  proved: Result<SignedBy> = { ok: true, device: DEVICE, role: "background" };
  readonly entries = new Map<string, { readonly until: number }>([[DEVICE_TEXT, { until: ENTRY_UNTIL }]]);
  readonly retiredDevices = new Set<string>();
  readonly spentIds = new Map<string, number>();
  unlockCalls = 0;

  now(): number {
    return this.clock;
  }
  chained(): boolean {
    return this.chain;
  }
  async proof(): Promise<Result<SignedBy>> {
    return this.proved;
  }
  entry(device: Uint8Array): { readonly until: number } | undefined {
    return this.entries.get(encodeBase64url(device));
  }
  retired(device: string): boolean {
    return this.retiredDevices.has(device);
  }
  unlock(input: { statement: Uint8Array; resume: Uint8Array; proved: Uint8Array; challenge: Uint8Array }): Result<VerifiedUnlock> {
    this.unlockCalls += 1;
    const body = JSON.parse(new TextDecoder().decode(input.statement)) as { id: string; until: number };
    // rule 296: the resume is signed over this connection's challenge, on this connection alone
    if (new TextDecoder().decode(input.resume) !== encodeBase64url(input.challenge)) {
      return { ok: false, code: "wrong_challenge" };
    }
    if (encodeBase64url(input.proved) !== DEVICE_TEXT) {
      return { ok: false, code: "wrong_device" };
    }
    const id = decodeBase64url(body.id) ?? new Uint8Array();
    return { ok: true, device: input.proved, id, at: body.until - 12 * HOUR, until: body.until, be: true, bs: false };
  }
  spent(device: string, id: string): boolean {
    return (this.spentIds.get(`${device}:${id}`) ?? 0) > this.clock;
  }
  spend(device: string, id: string, keepUntil: number): void {
    this.spentIds.set(`${device}:${id}`, keepUntil);
  }
}

const challengeOf = (n: number): string => encodeBase64url(bytes(n, 32));
const fresh = (challenge = challengeOf(7), helloAt = AT): VaultConn => ({ challenge, helloAt });

const typesOf = (step: VaultStep): string[] => step.send.map((frame: ServerFrame) => frame.type);

/** A connection that proved its key and is locked. */
async function proved(machine: VaultMachine, challenge = challengeOf(7)): Promise<VaultConn> {
  const step = await machine.proof(fresh(challenge), { type: "vault_proof", proof: "AAAA" });
  expect(step.close).toBeUndefined();
  return step.conn;
}

/** A connection that is unlocked by the statement numbered `id`. */
async function unlocked(machine: VaultMachine, id = 9, challenge = challengeOf(7)): Promise<VaultConn> {
  const step = machine.unlock(await proved(machine, challenge), {
    type: "vault_unlock",
    statement: encodeBase64url(statementOf(id)),
    resume: encodeBase64url(resumeOver(challenge)),
  });
  expect(step.unlocked).toBe(true);
  return step.conn;
}

const unlockFrame = (id: number, challenge: string) => ({
  type: "vault_unlock" as const,
  statement: encodeBase64url(statementOf(id)),
  resume: encodeBase64url(resumeOver(challenge)),
});

describe("the vault connection's proof", () => {
  it("takes the background key of a web entry and says it is locked", async () => {
    const machine = new VaultMachine(new Ports());
    const step = await machine.proof(fresh(), { type: "vault_proof", proof: "AAAA" });
    expect(step.conn.device).toBe(DEVICE_TEXT);
    expect(step.send).toEqual([{ type: "vault_state", unlocked: false }]);
    expect(step.close).toBeUndefined();
  });

  it("proof_by_full_device_refused: a full device's key is no web entry's, even when it proves the challenge", async () => {
    const ports = new Ports();
    ports.proved = { ok: true, device: OTHER, role: "background" };
    const step = await new VaultMachine(ports).proof(fresh(), { type: "vault_proof", proof: "AAAA" });
    expect(step.send).toEqual([{ type: "vault_refused", code: "wrong_device" }]);
    expect(step.close).toBe("refused");
    expect(step.conn.device).toBeUndefined();
  });

  it("refuses a key that is not the entry's background key, before it asks what device it is", async () => {
    const ports = new Ports();
    ports.proved = { ok: true, device: DEVICE, role: "passkey" };
    const step = await new VaultMachine(ports).proof(fresh(), { type: "vault_proof", proof: "AAAA" });
    expect(step.send).toEqual([{ type: "vault_refused", code: "wrong_key_role" }]);
    expect(step.close).toBe("refused");
  });

  it("refuses with the core's own code when the proof does not verify", async () => {
    const ports = new Ports();
    ports.proved = { ok: false, code: "wrong_challenge" };
    const step = await new VaultMachine(ports).proof(fresh(), { type: "vault_proof", proof: "AAAA" });
    expect(step.send).toEqual([{ type: "vault_refused", code: "wrong_challenge" }]);
    expect(step.close).toBe("refused");
  });

  it("retired_device_proof_refused: a device a retire names proves nothing, though the chain still lists it", async () => {
    const ports = new Ports();
    ports.retiredDevices.add(DEVICE_TEXT);
    const step = await new VaultMachine(ports).proof(fresh(), { type: "vault_proof", proof: "AAAA" });
    expect(step.send).toEqual([{ type: "vault_refused", code: "unknown_key" }]);
    expect(step.close).toBe("refused");
  });

  it("is taken once: a second proof is an invalid frame and changes nothing", async () => {
    const machine = new VaultMachine(new Ports());
    const conn = await proved(machine);
    const again = await machine.proof(conn, { type: "vault_proof", proof: "AAAA" });
    expect(again.refusal).toBe("invalid_frame");
    expect(again.conn).toEqual(conn);
  });
});

describe("unlocking", () => {
  it("is by a statement and a resume proof, and lasts to the statement's end", async () => {
    const machine = new VaultMachine(new Ports());
    const step = machine.unlock(await proved(machine), unlockFrame(9, challengeOf(7)));
    expect(step.send).toEqual([{ type: "vault_state", unlocked: true, until: AT + 12 * HOUR }]);
    expect(step.unlocked).toBe(true);
  });

  it("ends at the entry's own until when that comes first", async () => {
    const ports = new Ports();
    ports.entries.set(DEVICE_TEXT, { until: AT + HOUR });
    const machine = new VaultMachine(ports);
    const step = machine.unlock(await proved(machine), unlockFrame(9, challengeOf(7)));
    expect(step.send).toEqual([{ type: "vault_state", unlocked: true, until: AT + HOUR }]);
  });

  it("unlock_on_reconnect_by_resume_accepted: a new connection takes the same statement with a resume over its own challenge", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    await unlocked(machine, 9, challengeOf(7));
    // the first connection dropped; the key page reconnects and presents the statement it still holds, with the resume its unlock key signs over the new challenge
    ports.clock = AT + 5 * 60_000;
    const second = await proved(machine, challengeOf(8));
    const again = machine.unlock(second, unlockFrame(9, challengeOf(8)));
    expect(again.unlocked).toBe(true);
    expect(again.send).toEqual([{ type: "vault_state", unlocked: true, until: AT + 12 * HOUR }]);
    // and the resume of the old connection does not unlock the new one: it is signed over another challenge
    const replayed = machine.unlock(second, unlockFrame(9, challengeOf(7)));
    expect(replayed.unlocked).toBeUndefined();
    expect(replayed.send).toEqual([{ type: "vault_state", unlocked: false }]);
  });

  it("a refused unlock leaves the connection where it was and does not close it", async () => {
    const machine = new VaultMachine(new Ports());
    const conn = await proved(machine);
    const step = machine.unlock(conn, unlockFrame(9, challengeOf(99)));
    expect(step.conn).toEqual(conn);
    expect(step.close).toBeUndefined();
    expect(step.send).toEqual([{ type: "vault_state", unlocked: false }]);
  });

  it("is refused before the proof, as an invalid frame", () => {
    const machine = new VaultMachine(new Ports());
    const step = machine.unlock(fresh(), unlockFrame(9, challengeOf(7)));
    expect(step.refusal).toBe("invalid_frame");
    expect(step.unlocked).toBeUndefined();
  });

  it("is not decided without the chain: nothing ends, nothing unlocks", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = await proved(machine);
    ports.chain = false;
    const step = machine.unlock(conn, unlockFrame(9, challengeOf(7)));
    expect(step.close).toBeUndefined();
    expect(step.unlocked).toBeUndefined();
    expect(machine.tick(conn)).toBeUndefined();
  });
});

describe("answering", () => {
  it("answer_without_unlock_refused: a proved connection that never unlocked is told it is locked and its answer is dropped", async () => {
    const machine = new VaultMachine(new Ports());
    const verdict = machine.accepts(await proved(machine));
    expect(verdict.ok).toBe(false);
    if (verdict.ok) {
      return;
    }
    expect(verdict.step.refusal).toBe("device_required");
    expect(verdict.step.send).toEqual([{ type: "vault_state", unlocked: false }]);
    expect(verdict.step.close).toBeUndefined();
  });

  it("an unproved connection's answer is dropped", () => {
    const verdict = new VaultMachine(new Ports()).accepts(fresh());
    expect(verdict.ok).toBe(false);
  });

  it("is passed on while unlocked, before the statement's end", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    ports.clock = AT + 11 * HOUR;
    expect(machine.accepts(conn)).toEqual({ ok: true });
  });

  it("answer_after_lock_refused: a lock ends the statement, and an answer after it is dropped", async () => {
    const machine = new VaultMachine(new Ports());
    const conn = await unlocked(machine);
    const locked = machine.lock(conn);
    expect(locked.send).toEqual([{ type: "vault_state", unlocked: false }]);
    const verdict = machine.accepts(locked.conn);
    expect(verdict.ok).toBe(false);
    // and a connection that still holds the old state (another socket of the device, locked by the same lock) is stopped by the spent statement
    const stale = machine.accepts(conn);
    expect(stale.ok).toBe(false);
    if (!stale.ok) {
      expect(stale.step.log).toBe("answer_spent");
    }
  });

  it("is dropped past the statement's end, and the connection is told it is locked", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    ports.clock = AT + 12 * HOUR;
    const verdict = machine.accepts(conn);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.step.send).toEqual([{ type: "vault_state", unlocked: false }]);
      expect(verdict.step.conn.unlock).toBeUndefined();
    }
  });

  it("is dropped past the entry's until, and the connection ends", async () => {
    const ports = new Ports();
    ports.entries.set(DEVICE_TEXT, { until: AT + HOUR });
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    ports.clock = AT + HOUR;
    const verdict = machine.accepts(conn);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.step.close).toBe("ended");
    }
  });

  it("is dropped once the head no longer lists the device", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    ports.entries.delete(DEVICE_TEXT);
    const verdict = machine.accepts(conn);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.step.close).toBe("ended");
    }
  });
});

describe("locking", () => {
  it("unlock_replayed_after_lock_refused: the statement a lock spent unlocks no connection again, whatever challenge it is presented over", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const first = await unlocked(machine, 9, challengeOf(7));
    machine.lock(first);
    ports.clock = AT + 60_000;
    const second = await proved(machine, challengeOf(8));
    const replay = machine.unlock(second, unlockFrame(9, challengeOf(8)));
    expect(replay.unlocked).toBeUndefined();
    expect(replay.send).toEqual([{ type: "vault_state", unlocked: false }]);
    expect(replay.log).toBe("expired");
    // a new statement, which the person's next passkey check makes, does unlock
    expect(machine.unlock(second, unlockFrame(10, challengeOf(8))).unlocked).toBe(true);
  });

  it("renewal_does_not_unspend_a_locked_unlock: a statement locked under an entry that was about to end stays spent for its own 12 hours, after the entry is renewed", async () => {
    const ports = new Ports();
    ports.entries.set(DEVICE_TEXT, { until: AT + HOUR });
    const machine = new VaultMachine(ports);
    const first = await unlocked(machine, 9, challengeOf(7));
    // the connection was good only for the entry's hour, the statement for twelve
    expect(first.unlock?.until).toBe(AT + HOUR);
    machine.lock(first);
    // the entry is renewed past the statement's end (a newer head lists a later `until`), and the old hour has passed
    ports.entries.set(DEVICE_TEXT, { until: AT + 29 * 24 * HOUR });
    ports.clock = AT + 2 * HOUR;
    const second = await proved(machine, challengeOf(8));
    const replay = machine.unlock(second, unlockFrame(9, challengeOf(8)));
    expect(replay.unlocked).toBeUndefined();
    expect(replay.log).toBe("expired");
    expect(machine.unlock(second, unlockFrame(10, challengeOf(8))).unlocked).toBe(true);
    // and it is forgotten after its own end and the grace, as before
    ports.clock = AT + 12 * HOUR + 6 * 60_000;
    expect(ports.spent(DEVICE_TEXT, encodeBase64url(bytes(9, 32)))).toBe(false);
  });

  it("keeps a spent statement's id until its end and a few minutes more", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    machine.lock(await unlocked(machine));
    ports.clock = AT + 12 * HOUR + 4 * 60_000;
    expect(ports.spent(DEVICE_TEXT, encodeBase64url(bytes(9, 32)))).toBe(true);
    ports.clock = AT + 12 * HOUR + 6 * 60_000;
    expect(ports.spent(DEVICE_TEXT, encodeBase64url(bytes(9, 32)))).toBe(false);
  });

  it("a lock of a locked connection spends nothing", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const step = machine.lock(await proved(machine));
    expect(step.send).toEqual([{ type: "vault_state", unlocked: false }]);
    expect(ports.spentIds.size).toBe(0);
  });
});

describe("the clock and a retire", () => {
  it("closes_at_until: at the entry's until the connection is told the device is gone and closes", async () => {
    const ports = new Ports();
    ports.entries.set(DEVICE_TEXT, { until: AT + 2 * HOUR });
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    expect(machine.nextWake(conn)).toBe(AT + 2 * HOUR);
    ports.clock = AT + 2 * HOUR - 1;
    expect(machine.tick(conn)).toBeUndefined();
    ports.clock = AT + 2 * HOUR;
    const step = machine.tick(conn);
    expect(typesOf(step as VaultStep)).toEqual(["device_removed"]);
    expect(step?.send[0]).toEqual({ type: "device_removed", device: DEVICE_TEXT, at: AT + 2 * HOUR });
    expect(step?.close).toBe("ended");
    expect(step?.conn.unlock).toBeUndefined();
  });

  it("locks, and tells so, when the statement's end comes first", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = await unlocked(machine);
    expect(machine.nextWake(conn)).toBe(AT + 12 * HOUR);
    ports.clock = AT + 12 * HOUR;
    const step = machine.tick(conn);
    expect(step?.send).toEqual([{ type: "vault_state", unlocked: false }]);
    expect(step?.close).toBeUndefined();
  });

  it("retire_closes: a recorded retire ends the device's connection at once, unlocked or not", async () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const open = await unlocked(machine);
    const waiting = await proved(machine, challengeOf(8));
    ports.retiredDevices.add(DEVICE_TEXT);
    for (const conn of [open, waiting]) {
      const step = machine.tick(conn);
      expect(step?.close).toBe("ended");
      expect(step?.send).toEqual([{ type: "device_removed", device: DEVICE_TEXT, at: AT }]);
    }
  });

  it("closes a connection that stays unproved past 30 seconds, and not before", () => {
    const ports = new Ports();
    const machine = new VaultMachine(ports);
    const conn = fresh();
    expect(machine.nextWake(conn)).toBe(AT + VAULT_PROOF_WAIT_MS);
    ports.clock = AT + VAULT_PROOF_WAIT_MS - 1;
    expect(machine.tick(conn)).toBeUndefined();
    ports.clock = AT + VAULT_PROOF_WAIT_MS;
    expect(machine.tick(conn)?.close).toBe("unproved");
  });
});
