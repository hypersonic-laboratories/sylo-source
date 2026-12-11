// A root key rotation at the person's Durable Object (crypto objects spec, rules 52, 338, 339, 341 and 342), with the real crypto core in
// workerd: a rotation head pinned by the chain's own rules, a head of the replaced identity refused, a plain fork replaced by the backend's
// branch that ends in a rotation and a trusted one kept, the rotation record across a pin reset, what a rotation's pin forgets, which
// earlier device the kept entry is, and a reset's cancel by each kind of key. The chains are the rotation vectors' own, since a rotation
// head is made only on the device it keeps. Nothing here differs by loop mode: lab relaxes no key, pin or intent, so it runs as the default mode does.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { COMPANION_MINOR } from "@sylo/protocol/client/frames";
import { parseVectorFile, type VectorCase } from "@sylo/vectors/vectors";
import { describe, expect, it, vi } from "vitest";
import rotate from "../../../docs/specs/crypto-objects-rotate/v1.vectors.json?raw";
import { CLIENT_TAG } from "./hosts.ts";
import { addSigner, bindToKept, signerKeysOf, signersOf } from "./sockets.ts";
import { syloStub } from "./sylo.ts";
import { type HeadSource, SERVED_COOLDOWN_MS, SyloKeys, UNVERIFIED_COOLDOWN_MS } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const cases = parseVectorFile(rotate, "crypto-objects-rotate", 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the rotation vectors have no ${id}`);
  }
  return found;
}

function heads(id: string, name = "heads"): Uint8Array[] {
  return vector(id)
    .inputs.array(name)
    .map((head) => {
      if (!(head instanceof Uint8Array)) {
        throw new Error(`${id}: a head that isn't bytes`);
      }
      return head;
    });
}

const b64 = encodeBase64url;
const [GENESIS = new Uint8Array(), ROTATION = new Uint8Array()] = heads("replace-fork-plain-sibling");
const PLAIN = heads("replace-fork-plain-sibling", "kept")[1] ?? new Uint8Array();
const TRUSTED = heads("replace-fork-trusted-branch", "kept")[1] ?? new Uint8Array();
const opened = core.openChain({ heads: [GENESIS], pinned: null });
if (!opened.ok) {
  throw new Error("the vectors' genesis doesn't verify");
}
const ACCOUNT = opened.account;

/** A backend that serves `chain` from any place, and counts how often it is asked. */
function serving(chain: readonly Uint8Array[]): HeadSource & { asked: number } {
  const source = async (from: number) => {
    source.asked += 1;
    return chain.slice(from);
  };
  source.asked = 0;
  return source;
}

const NONE = serving([]);

/** Runs with a SyloKeys of the vectors' account in a fresh object's storage; `again` makes another over the same storage, as a restart does. */
/** The clock every SyloKeys of a test reads: a test moves it past the cooldown between two fetches a head asks for. */
const clock = { now: 1_800_000_000_000 };

async function withKeys(run: (keys: SyloKeys, again: () => SyloKeys, storage: DurableObjectStorage) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const make = () => new SyloKeys(cryptoModule, "local", ACCOUNT, state.storage, () => clock.now);
    await run(make(), make, state.storage);
  });
}

/** The entry a rotation head keeps: its id, and the key ids of its keys, as the core computes them. */
function keptEntry(head: Uint8Array): { readonly id: string; readonly keys: string[] } {
  const decoded = core.decodeObject("bundle", head);
  const [device] =
    decoded.ok && Array.isArray(decoded.object.devices) ? (decoded.object.devices as { id: Uint8Array; keys: { alg: string; pk: Uint8Array }[] }[]) : [];
  if (device === undefined) {
    throw new Error("a rotation head with no device");
  }
  return { id: b64(device.id), keys: device.keys.map((key) => b64(core.keyId(key.alg, key.pk))) };
}

/** The same head with its last byte changed: it still decodes, and its signature no longer verifies. */
function unsigned(head: Uint8Array): Uint8Array {
  const changed = head.slice();
  changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
  return changed;
}

async function pinned(keys: SyloKeys, chain: readonly Uint8Array[]): Promise<void> {
  for (const head of chain) {
    expect(await keys.takeHead(head, NONE)).toBe("taken");
  }
}

const idOf = (head: Uint8Array): string => {
  const decoded = core.decodeObject("bundle", head);
  return decoded.ok ? b64(decoded.id) : "";
};

describe("a rotation head at the person's Durable Object", () => {
  it("is pinned like any other head, moves the chain to the new identity, and counts in the rotation record", async () => {
    await withKeys(async (keys) => {
      const old = heads("chain-rotate-then-old-identity");
      const next = heads("chain-rotate-then-new-identity");
      expect(keys.rotations()).toBeUndefined();
      await pinned(keys, [GENESIS]);
      expect(keys.rotations()).toBe(0);
      await pinned(keys, [ROTATION]);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(ROTATION) });
      expect(keys.rotations()).toBe(1);
      expect(keys.listedDevices()).toHaveLength(1);
      // A head the identity it replaced signed is refused by its own code; the new identity's is taken. Nothing was fetched for either.
      expect(await keys.takeHead(old[2] ?? new Uint8Array(), NONE)).toBe("old_identity");
      expect(await keys.takeHead(next[2] ?? new Uint8Array(), NONE)).toBe("taken");
      expect(NONE.asked).toBe(0);
    });
  });

  it("forgets what it held when it pins a rotation, and names the kept entry by its id and its keys", async () => {
    await withKeys(async (keys) => {
      let changed = 0;
      keys.onKeysChanged(() => {
        changed += 1;
      });
      await pinned(keys, [GENESIS]);
      expect(keys.rotationKept()).toBeUndefined();
      expect(changed).toBe(0);
      await pinned(keys, [ROTATION]);
      expect(changed).toBeGreaterThan(0);
      expect(keys.heldScopes()).toEqual([]);
      const kept = keys.rotationKept();
      expect(kept === undefined ? undefined : b64(kept.now)).toBe(b64(keys.listedDevices()[0] ?? new Uint8Array()));
      // The kept entry is written under a new id: it is none of the ids the head before listed. Its keys are the rotation head's own.
      const before = core.openChain({ heads: [GENESIS], pinned: null });
      const listed = before.ok ? before.chain.last().devices.map((device) => b64(device.id)) : [];
      expect(listed).not.toContain(kept === undefined ? "" : b64(kept.now));
      expect(kept?.keys.map(b64)).toEqual(keptEntry(ROTATION).keys);
      expect(kept?.keys.length).toBeGreaterThan(0);
      // A plain head after it is no rotation: the move says nothing of a kept device.
      await pinned(keys, [heads("chain-rotate-then-new-identity")[2] ?? new Uint8Array()]);
      expect(keys.rotationKept()).toBeUndefined();
    });
  });
});

describe("a rotation beats a plain fork (rule 341)", () => {
  it("replaces the plain head it pinned with the backend's rotation, when the rotation head arrives on the route", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const moves: number[] = [];
      keys.onPinMoved((moved) => moves.push(moved.length));
      // The backend doesn't hold the rotation yet: the pin stays on the plain head.
      expect(await keys.takeHead(ROTATION, serving([GENESIS]))).toBe("stale_bundle");
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(PLAIN) });
      clock.now += SERVED_COOLDOWN_MS;
      const backend = serving([GENESIS, ROTATION]);
      expect(await keys.takeHead(ROTATION, backend)).toBe("taken");
      expect(backend.asked).toBe(1);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(ROTATION) });
      expect(keys.chainHeads()?.map(b64)).toEqual([GENESIS, ROTATION].map(b64));
      expect(keys.rotations()).toBe(1);
      expect(moves).toEqual([1]);
      expect(await keys.takeHead(PLAIN, NONE)).toBe("bundle_fork");
    });
  });

  it("goes by its chain's own count, not a stored one far above it: a real rotation still replaces the plain fork", async () => {
    await withKeys(async (keys, again, storage) => {
      await pinned(keys, [GENESIS, PLAIN]);
      // As a storage could hold it from before no package set this key: a record no chain of the account's ever had.
      storage.kv.put("chain.rotations", 1_000_000);
      const restarted = again();
      expect(restarted.rotations()).toBe(0);
      clock.now += SERVED_COOLDOWN_MS;
      expect(await restarted.takeHead(ROTATION, serving([GENESIS, ROTATION]))).toBe("taken");
      expect(restarted.pin()).toEqual({ seq: 1, id: idOf(ROTATION) });
      // The record follows the chain it accepted.
      expect(restarted.rotations()).toBe(1);
      expect(storage.kv.get("chain.rotations")).toBe(1);
    });
  });

  it("replaces a longer plain branch when a proof or intent has it fetch the backend's chain again", async () => {
    await withKeys(async (keys, again) => {
      const branch = heads("replace-fork-plain-branch", "kept");
      await pinned(keys, branch);
      expect(await keys.loadChain(serving(heads("replace-fork-plain-branch")), true)).toBe(true);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(ROTATION) });
      // What it kept is what a restart opens.
      expect(again().pin()).toEqual({ seq: 1, id: idOf(ROTATION) });
      expect(again().chainHeads()).toHaveLength(2);
    });
  });

  it("keeps a branch that holds a trusted head, and a fork whose backend branch holds no rotation", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, TRUSTED]);
      const backend = serving([GENESIS, ROTATION]);
      expect(await keys.takeHead(ROTATION, backend)).toBe("bundle_fork");
      expect(await keys.loadChain(backend, true)).toBe(true);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(TRUSTED) });
      expect(keys.rotations()).toBe(0);
    });
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const other = heads("replace-fork-no-rotation");
      const backend = serving(other);
      // A fork that is no rotation head is refused with no fetch; the backend's branch without a rotation replaces nothing.
      expect(await keys.takeHead(other[1] ?? new Uint8Array(), backend)).toBe("bundle_fork");
      expect(backend.asked).toBe(0);
      await keys.loadChain(backend, true);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(PLAIN) });
    });
  });

  it("lets a fetch that fails reach the route, which answers unavailable, and leaves the pin", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const down: HeadSource = async () => {
        throw new Error("the backend can't be had");
      };
      await expect(keys.takeHead(ROTATION, down)).rejects.toThrow();
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(PLAIN) });
    });
  });
});

describe("the rotation record, and a reset's cancel (rule 342)", () => {
  it("keeps the record across a pin reset, refuses an older prefix, and takes a sibling rotation the backend holds", async () => {
    await withKeys(async (keys, again, storage) => {
      await pinned(keys, [GENESIS, ROTATION]);
      // What a pin reset does: the heads go, and the record stays.
      storage.sql.exec("DELETE FROM chain_heads");
      const reset = again();
      expect(reset.hasChain).toBe(false);
      expect(reset.rotations()).toBe(1);
      expect(await reset.loadChain(serving(heads("replace-fork-reset-fewer")))).toBe(false);
      expect(await reset.loadChain(serving([GENESIS]))).toBe(false);
      expect(await reset.takeHead(GENESIS, serving([GENESIS]))).toBe("stale_bundle");
      expect(reset.hasChain).toBe(false);
      const sibling = heads("replace-fork-reset-sibling-rotation");
      // Only the account's own genesis asks for a fetch after a reset, and not within the cooldown of the fetch before.
      const backend = serving(sibling);
      expect(await reset.takeHead(sibling[1] ?? new Uint8Array(), backend)).toBe("stale_bundle");
      expect(await reset.takeHead(unsigned(GENESIS), backend)).toBe("stale_bundle");
      expect(await reset.takeHead(GENESIS, backend)).toBe("stale_bundle");
      expect(backend.asked).toBe(0);
      clock.now += SERVED_COOLDOWN_MS;
      expect(await reset.takeHead(GENESIS, backend)).toBe("taken");
      expect(backend.asked).toBe(1);
      expect(reset.pin()).toEqual({ seq: 1, id: idOf(sibling[1] ?? new Uint8Array()) });
      expect(reset.rotations()).toBe(1);
    });
  });

  const cancels = cases.filter((each) => {
    if (each.operation !== "verify_cancel" || !each.id.startsWith("verify-cancel-reset-")) {
      return false;
    }
    return idOf(heads(each.id)[0] ?? new Uint8Array()) === b64(ACCOUNT);
  });
  it.for(cancels)("takes a reset's cancel only from a trusted signer where the chain has one: $id", async (each) => {
    await withKeys(async (keys) => {
      await pinned(keys, heads(each.id));
      const taken = keys.takeCancel(each.inputs.bytes("cancel"));
      expect(taken.ok ? "recorded" : taken.code).toBe("error" in each ? each.error : "recorded");
      if (taken.ok) {
        expect(taken.names).toBe("reset");
      }
    });
  });

  it("has cases of a trusted key that signs and of keys that may not", () => {
    const outcomes = new Set(cancels.map((each) => ("error" in each ? each.error : "recorded")));
    expect([...outcomes]).toEqual(expect.arrayContaining(["recorded", "wrong_key_role", "bad_signature"]));
  });
});

describe("a head that asks for the backend's chain (backend API rule 202)", () => {
  it("is refused with no fetch unless it verifies on the heads this object keeps", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const backend = serving([GENESIS, ROTATION]);
      // Shaped like a rotation head and following the genesis, with a signature that doesn't verify.
      expect(await keys.takeHead(unsigned(ROTATION), backend)).toBe("bundle_fork");
      // Signed by the identity key, with no authority: whoever holds the old root key can make it, and it asks for nothing.
      const noAuthority = heads("chain-rotate-no-authority").at(-1) ?? new Uint8Array();
      expect(await keys.takeHead(noAuthority, backend)).toBe("bundle_fork");
      // A rotation head whose `prev` this object doesn't keep can't be verified here.
      const later = heads("chain-rotate-then-new-identity");
      expect(await keys.takeHead(later[2] ?? new Uint8Array(), backend)).toBe("chain_broken");
      expect(backend.asked).toBe(0);
      expect(keys.pin()).toEqual({ seq: 1, id: idOf(PLAIN) });
    });
  });

  it("checks no second rotation-shaped head for a few seconds after one fails, and then checks again", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const backend = serving([GENESIS, ROTATION]);
      expect(await keys.takeHead(unsigned(ROTATION), backend)).toBe("bundle_fork");
      // The genuine head inside that time is refused once, unread: nothing is fetched for it.
      clock.now += UNVERIFIED_COOLDOWN_MS - 1;
      expect(await keys.takeHead(ROTATION, backend)).toBe("bundle_fork");
      expect(backend.asked).toBe(0);
      clock.now += 1;
      expect(await keys.takeHead(ROTATION, backend)).toBe("taken");
      expect(backend.asked).toBe(1);
    });
  });

  it("starts the cooldown only once the backend has answered: a fetch that fails costs the next head no wait", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      const down: HeadSource = async () => {
        throw new Error("the backend can't be had");
      };
      await expect(keys.takeHead(ROTATION, down)).rejects.toThrow();
      const backend = serving([GENESIS, ROTATION]);
      expect(await keys.takeHead(ROTATION, backend)).toBe("taken");
      expect(backend.asked).toBe(1);
    });
  });

  it("is fetched for once when it verifies, and not again within the cooldown", async () => {
    await withKeys(async (keys) => {
      await pinned(keys, [GENESIS, PLAIN]);
      // The backend still serves the plain branch: the fetch changes nothing, and is the one fetch of this cooldown.
      const behind = serving([GENESIS, PLAIN]);
      expect(await keys.takeHead(ROTATION, behind)).toBe("bundle_fork");
      expect(behind.asked).toBe(1);
      const backend = serving([GENESIS, ROTATION]);
      expect(await keys.takeHead(ROTATION, backend)).toBe("bundle_fork");
      clock.now += SERVED_COOLDOWN_MS - 1;
      expect(await keys.takeHead(ROTATION, backend)).toBe("bundle_fork");
      expect(backend.asked).toBe(0);
      clock.now += 1;
      expect(await keys.takeHead(ROTATION, backend)).toBe("taken");
      expect(backend.asked).toBe(1);
    });
  });
});

describe("a connection at a rotation (rule 52)", () => {
  const kept = keptEntry(ROTATION);
  const [personKey = ""] = kept.keys;
  const thiefKey = b64(new Uint8Array(32).fill(9));
  const [mine, stolen] = ["A".repeat(22), "D".repeat(22)];

  it("is kept only by the key that signed for it, and bound to the kept entry's id with no new proof", () => {
    const phone = new WebSocketPair()[1];
    addSigner(phone, stolen, thiefKey);
    addSigner(phone, mine, personKey);
    expect(bindToKept(phone, kept.keys, kept.id)).toBe(true);
    expect(signersOf(phone)).toEqual([kept.id]);
    // Bound once, it stays bound through a later rotation that keeps the same key.
    expect(bindToKept(phone, kept.keys, mine)).toBe(true);
    expect(signersOf(phone)).toEqual([mine]);
  });

  it("is not kept for an entry planted to list the kept device's keys: the thief's own key signed for it", () => {
    // The stolen device's entry was rewritten to list the person's public keys, and the person's entry dropped. The thief's connection was
    // still signed for by the stolen device's key, which is no key of the entry the rotation keeps.
    const thief = new WebSocketPair()[1];
    addSigner(thief, stolen, thiefKey);
    expect(bindToKept(thief, kept.keys, kept.id)).toBe(false);
    expect(signersOf(thief)).toEqual([stolen]);
    // Nor under the person's own device id, where the thief planted a key of his in the person's entry.
    const planted = new WebSocketPair()[1];
    addSigner(planted, mine, thiefKey);
    expect(bindToKept(planted, kept.keys, kept.id)).toBe(false);
  });

  it("is not kept when no signing key was recorded for it, as on a connection from before this was kept", () => {
    const old = new WebSocketPair()[1];
    addSigner(old, mine);
    expect(bindToKept(old, kept.keys, kept.id)).toBe(false);
    old.serializeAttachment({ phase: "open", role: "client", minor: 0, signers: [mine] });
    expect(bindToKept(old, kept.keys, kept.id)).toBe(false);
    // Keys that don't pair with the signers one to one are read as none.
    old.serializeAttachment({ phase: "open", role: "client", minor: 0, signers: [mine, stolen], signerKeys: [personKey] });
    expect(bindToKept(old, kept.keys, kept.id)).toBe(false);
  });

  it("has the key that signed its session intent recorded when the object takes the session, as the intent names it and the chain lists it", async () => {
    const owner = new TestPerson();
    const backend = new TestBackend(owner);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const phone = await connect(owner.name);
    const welcome = (await phone.open(0, COMPANION_MINOR)).find((frame) => frame.type === "welcome");
    const { id: _id, ...session } = owner.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "");
    phone.send(session);
    await phone.drain();
    const recorded = await runInDurableObject(syloStub(env, owner.name), (_instance, state) =>
      state.getWebSockets(CLIENT_TAG).map((socket) => ({ signers: signersOf(socket), keys: signerKeysOf(socket) })),
    );
    const intent = core.decodeObject("intent", decodeBase64url(session.intent) ?? new Uint8Array());
    const by = intent.ok && intent.object.by instanceof Uint8Array ? b64(intent.object.by) : "";
    const entry = owner.device.deviceEntry() as { id: Uint8Array; keys: { alg: string; pk: Uint8Array }[] };
    expect(recorded).toEqual([{ signers: [b64(entry.id)], keys: [by] }]);
    expect(entry.keys.map((key) => b64(core.keyId(key.alg, key.pk)))).toContain(by);
    vi.restoreAllMocks();
  });

  it("stays open and answers when the object takes the rotation on its cancel route, while every other connection is told and closed", async () => {
    const name = `${b64(ACCOUNT)}.main`;
    const stub = syloStub(env, name);
    expect(await stub.edgeCancel({ head: GENESIS })).toMatchObject({ head: "taken" });
    const listed = core.openChain({ heads: [GENESIS], pinned: null });
    const [first = "", second = ""] = listed.ok ? listed.chain.last().devices.map((device) => b64(device.id)) : [];
    // Each connection is given the signer a session intent would have left it: the device's id, and the key that signed.
    const sign = (device: string, key?: string) =>
      runInDurableObject(stub, (_instance, state) => {
        for (const socket of state.getWebSockets(CLIENT_TAG)) {
          if (signersOf(socket).length === 0) {
            addSigner(socket, device, key);
          }
        }
      });
    const open = async (device: string, key?: string) => {
      const connection = await connect(name);
      await connection.open(0, COMPANION_MINOR);
      await sign(device, key);
      return connection;
    };
    const person = await open(first, personKey);
    const thief = await open(second, thiefKey);
    const planted = await open(first, thiefKey);
    const unkeyed = await open(first);
    // A connection labelled with the id the rotation will keep, signed for by another key: whoever held the old root key, with a backend
    // that told him the id early, listed an entry under it in a head of his own.
    const asKept = await open(kept.id, thiefKey);
    // And one that sent no session intent at all.
    const silent = await connect(name);
    await silent.open(0, COMPANION_MINOR);
    // That head of his is what this object held: the device list it kept is the rotation's own, so by ids nothing changes at the rotation.
    // A browser login and a Chrome grant signed under the kept id stand beside it.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put("devices.listed", [kept.id]);
      state.storage.sql.exec(
        "INSERT INTO logins (grant_id, device, exp, first_at, intent) VALUES (?, ?, ?, ?, ?)",
        "g".repeat(43),
        kept.id,
        Date.now() + 3_600_000,
        Date.now(),
        new Uint8Array(1).buffer,
      );
      state.storage.sql.exec(
        "INSERT INTO chrome_grants (grant_id, device, exp, label, first_at) VALUES (?, ?, ?, ?, ?)",
        "c".repeat(43),
        kept.id,
        Date.now() + 3_600_000,
        "Chrome",
        Date.now(),
      );
    });

    expect(await stub.edgeCancel({ head: ROTATION })).toMatchObject({ head: "taken", pin: { seq: 1 } });
    for (const gone of [thief, planted, unkeyed, asKept]) {
      expect((await gone.until((frame) => frame.type === "device_removed")).frame).toMatchObject({ type: "device_removed" });
      expect((await gone.closed).code).toBe(1008);
    }
    expect((await silent.closed).code).toBe(1008);
    // Every grant ends at a rotation, whichever id signed it, the kept one's too.
    await vi.waitFor(async () => {
      const live = await runInDurableObject(stub, (_instance, state) => [
        ...state.storage.sql.exec("SELECT grant_id FROM logins WHERE ended_at IS NULL").toArray(),
        ...state.storage.sql.exec("SELECT grant_id FROM chrome_grants WHERE ended_at IS NULL").toArray(),
      ]);
      expect(live).toEqual([]);
    });
    // The person's connection is the one left: it still answers, and is bound to the kept entry's id.
    const before = person.arrivals.length;
    await person.drain();
    expect(person.arrivals.slice(before).map(({ frame }) => frame.type)).toContain("pong");
    expect(person.arrivals.map(({ frame }) => frame.type)).not.toContain("device_removed");
    const left = await runInDurableObject(stub, (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => signersOf(socket)));
    expect(left).toEqual([[kept.id]]);
    // The object lists the kept device alone and keeps the rotation record; a head of the replaced identity is refused, the pinned one answered again.
    const stored = await runInDurableObject(stub, (_instance, state) => ({
      listed: state.storage.kv.get("devices.listed"),
      rotations: state.storage.kv.get("chain.rotations"),
    }));
    expect(stored).toEqual({ listed: [kept.id], rotations: 1 });
    expect(await stub.edgeCancel({ head: heads("chain-rotate-then-old-identity")[2] ?? new Uint8Array() })).toMatchObject({ head: "old_identity" });
    expect(await stub.edgeCancel({ head: ROTATION })).toEqual({ head: "taken", pin: { seq: 1, id: idOf(ROTATION) } });
  }, 30_000);
});

describe("what a rotation ends that no device id holds (rules 52 and 341)", () => {
  const hour = 3_600_000;
  const name = `${b64(ACCOUNT)}.main`;
  // A stub of its own for each call: one that met a restart is not asked again.
  const inObject = <T>(run: (state: DurableObjectState) => T) => runInDurableObject(syloStub(env, name), (_instance, state) => run(state));
  const restart = () => inObject((state) => state.abort("starts again")).catch(() => undefined);
  /** The object as new: the file's other tests pin the same account's chain. */
  const fresh = async () => {
    await inObject((state) => state.storage.deleteAll());
    await restart();
  };
  /** A computer linked on trust alone, one proved by `device`, a browser login and a Chrome grant, as a storage from before a rotation holds them. */
  const plant = (state: DurableObjectState, device: string) => {
    state.storage.kv.put("hosts", [
      { hostId: "mac-trusted", platform: "macos", secretHash: "A".repeat(43), linkedAt: 1 },
      { hostId: "mac-proved", platform: "macos", secretHash: "B".repeat(43), linkedAt: 1, device, provedAt: 1 },
    ]);
    state.storage.sql.exec("DELETE FROM logins");
    state.storage.sql.exec("DELETE FROM chrome_grants");
    state.storage.sql.exec(
      "INSERT INTO logins (grant_id, device, exp, first_at, intent) VALUES (?, ?, ?, ?, ?)",
      "g".repeat(43),
      device,
      Date.now() + hour,
      Date.now(),
      new Uint8Array(1).buffer,
    );
    state.storage.sql.exec(
      "INSERT INTO chrome_grants (grant_id, device, exp, label, first_at) VALUES (?, ?, ?, ?, ?)",
      "c".repeat(43),
      device,
      Date.now() + hour,
      "Chrome",
      Date.now(),
    );
  };
  const standing = () =>
    inObject((state) => ({
      hosts: state.storage.kv.get("hosts"),
      live: [
        ...state.storage.sql.exec("SELECT grant_id FROM logins WHERE ended_at IS NULL").toArray(),
        ...state.storage.sql.exec("SELECT grant_id FROM chrome_grants WHERE ended_at IS NULL").toArray(),
      ].length,
      ended: state.storage.kv.get("rotations.ended"),
    }));
  const take = (head: Uint8Array) => syloStub(env, name).edgeCancel({ head });
  const kept = keptEntry(ROTATION);

  it("unlinks a computer linked on trust alone with the proved one, and keeps that the rotation was ended for", async () => {
    await fresh();
    expect(await take(GENESIS)).toMatchObject({ head: "taken" });
    await inObject((state) => plant(state, kept.id));
    expect((await standing()).ended).toBeUndefined();
    expect(await take(ROTATION)).toMatchObject({ head: "taken", pin: { seq: 1 } });
    await vi.waitFor(async () => expect(await standing()).toEqual({ hosts: [], live: 0, ended: 1 }));
    // Both ids are refused from now on, as a removed device's host is: each links again as a new host.
    expect(await inObject((state) => ["mac-trusted", "mac-proved"].map((id) => state.storage.kv.get(`hostUnlinked:${id}`)))).toEqual([true, true]);
  }, 30_000);

  it("ends what a device the head doesn't list signed, its connection too, whatever list of devices was kept from the head before, or none", async () => {
    const listed = core.openChain({ heads: [GENESIS, PLAIN], pinned: null });
    // What the plain head lists: the list a package could set is the one that makes the look see no change at all.
    const devices = listed.ok ? listed.chain.last().devices.map((device) => b64(device.id)) : [];
    expect(devices.length).toBeGreaterThan(0);
    const stranger = b64(new Uint8Array(16).fill(7));
    // `said`: a list that says nobody went, as a package once could set it. `none`: no list at all, as after an import.
    for (const list of ["said", "none"] as const) {
      await fresh();
      expect(await take(GENESIS)).toMatchObject({ head: "taken" });
      // A login and a Chrome grant a device no head lists signed, and a connection it signed for; beside them, a listed device's connection.
      const lost = await connect(name);
      await lost.open(0, COMPANION_MINOR);
      const mine = await connect(name);
      await mine.open(0, COMPANION_MINOR);
      await inObject((state) => {
        plant(state, stranger);
        state.storage.kv.put("hosts", []);
        if (list === "said") {
          state.storage.kv.put("devices.listed", devices);
        } else {
          state.storage.kv.delete("devices.listed");
        }
        const [first, second] = state.getWebSockets(CLIENT_TAG);
        if (first !== undefined && second !== undefined) {
          addSigner(first, stranger, b64(new Uint8Array(32).fill(9)));
          addSigner(second, devices[0] ?? "", b64(new Uint8Array(32).fill(8)));
        }
      });
      expect((await standing()).live).toBe(2);
      expect(await take(PLAIN)).toMatchObject({ head: "taken" });
      await vi.waitFor(async () => expect((await standing()).live, list).toBe(0));
      // One of the two is told and closed, the one a device no longer listed signed for; the listed device's stays, and the list is the chain's.
      await vi.waitFor(async () => {
        const open = await inObject((state) => state.getWebSockets(CLIENT_TAG).map((socket) => signersOf(socket)));
        expect(open, list).toEqual([[devices[0]]]);
      });
      expect((await Promise.race([lost.closed, mine.closed])).code).toBe(1008);
      expect(await inObject((state) => state.storage.kv.get("devices.listed"))).toEqual(devices);
    }
  }, 60_000);

  it("drops the keys a removed device's intent gave when nothing else of the device is left, after an import cleared the list", async () => {
    const owner = new TestPerson();
    const backend = new TestBackend(owner);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const dropped = vi.spyOn(SyloKeys.prototype, "dropSignedBy");
    const signers = vi.spyOn(SyloKeys.prototype, "signers");
    const laptop = owner.join();
    const id = b64(laptop.deviceEntry().id as Uint8Array);
    const stub = () => syloStub(env, owner.name);
    const listedNow = () => runInDurableObject(stub(), (_instance, state) => state.storage.kv.get("devices.listed"));
    // The laptop opens a session and goes: its intent's keys stay held, with no connection, grant or login of its own left.
    const desk = await connect(owner.name);
    const welcome = (await desk.open(0, COMPANION_MINOR)).find((frame) => frame.type === "welcome");
    const { id: _id, ...session } = owner.session(welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "", { device: laptop });
    desk.send(session);
    await desk.drain();
    desk.close();
    await desk.closed;
    // As a whole import leaves it: no list of devices kept. A start with a head pinned writes it from the chain, the laptop listed.
    await runInDurableObject(stub(), (_instance, state) => state.storage.kv.delete("devices.listed"));
    expect(await listedNow()).toBeUndefined();
    // And without that start, as an instance that went on running: the list still absent when the head that removes the laptop comes.
    expect(await stub().edgeCancel({ head: owner.remove(laptop) })).toMatchObject({ head: "taken" });
    await vi.waitFor(() => expect(dropped.mock.calls.some(([devices]) => devices.includes(id))).toBe(true));
    const at = dropped.mock.calls.findIndex(([devices]) => devices.includes(id));
    expect(dropped.mock.results[at]?.value, "its keys were held, and went").toBe(true);
    expect(signers.mock.results.some((result) => (result.value as string[]).includes(id))).toBe(true);
    expect(await listedNow()).toEqual([b64(owner.device.deviceEntry().id as Uint8Array)]);
    vi.restoreAllMocks();
  }, 30_000);

  it("writes the list of devices from its chain at a start that finds none and a head pinned, and none with no head", async () => {
    await fresh();
    const listedNow = () => inObject((state) => state.storage.kv.get("devices.listed"));
    await restart();
    expect(await listedNow(), "no head pinned: no list is written").toBeUndefined();
    expect(await take(GENESIS)).toMatchObject({ head: "taken" });
    const listed = core.openChain({ heads: [GENESIS], pinned: null });
    const devices = listed.ok ? listed.chain.last().devices.map((device) => b64(device.id)) : [];
    await vi.waitFor(async () => expect(await listedNow()).toEqual(devices));
    await inObject((state) => {
      plant(state, b64(new Uint8Array(16).fill(7)));
      state.storage.kv.put("hosts", []);
      state.storage.kv.delete("devices.listed");
    });
    await restart();
    // The look that writes it checks what is held first: a grant and a login no listed device signed end with it.
    await vi.waitFor(async () => expect(await listedNow()).toEqual(devices));
    await vi.waitFor(async () => expect((await standing()).live).toBe(0));
  }, 30_000);

  it("ends, when the Sylo next starts, a rotation its storage was never ended for: one pinned while it was a relay, or before a package from before it came in", async () => {
    await fresh();
    expect(await take(GENESIS)).toMatchObject({ head: "taken" });
    expect(await take(ROTATION)).toMatchObject({ head: "taken", pin: { seq: 1 } });
    await vi.waitFor(async () => expect((await standing()).ended).toBe(1));
    // The storage as such a start finds it: the chain holds the rotation, and nothing here was ended for it. A relay ends nothing, as it
    // keeps none of this (the home spec, rule 13), and a package carries its own count with its own links.
    await inObject((state) => {
      plant(state, kept.id);
      state.storage.kv.delete("rotations.ended");
    });
    expect(await standing()).toMatchObject({ live: 2, ended: undefined });
    await restart();
    await vi.waitFor(async () => expect(await standing()).toEqual({ hosts: [], live: 0, ended: 1 }));
    // A storage that was ended for it is left alone at the next start: what the kept device linked since stays.
    await inObject((state) => plant(state, kept.id));
    await restart();
    expect(await standing()).toMatchObject({ live: 2, ended: 1 });
    // A count above the chain's own can't be true, whoever wrote it: the storage is taken as never ended, and ended.
    await inObject((state) => {
      state.storage.kv.put("rotations.ended", 1_000_000);
      state.storage.kv.put("chain.rotations", 1_000_000);
    });
    await restart();
    await vi.waitFor(async () => expect(await standing()).toEqual({ hosts: [], live: 0, ended: 1 }));
    await inObject((state) => plant(state, kept.id));
    expect(await take(ROTATION)).toMatchObject({ head: "taken" });
    // An ending would be queued behind the start: given the time the one above took several times over, nothing is ended.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await standing()).toMatchObject({ live: 2, ended: 1 });
    expect(((await standing()).hosts as unknown[]).length).toBe(2);
  }, 30_000);
});
