// Peers through the package's API (crypto objects spec, change `peers`), in whichever runtime imports this: what the backend and a
// person's Sylo check of a card, a line, a pin and a contact, and what a Sylo's keys refuse to sign or open. The chains, lines, cards and
// items are the peers vectors' own, as a card and a line statement are made on a full device, by a native instance.

import { parseVectorFile, type VectorCase, type VectorFields } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type Pinned, type Result, SyloCrypto, SyloCryptoError } from "../../ts/index.ts";

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

const T0 = 1_790_000_000_000;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function byteList(fields: VectorFields, name: string): Uint8Array[] {
  return fields.array(name).map((item) => {
    if (!(item instanceof Uint8Array)) {
      throw new Error(`${name} holds an item that isn't bytes`);
    }
    return item;
  });
}

function pinned(fields: VectorFields): Pinned {
  return {
    first: fields.bytes("first"),
    n: fields.integer("n"),
    line: fields.bytes("line"),
    rotations: fields.integer("rotations"),
    identity: fields.bytes("identity"),
    floor: fields.integer("floor"),
    epoch: fields.integer("epoch"),
  };
}

/** What a `verify_person` case serves, as `verifyPerson` takes it. */
function personInput(inputs: VectorFields): Parameters<SyloCrypto["verifyPerson"]>[0] {
  const names = inputs.names();
  return {
    contact: inputs.bytes("contact"),
    first: names.includes("first") ? inputs.bytes("first") : null,
    line: byteList(inputs, "line"),
    ...(names.includes("card") ? { card: inputs.bytes("card") } : {}),
    pin: names.includes("pin") ? pinned(inputs.object("pin")) : null,
    firstId: names.includes("first_id") ? inputs.bytes("first_id") : null,
  };
}

export function definePeersTests(runtime: string, load: () => Promise<CompiledModule>, vectors: string): void {
  const cases = parseVectorFile(vectors, "crypto-objects-peers", 1).cases;
  const named = (id: string): VectorCase => {
    const found = cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`the peers vectors have no ${id}`);
    }
    return found;
  };
  const expected = (vector: VectorCase): VectorFields => {
    if (!("expected" in vector)) {
      throw new Error(`${vector.id} is a refusal`);
    }
    return vector.expected;
  };
  const open = async (vector: VectorCase): Promise<{ crypto: SyloCrypto; chain: BundleChain }> => {
    const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
    return { crypto, chain: ok(crypto.openChain({ heads: byteList(vector.inputs, "heads"), pinned: null })).chain };
  };

  describe(`a card, a line and a contact in ${runtime}`, () => {
    test("a card is taken on its own chain, under its current identity alone", async () => {
      const taken = named("verify-own-card-taken");
      const want = expected(taken);
      const card = ok((await open(taken)).chain.verifyOwnCard(taken.inputs.bytes("card")));
      expect(card).toEqual({ ok: true, account: want.bytes("account"), epoch: want.integer("epoch"), kid: want.bytes("kid"), spk: want.bytes("spk") });
      for (const [id, code] of [
        ["verify-own-card-old-identity", "old_identity"],
        ["verify-own-card-other-pk", "key_mismatch"],
        ["verify-own-card-rotated-epoch", "rotated_epoch"],
      ] as const) {
        const refused = named(id);
        expect((await open(refused)).chain.verifyOwnCard(refused.inputs.bytes("card"))).toEqual({ ok: false, code });
      }
    });

    test("a line states its chain head by head, and a chain says which head last moved it", async () => {
      const whole = named("verify-own-line-whole");
      const { chain } = await open(whole);
      const statements = byteList(whole.inputs, "held");
      const tip = ok(chain.verifyOwnLine({ held: statements, statements: [], now: null }));
      expect(tip).toEqual({ ok: true, n: expected(whole).integer("n"), line: expected(whole).bytes("line"), replaced: false });
      expect(ok(chain.verifyOwnLine({ held: statements.slice(0, 3), statements: statements.slice(3), now: null })).n).toBe(tip.n);
      const said = chain.lineState();
      expect(said).toMatchObject({ seq: 5, rotation: false, rotations: 1, floor: 3 });
      expect(said.set).toHaveLength(2);
      // The handoff states the rotation head: before it the chain says another identity, and a floor of 0.
      const handoff = named("verify-own-line-handoff");
      const rotated = (await open(handoff)).chain.lineState();
      expect(rotated).toMatchObject({ seq: 4, rotation: true, rotations: 1, floor: 3 });
      expect(rotated.identity).toEqual(said.identity);
      const before = (await open(named("verify-own-line-plain-head-after"))).chain.lineState();
      expect(before).toMatchObject({ seq: 2, rotation: false, rotations: 0, floor: 0 });
      expect(before.identity).not.toEqual(said.identity);
      expect(before.head).not.toEqual(said.head);

      for (const [id, code] of [
        ["verify-own-line-lagging", "line_mismatch"],
        ["verify-own-line-skipped-head", "line_mismatch"],
        ["verify-own-line-handoff-raw-id", "line_mismatch"],
        ["verify-own-line-reordered", "line_broken"],
        ["verify-own-line-first-by-identity", "unknown_key"],
        ["verify-own-line-none", "stale_line"],
        ["verify-own-line-whole-as-new", "line_mismatch"],
        ["verify-own-line-first-two", "line_mismatch"],
        ["verify-own-line-start-over-replay", "stale_line"],
        ["verify-own-line-too-many-new", "too_large"],
        ["verify-own-line-start-over-ahead", "not_yet_valid"],
        ["verify-own-line-first-ahead", "not_yet_valid"],
      ] as const) {
        const refused = named(id);
        const now = refused.inputs.names().includes("now") ? refused.inputs.integer("now") : null;
        const input = { held: byteList(refused.inputs, "held"), statements: byteList(refused.inputs, "statements"), now };
        expect((await open(refused)).chain.verifyOwnLine(input)).toEqual({ ok: false, code });
      }
      const again = named("verify-own-line-start-over");
      const started = (await open(again)).chain.verifyOwnLine({
        held: byteList(again.inputs, "held"),
        statements: byteList(again.inputs, "statements"),
        now: null,
      });
      expect(started).toMatchObject({ ok: true, n: 0, replaced: true });
    });

    test("a pin is taken against the reader's own chain and the pin it holds", async () => {
      const signed = named("verify-contact-pin-background");
      const want = expected(signed);
      const taken = ok((await open(signed)).chain.verifyContactPin({ pin: signed.inputs.bytes("pin") }));
      expect(taken).toEqual({ ok: true, ...pinned(want), contact: want.bytes("contact"), device: want.bytes("device"), role: "background" });
      for (const [id, code] of [
        ["verify-contact-pin-own-below", "stale_pin"],
        ["verify-contact-pin-web-background", "wrong_key_role"],
        ["verify-contact-pin-held-other-line", "contact_mismatch"],
        ["verify-contact-pin-held-lower-n", "stale_pin"],
        ["verify-contact-pin-held-lower-epoch-other-line", "stale_pin"],
      ] as const) {
        const refused = named(id);
        const held = refused.inputs.names().includes("held") ? { held: refused.inputs.bytes("held") } : {};
        expect((await open(refused)).chain.verifyContactPin({ pin: refused.inputs.bytes("pin"), ...held })).toEqual({ ok: false, code });
      }
    });

    test("a signed item is checked against one card with no key, chain or secret", async () => {
      // An instance that holds nothing, as the backend's is: every case of the operation, through the package's call.
      const crypto = SyloCrypto.instantiate(await load(), { environment: "production" });
      const checks = cases.filter((vector) => vector.operation === "check_peer_item");
      expect(checks.length).toBeGreaterThan(30);
      for (const vector of checks) {
        const checked = crypto.checkPeerItem({ item: vector.inputs.bytes("item"), card: vector.inputs.bytes("card") });
        if ("error" in vector) {
          expect(checked, vector.id).toEqual({ ok: false, code: vector.error });
          continue;
        }
        const want = vector.expected;
        expect(checked, vector.id).toEqual({
          ok: true,
          from: want.bytes("from"),
          to: want.bytes("to"),
          id: want.bytes("id"),
          kind: want.text("kind"),
          at: want.integer("at"),
          exp: want.integer("exp"),
          epoch: want.integer("epoch"),
        });
      }
      // The words are the item's own to read, once it passed: the check gives none.
      const note = named("check-peer-item-note");
      const decoded = ok(crypto.decodeObject("peer-item", note.inputs.bytes("item"))).object as Record<string, unknown>;
      expect(new TextDecoder().decode(decoded.body as Uint8Array)).toBe("see you at eight");
      expect(Object.keys(ok(crypto.checkPeerItem({ item: note.inputs.bytes("item"), card: note.inputs.bytes("card") }))).sort()).toEqual([
        "at",
        "epoch",
        "exp",
        "from",
        "id",
        "kind",
        "ok",
        "to",
      ]);
    });

    test("a caller that follows no handoff is told the contact moved, and reads nothing else", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "production" });
      // The vectors' operation is a full device's, which follows handoffs unless a case says otherwise; the package's call follows none
      // unless it is asked to.
      const check = (id: string, handoffs?: boolean) => {
        const served = personInput(named(id).inputs);
        return crypto.verifyPerson(handoffs === undefined ? served : { ...served, handoffs });
      };
      // Left to itself the call takes no handoff: it stops at the statement before it, says the contact moved, and reads no card.
      const left = expected(named("verify-person-handoffs-left"));
      for (const walked of [ok(check("verify-person-handoffs-left")), ok(check("verify-person-handoffs-left", false))]) {
        // Nothing but where the walk stopped: no identity, floor or card to read without asking.
        expect(walked).toEqual({ ok: true, moved: true, n: left.integer("n"), line: left.bytes("line") });
      }
      expect(ok(check("verify-person-handoffs-left", true))).toMatchObject({ n: left.integer("n") + 2, rotations: 1, moved: false });
      expect(ok(check("verify-person-handoffs-left-none"))).toMatchObject({ moved: false, card: { epoch: 2 } });
      expect(check("verify-person-handoffs-left-bad")).toEqual({ ok: false, code: "unknown_key" });
      expect(check("verify-person-too-many")).toEqual({ ok: false, code: "too_large" });
    });

    test("a contact is checked from the pinned statement on, and a new identity is taken only by walking its handoff", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "production" });
      // The vectors' operation is a full device's, which follows handoffs unless a case says otherwise; the package's call follows none
      // unless it is asked to.
      const check = (id: string, handoffs?: boolean) => {
        const served = personInput(named(id).inputs);
        return crypto.verifyPerson(handoffs === undefined ? served : { ...served, handoffs });
      };
      for (const id of ["verify-person-first-sight", "verify-person-pinned-handoff", "verify-person-sibling-pinned-behind"]) {
        const want = expected(named(id));
        const walked = ok(check(id, true));
        if (walked.moved) {
          throw new Error(`${id} moved`);
        }
        expect({ first: walked.first, n: walked.n, line: walked.line, rotations: walked.rotations, identity: walked.identity, floor: walked.floor }).toEqual({
          first: want.bytes("first"),
          n: want.integer("n"),
          line: want.bytes("line"),
          rotations: want.integer("rotations"),
          identity: want.bytes("identity"),
          floor: want.integer("floor"),
        });
        const card = want.names().includes("epoch") ? { epoch: want.integer("epoch"), kid: want.bytes("kid"), spk: want.bytes("spk") } : null;
        expect(walked.card).toEqual(card);
      }
      for (const [id, code] of [
        ["verify-person-no-statement", "stale_line"],
        ["verify-person-ends-before-pin", "stale_line"],
        ["verify-person-other-at-pin", "contact_mismatch"],
        ["verify-person-started-over-empty", "contact_mismatch"],
        ["verify-person-sibling-pinned-at", "contact_mismatch"],
        ["verify-person-sibling-pinned-past", "unknown_key"],
        ["verify-person-dropped", "line_broken"],
        ["verify-person-handoff-by-old-identity", "unknown_key"],
        ["verify-person-card-no-handoff", "bad_signature"],
        ["verify-person-card-old-identity", "old_identity"],
        ["verify-person-card-below-pin", "stale_card"],
        ["verify-person-card-below-floor", "rotated_epoch"],
      ] as const) {
        expect(check(id, true)).toEqual({ ok: false, code });
      }
    });

    test("of a device's keys only its biometric key signs a line statement, and any of them a contact pin", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const publicKey = async (): Promise<Uint8Array> => {
        const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
        return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
      };
      const keys = [
        { role: "background" as const, pk: await publicKey() },
        { role: "biometric" as const, pk: await publicKey() },
        { role: "passcode" as const, pk: await publicKey() },
      ];
      const phone = ok(crypto.createDevice({ keys })).device;
      const decoded = ok(crypto.decodeObject("peer-line", named("decode-peer-line-set").inputs.bytes("bytes"))).object as Record<string, unknown>;
      const { v: _v, type: _type, key: _key, ...statement } = decoded;
      const members = statement as Parameters<typeof phone.prepare>[1];
      expect(phone.prepare("peer-line", members, "biometric").ok).toBe(true);
      expect(phone.prepare("peer-line", members, "passcode")).toEqual({ ok: false, code: "wrong_key_role" });
      expect(phone.prepare("peer-line", members, "background")).toEqual({ ok: false, code: "wrong_key_role" });
      // Members that name another key than this device's are refused: a statement shows the key that signs it.
      expect(phone.prepare("peer-line", { ...members, key: decoded.key } as Parameters<typeof phone.prepare>[1], "biometric")).toEqual({
        ok: false,
        code: "key_mismatch",
      });
      // A dev device's keys sign none of the three, whatever the members: the core has no such call.
      const dev = crypto.createDevDevice();
      for (const type of ["peer-line", "peer-card", "peer-item"]) {
        expect(() => dev.sign(type as Parameters<typeof dev.sign>[0], members, "passcode"), type).toThrow(
          new SyloCryptoError("a dev device's key signs no line statement, peer card or peer item"),
        );
      }
      const pin = ok(crypto.decodeObject("contact-pin", named("decode-contact-pin").inputs.bytes("bytes"))).object as Record<string, unknown>;
      const { v: _pv, type: _ptype, by: _by, ...values } = pin;
      for (const role of ["background", "biometric", "passcode"] as const) {
        expect(phone.prepare("contact-pin", values as Parameters<typeof phone.prepare>[1], role).ok).toBe(true);
      }
    });

    test("a Sylo signs an item only as its own account with a secret it holds, and opens only what is sealed to a key it holds", async () => {
      // Ana's chain and card, with an activation that holds no `peers` secret: her card passes, and nothing is signed.
      const taken = named("verify-own-card-taken");
      const { crypto, chain } = await open(taken);
      const activation = crypto.createActivation();
      const sealing = named("seal-peer-item-note").inputs;
      const item = {
        chain,
        own: taken.inputs.bytes("card"),
        card: sealing.bytes("card"),
        to: sealing.bytes("to"),
        id: sealing.bytes("id"),
        kind: sealing.text("kind"),
        at: T0,
        exp: T0 + 60_000,
        body: sealing.bytes("body"),
        now: T0,
      };
      expect(activation.sealPeerItem(item)).toEqual({ ok: false, code: "scope_not_granted" });
      // Under another account's card as her own, the refusal comes before her keys are looked at.
      expect(activation.sealPeerItem({ ...item, own: sealing.bytes("card") })).toEqual({ ok: false, code: "wrong_account" });

      // Ben's chain, and an envelope sealed to his `peers` epoch: an activation with no secret of it opens nothing.
      const pinning = named("verify-contact-pin-background");
      const ben = await open(pinning);
      const opening = named("open-peer-item-note").inputs;
      const cards = opening.object("cards");
      const reading = {
        chain: ben.chain,
        envelope: opening.bytes("envelope"),
        from: opening.bytes("from"),
        newest: cards.bytes("newest"),
        floor: 0,
        stored: opening.integer("stored"),
        now: opening.integer("now"),
      };
      expect(ben.crypto.createActivation().openPeerItem(reading)).toEqual({ ok: false, code: "wrong_recipient" });
    });
  });
}
