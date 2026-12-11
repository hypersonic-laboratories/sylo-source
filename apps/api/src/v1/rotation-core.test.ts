// A root key rotation at the backend with the real crypto core (rules 195, 199 and 201): the chains are the rotation vectors' own, as a
// rotation head is made only on the device it keeps. What the fake core can't show is here: the core's own word on what carries an
// authority, a head of a replaced identity, and each scope's rotation epoch. The stored-state rules are rotation.test.ts's. The backend runs
// no loop mode: lab and the default mode take these heads the same way.
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, vectorFilePath, vectorFilePaths } from "@sylo/vectors/vectors";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Core } from "../core.ts";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { HOLD_MS } from "./bundle.ts";
import { ChainCache } from "./chains.ts";
import { rotatedOf, writableOf } from "./epochs.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const cases = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-rotate", 1), repoRoot), "utf8"), "crypto-objects-rotate", 1).cases;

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

let backend: TestBackend;
let core: Core;

beforeAll(async () => {
  core = await realCore();
  backend = await startBackend({ core });
});
afterAll(() => backend.close());

// The vectors' chains share a genesis, and an account is one user's: each test starts from no user.
async function clear(): Promise<void> {
  await backend.pool.query("TRUNCATE api.users, api.bundle_heads, api.devices, api.sessions, api.email_codes CASCADE");
}
beforeEach(clear);

/** Signs in naming the vectors' genesis identity, as the device that made it would. */
async function signIn(genesis: Uint8Array): Promise<SignedIn> {
  const decoded = core.decodeBundleHead(genesis);
  if (!decoded.ok) {
    throw new Error("the vectors' genesis doesn't decode");
  }
  return devSignIn(backend, "dev-test", { identity: decoded.identity });
}

function post(user: SignedIn, head: Uint8Array): Promise<RawAnswer> {
  return backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]));
}

async function posted(user: SignedIn, chain: readonly Uint8Array[]): Promise<void> {
  for (const head of chain) {
    const answer = await post(user, head);
    if (answer.status !== 200) {
      throw new Error(`a head of the vectors answered ${answer.status} ${JSON.stringify(answer.json)}`);
    }
  }
}

describe("a rotation head at the backend, checked by the real core", () => {
  it("stores a rotation, refuses a head of the identity it replaced as old_identity, and takes the new identity's", async () => {
    const old = heads("chain-rotate-then-old-identity");
    const next = heads("chain-rotate-then-new-identity");
    const user = await signIn(old[0] ?? new Uint8Array());
    await posted(user, old.slice(0, 2));
    const { rows } = await backend.pool.query("SELECT chain_rotated FROM api.users WHERE id = $1", [user.user]);
    expect(rows).toEqual([{ chain_rotated: backend.clock.now }]);
    expect((await post(user, old[2] ?? new Uint8Array())).json).toEqual({ error: "bundle_refused", detail: "old_identity" });
    expect((await post(user, next[2] ?? new Uint8Array())).json).toMatchObject({ seq: 2 });
    // A rotation keeps one device: the newest head lists it alone.
    const stored = await backend.send({ method: "GET", target: "/v1/bundle", headers: [bearer(user.token)] });
    const served = Array.isArray(stored.json?.heads) ? stored.json.heads.map(String) : [];
    const rotation = core.decodeBundleHead(new Uint8Array(Buffer.from(served[1] ?? "", "base64url")));
    expect(rotation.ok && rotation.rotation && rotation.devices.length).toBe(1);
  });

  it("refuses a head for a missing or bad statement with the chain's own code, as any verifier does", async () => {
    const refused = [
      "chain-rotate-no-authority",
      "chain-rotate-by-passcode",
      "chain-rotate-by-identity",
      "chain-rotate-other-biometric",
      "chain-recovery-no-authority",
      "chain-cap-jump-65537",
      "chain-trust-signature-changed",
    ];
    const codes: string[] = [];
    for (const id of refused) {
      const found = vector(id);
      const chain = heads(id);
      await clear();
      const user = await signIn(chain[0] ?? new Uint8Array());
      await posted(user, chain.slice(0, -1)).catch((error: unknown) => {
        throw new Error(`${id}: ${String(error)}`);
      });
      const answer = await post(user, chain.at(-1) ?? new Uint8Array());
      expect(answer.json).toEqual({ error: "bundle_refused", detail: "error" in found ? found.error : "accepted" });
      codes.push(String(answer.json?.detail));
    }
    expect(new Set(codes)).toEqual(new Set(["statement_missing", "unknown_key", "change_mismatch", "bad_signature"]));
  });

  it("takes a genesis that commits recovery and names a wrap only with the wrap's bytes", async () => {
    const [genesis = new Uint8Array()] = heads("chain-wrap-another-plain");
    const decoded = core.decodeBundleHead(genesis);
    expect(decoded.ok && decoded.recovery && decoded.wrap !== null).toBe(true);
    const user = await signIn(genesis);
    expect((await post(user, genesis)).json).toEqual({ error: "wrap_mismatch" });
  });

  it("holds the chain when a real rotation loses to a plain head, and tells the next plain head so", async () => {
    const branch = heads("replace-fork-plain-branch", "kept");
    const rotated = heads("replace-fork-plain-branch");
    const user = await signIn(branch[0] ?? new Uint8Array());
    await posted(user, branch.slice(0, 2));
    // The rotation follows the genesis, where a plain head now stands: it lost only to that head, stored a moment ago.
    expect((await post(user, rotated[1] ?? new Uint8Array())).json).toEqual({ error: "head_conflict" });
    const { rows } = await backend.pool.query("SELECT chain_held FROM api.users WHERE id = $1", [user.user]);
    expect(rows).toEqual([{ chain_held: backend.clock.now + HOLD_MS }]);
    const held = await post(user, branch[2] ?? new Uint8Array());
    expect(held.json).toEqual({ error: "chain_held" });
    expect(held.headers["retry-after"]).toBe("300");
    backend.clock.now += HOLD_MS;
    expect((await post(user, branch[2] ?? new Uint8Array())).json).toMatchObject({ seq: 2 });
  });

  it("starts no hold for a plain sibling, or for a head whose only statement is a device change", async () => {
    const plain = heads("replace-fork-plain-sibling", "kept");
    const changed = heads("replace-fork-device-change-sibling", "kept");
    const landed = heads("replace-fork-no-rotation");
    const user = await signIn(landed[0] ?? new Uint8Array());
    await posted(user, landed);
    for (const loser of [plain[1], changed[1]]) {
      expect((await post(user, loser ?? new Uint8Array())).json).toEqual({ error: "head_conflict" });
    }
    const { rows } = await backend.pool.query("SELECT chain_held FROM api.users WHERE id = $1", [user.user]);
    expect(rows).toEqual([{ chain_held: null }]);
  });
});

describe("what the reserved space counts, beside the core's own bound (rule 200; crypto objects rule 65, step 7)", () => {
  const objects = parseVectorFile(
    vectorFilePaths("crypto-objects", 1).map((path) => readFileSync(new URL(path, repoRoot), "utf8")),
    "crypto-objects",
    1,
  ).cases;

  // The distinct known keys and scopes the backend counts over a chain's heads, as its held chains do: from each head's decoded labels.
  function counted(chain: readonly Uint8Array[]): { readonly keys: number; readonly scopes: number } {
    const keys = new Set<string>();
    const scopes = new Set<string>();
    for (const head of chain) {
      const decoded = core.decodeBundleHead(head);
      if (!decoded.ok) {
        throw new Error("a head of the vectors doesn't decode");
      }
      for (const key of decoded.keys) {
        keys.add(key);
      }
      for (const entry of decoded.epochs) {
        scopes.add(entry.scope);
      }
    }
    return { keys: keys.size, scopes: scopes.size };
  }

  it("counts exactly what the core counts: 256 where the core takes its last head, 257 where it refuses chain_too_large", async () => {
    for (const [id, of, count] of [
      ["chain-bound-keys-256", "keys", 256],
      ["chain-bound-keys-257", "keys", 257],
      ["chain-bound-scopes-256", "scopes", 256],
      ["chain-bound-scopes-257", "scopes", 257],
    ] as const) {
      const found = objects.find((each) => each.id === id);
      if (found === undefined) {
        throw new Error(`the vectors have no ${id}`);
      }
      const chain = found.inputs.array("heads").flatMap((head) => (head instanceof Uint8Array ? [head] : []));
      expect(counted(chain)[of], id).toBe(count);
      // The core's own word on the same chain: taken at its bound, refused one past it.
      const verified = await core.verifyBundle(chain, null);
      expect(verified.ok ? "accepted" : verified.code, id).toBe(count === 256 ? "accepted" : "chain_too_large");
      // And one head short of the refused one, the count is within the bound.
      expect(counted(chain.slice(0, -1))[of], id).toBeLessThanOrEqual(256);
    }
  });
});

describe("writable epochs after a rotation (rule 201), from the real core's rotation epochs", () => {
  it("takes the rotation epoch at once, an older epoch for 2 minutes after the backend stored the head, and never after", async () => {
    const ahead = vector("current-epoch-rotated-ahead");
    const chain = heads("current-epoch-rotated-ahead");
    const now = ahead.inputs.integer("now");
    // The test's clock moves to the vectors' time before anyone signs in, so the session outlives the move.
    backend.clock.now = now - 60_000;
    const user = await signIn(chain[0] ?? new Uint8Array());
    const chains = new ChainCache(core);
    const writable = (at: number) =>
      chains.with(backend.pool, user.user, async (held) => {
        if (held?.ok !== true) {
          throw new Error("the vectors' chain isn't held");
        }
        return writableOf(held.chain.epochs(), "core", at, rotatedOf(held.chain)).map((entry) => entry.epoch);
      });
    await posted(user, chain.slice(0, 1));
    const before = await writable(now);
    expect(before.length).toBeGreaterThan(0);
    backend.clock.now = now;
    await posted(user, chain.slice(1));
    const floor = "expected" in ahead ? ahead.expected.integer("epoch") : 0;
    // The rotation epoch starts after the backend's clock, and is writable all the same; the epoch writers used a moment ago still is.
    expect(await writable(now)).toEqual([floor, ...before]);
    expect(await writable(now + 120_000)).toEqual([floor, ...before]);
    expect(await writable(now + 120_001)).toEqual([floor]);
    expect(await writable(now + 86_400_000)).toEqual([floor]);
  });
});
