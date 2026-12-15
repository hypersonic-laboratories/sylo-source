// A server a person runs for themselves, through the package's API in whichever runtime imports this (crypto objects rules 363 to 369): the
// server's key and its proofs, an install pinned to it checking them in the core, the account's server in its chain, and rule 369's mark.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type DevDevice, type Result, type ServerProofMembers, SyloCrypto } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const ORIGIN = "https://sylo.example.com";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function refused<T>(outcome: Result<T>): string {
  if (outcome.ok) {
    throw new Error("passed where a refusal was expected");
  }
  return outcome.code;
}

function members(nonce: Uint8Array, more: Partial<ServerProofMembers> = {}): ServerProofMembers {
  return {
    use: "server",
    nonce,
    origin: ORIGIN,
    connect: "wss://sylo.example.com/connect",
    api: ORIGIN,
    release: "2026.12.1",
    apiVersion: "1.71",
    code: "printed",
    ...more,
  };
}

function genesis(device: DevDevice): Uint8Array {
  return ok(device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] })).head;
}

export function defineServerTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a person's own server in ${runtime}`, () => {
    test("an address is read into an origin by the core's one rule, and a fingerprint is twenty symbols", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      expect(ok(crypto.normaliseOrigin("sylo.example.com:443/")).origin).toBe(ORIGIN);
      expect(ok(crypto.normaliseOrigin("[2001:db8::1]:8443")).origin).toBe("https://[2001:db8::1]:8443");
      for (const address of ["http://sylo.example.com", "https://Sylo.example.com", "https://sylo.example.com/path", "https://3232235777"]) {
        expect(refused(crypto.normaliseOrigin(address))).toBe("invalid_object");
      }
      const key = crypto.createServerKey();
      expect(key.secret.length).toBe(32);
      expect(key.fingerprint).toMatch(/^[2-9A-HJKMNP-Z]{5}(-[2-9A-HJKMNP-Z]{5}){3}$/u);
      expect(ok(crypto.serverFingerprint(key.identity))).toEqual({ ok: true, server: key.server, fingerprint: key.fingerprint });
      expect(refused(crypto.serverFingerprint(new Uint8Array(32)))).toBe("invalid_key");
    });

    test("every origin the core takes is one the runtime's URL parser keeps as written or refuses, never another host's spelling", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const readAs = (address: string): string => {
        try {
          return new URL(address).origin;
        } catch {
          return "refused";
        }
      };
      const taken = [
        "sylo.example.com",
        "192.0.2.5:8443",
        "[2001:db8::1]",
        "0x7f.example.com",
        "sylo.0xg",
        "1.2.3.0xg",
        "xn--bcher-kva.example",
        "xn--a.example",
      ];
      for (const address of taken) {
        const origin = ok(crypto.normaliseOrigin(address)).origin;
        expect([origin, "refused"], address).toContain(readAs(origin));
      }
      // What the parser reads each refused host as: another spelling of an IPv4 address or a name, or nothing.
      const refusedHosts: readonly (readonly [string, string])[] = [
        ["1.2.3.0x4", "https://1.2.3.4"],
        ["0x7f.0x0.0x0.0x1", "https://127.0.0.1"],
        ["1.0x4", "https://1.0.0.4"],
        ["1.2.3.0x", "https://1.2.3.0"],
        ["sylo.0x1f", "refused"],
        ["1.2.3.09", "refused"],
        ["sylo .example.com", "refused"],
        ["sylo.exam\tple.com", "https://sylo.example.com"],
        ["sylo.ex%61mple.com", "https://sylo.example.com"],
        ["b\u00fccher.example", "https://xn--bcher-kva.example"],
        [`sylo.example${String.fromCodePoint(0x3002)}com`, "https://sylo.example.com"],
        ["sy\u00adlo.example.com", "https://sylo.example.com"],
      ];
      for (const [host, parserReads] of refusedHosts) {
        expect(refused(crypto.normaliseOrigin(`https://${host}`)), host).toBe("invalid_object");
        expect(readAs(`https://${host}`), host).toBe(parserReads);
      }
    });

    test("an instance's server is a 32-byte key id fixed for its life, and its options are checked", async () => {
      const module = await load();
      expect(() => SyloCrypto.instantiate(module, { environment: "staging", server: new Uint8Array(31) })).toThrow(/32-byte key id/u);
      expect(() => SyloCrypto.instantiate(module, { environment: "staging", activations: "all" as "proven" })).toThrow(/activations/u);
      const server = new Uint8Array(32).fill(0x5e);
      const crypto = SyloCrypto.instantiate(module, { environment: "staging", server, activations: "proven" });
      server.fill(0);
      expect(crypto.server).toEqual(new Uint8Array(32).fill(0x5e));
      expect(SyloCrypto.instantiate(module, { environment: "staging" }).server).toBeUndefined();
      // Renewing keeps it.
      expect(crypto.renew().server).toEqual(new Uint8Array(32).fill(0x5e));
    });

    test("a pinned install checks its server's proofs in the core, is marked by one that proves, and then seals only to proven activations", async () => {
      const module = await load();
      // The server's start, then its edge: an instance of its own id holding its key.
      const made = SyloCrypto.instantiate(module, { environment: "staging" }).createServerKey();
      const edge = SyloCrypto.instantiate(module, { environment: "staging", server: made.server });
      const key = edge.importServerKey(made.secret);
      expect(key.public()).toEqual({ identity: made.identity, server: made.server, fingerprint: made.fingerprint });

      // The install, pinned to it, with the wiring, and an account made there.
      const app = SyloCrypto.instantiate(module, { environment: "staging", server: made.server, activations: "proven" });
      const device = app.createDevDevice();
      const opened = ok(app.openChain({ heads: [genesis(device)], pinned: null }));
      // An instance with no server, as Sylo's own deployments are, refuses the account outright.
      const cloud = SyloCrypto.instantiate(module, { environment: "staging" });
      expect(refused(cloud.openChain({ heads: [genesis(device)], pinned: null }))).toBe("wrong_server");

      const { challenge, nonce, origin } = ok(app.serverChallenge("sylo.example.com"));
      expect(origin).toBe(ORIGIN);
      const proof = ok(key.prove(members(nonce, { proves: true }))).proof;
      const verified = ok(app.verifyServerProof({ challenge, proof }));
      expect(verified).toMatchObject({ server: made.server, fingerprint: made.fingerprint, env: "staging", code: "printed", proves: true, marked: true });
      // The challenge is spent.
      expect(() => app.verifyServerProof({ challenge, proof })).toThrow(/dropped/u);

      // Marked: an activation's bytes are refused, for the intent and its keys alike.
      const activation = app.createActivation();
      const session = (aud?: Uint8Array) => ({
        kind: "session",
        account: opened.account,
        bundle: opened.head,
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: T0,
        exp: T0 + 3_600_000,
        reads: 10,
        ...(aud === undefined ? {} : { aud }),
      });
      // Marked, and its record not yet sealed with the mark: nothing names an activation until it is (a dev device's file here).
      expect(refused(device.sign("intent", session(activation.id), "passcode"))).toBe("record_unsealed");
      device.export();
      expect(refused(device.sign("intent", session(activation.id), "passcode"))).toBe("unproven_activation");

      // A connection's nonce, the edge's proof in its `welcome`, and the proven activation it gives.
      const { connection, nonce: connectionNonce } = ok(app.serverConnection({ origin: ORIGIN, account: opened.account }));
      const welcome = ok(key.prove(members(connectionNonce, { use: "connection", aud: activation.id, account: opened.account, proves: true }))).proof;
      const proven = ok(connection.verify({ proof: welcome, activationKey: activation.keyObject }));
      expect(proven.aud).toEqual(activation.id);
      const intent = ok(device.sign("intent", session(), "passcode", { proven: proven.proven })).signed;
      expect(refused(device.sealIntentKeys({ activationKey: activation.keyObject, intent }))).toBe("unproven_activation");
      expect(ok(device.sealIntentKeys({ proven: proven.proven, intent })).sealed.length).toBeGreaterThan(0);
      // A proof made for another activation than the frame's.
      const other = app.createActivation();
      expect(refused(connection.verify({ proof: welcome, activationKey: other.keyObject }))).toBe("wrong_audience");
      // The proven activation goes with its connection.
      connection.drop();
      expect(() => device.sealIntentKeys({ proven: proven.proven, intent })).toThrow(/dropped/u);
    });

    test("a server's key signs only on its own server's instance, a pin holds against another key, and a refusal reports what the core checked", async () => {
      const module = await load();
      const made = SyloCrypto.instantiate(module, { environment: "staging" }).createServerKey();
      const stranger = SyloCrypto.instantiate(module, { environment: "staging" });
      expect(() => stranger.importServerKey(made.secret).prove(members(new Uint8Array(32)))).toThrow(/own server's instance/u);
      const other = SyloCrypto.instantiate(module, { environment: "staging" }).createServerKey();
      const edge = SyloCrypto.instantiate(module, { environment: "staging", server: other.server });
      const otherKey = edge.importServerKey(other.secret);
      const app = SyloCrypto.instantiate(module, { environment: "staging", server: made.server });
      const { challenge, nonce } = ok(app.serverChallenge(ORIGIN));
      const changed = app.verifyServerProof({ challenge, proof: ok(otherKey.prove(members(nonce))).proof });
      expect(changed).toEqual({ ok: false, code: "server_changed", fingerprint: other.fingerprint });
      // The pinned key's proof for this nonce from a server that moved: the origin it names. Before a pin, the code alone.
      const ownKey = SyloCrypto.instantiate(module, { environment: "staging", server: made.server }).importServerKey(made.secret);
      const moved = { origin: "https://new.example.com", connect: "wss://new.example.com/connect", api: "https://new.example.com" };
      const asked = ok(app.serverChallenge(ORIGIN));
      const elsewhere = app.verifyServerProof({ challenge: asked.challenge, proof: ok(ownKey.prove(members(asked.nonce, moved))).proof });
      expect(elsewhere).toEqual({ ok: false, code: "wrong_origin", origin: "https://new.example.com" });
      const unpinned = SyloCrypto.instantiate(module, { environment: "staging" });
      const first = ok(unpinned.serverChallenge(ORIGIN));
      const unvouched = unpinned.verifyServerProof({ challenge: first.challenge, proof: ok(ownKey.prove(members(first.nonce, moved))).proof });
      expect(unvouched).toEqual({ ok: false, code: "wrong_origin" });
    });
  });
}
