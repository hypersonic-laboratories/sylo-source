// Talk through the package's API (crypto objects spec, rules 371 to 376), in whichever runtime imports this: the check of an account's own
// card, which the module makes, and what the calls of a native instance alone are given and give back. Those run in Rust's tests, natively
// and on phones, so here a stand-in answers them.

import { parseVectorFile, type VectorCase, type VectorFields } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type KeyRole, type PlatformDevice, type Result, SyloCrypto, SyloCryptoError, Talk } from "../../ts/index.ts";
import { readTape, type TapeMap, type TapeValue, withTape } from "../../ts/tape.ts";
import { type RawExports, watched } from "./instance.ts";

export const T0 = 1_790_000_000_000;
const ROLES: readonly KeyRole[] = ["background", "biometric", "passcode"];

export function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function heads(fields: VectorFields): Uint8Array[] {
  return fields.array("heads").map((head) => {
    if (!(head instanceof Uint8Array)) {
      throw new Error("a head that isn't bytes");
    }
    return head;
  });
}

/** A platform key's public half: the private one is never asked for here. */
async function publicKey(): Promise<Uint8Array> {
  type Pair = { readonly publicKey: CryptoKey };
  const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as Pair;
  return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
}

/** A phone's instance over the module, whose calls named in `answers` get that answer; `asked` keeps what each of those was given. */
export function phone(module: CompiledModule, answers: ReadonlyMap<string, TapeMap>): { crypto: SyloCrypto; asked: [string, TapeMap][] } {
  const asked: [string, TapeMap][] = [];
  const raw: RawExports = watched(module, { environment: "staging" }).raw;
  const other = SyloCrypto.fromNative(
    () => ({
      call(request) {
        const [operation, args] = readTape(request.slice()) as [string, TapeMap];
        const answer = answers.get(operation);
        if (answer !== undefined) {
          asked.push([operation, args]);
          return { status: 0, output: withTape(answer, 65_536, (tape) => tape.slice()) };
        }
        // The module under it was made for this environment already.
        if (operation === "instance.init") {
          return { status: 0, output: withTape({}, 16, (tape) => tape.slice()) };
        }
        const pointer = raw.input(request.length);
        new Uint8Array(raw.memory.buffer, pointer, request.length).set(request);
        const status = raw.call();
        return { status, output: new Uint8Array(raw.memory.buffer, raw.output(), raw.outputLength()).slice() };
      },
      end: () => undefined,
    }),
    { environment: "staging" },
  );
  return { crypto: other, asked };
}

export async function account(crypto: SyloCrypto): Promise<{ device: PlatformDevice; chain: BundleChain }> {
  const keys = await Promise.all(ROLES.map(async (role) => ({ role, pk: await publicKey() })));
  const device = ok(crypto.createDevice({ keys })).device;
  const { head } = ok(device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] }));
  return { device, chain: ok(crypto.openChain({ heads: [head], pinned: null })).chain };
}

export function defineTalkTests(runtime: string, load: () => Promise<CompiledModule>, vectors: string): void {
  const cases = parseVectorFile(vectors, "crypto-objects-talk", 1).cases;
  const named = (id: string): VectorCase => {
    const found = cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`the talk vectors have no ${id}`);
    }
    return found;
  };
  const numbered = { rotations: 1, n: 7 };
  const keys = { ...numbered, pk: new Uint8Array(32).fill(1), spk: new Uint8Array(32).fill(2), apk: new Uint8Array(32).fill(3) };

  describe(`talk keys and their cards in ${runtime}`, () => {
    test("a talk card is taken on its own chain, under its current identity and its count of rotations alone", async () => {
      const open = async (vector: VectorCase): Promise<BundleChain> => {
        const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
        return ok(crypto.openChain({ heads: heads(vector.inputs), pinned: null })).chain;
      };
      const taken = named("verify-own-talk-card-rotated");
      if (!("expected" in taken)) {
        throw new Error("the card taken is refused");
      }
      const { expected: want } = taken;
      expect((await open(taken)).verifyOwnTalkCard(taken.inputs.bytes("card"))).toEqual({
        ok: true,
        account: want.bytes("account"),
        rotations: want.integer("rotations"),
        n: want.integer("n"),
        pk: want.bytes("pk"),
        spk: want.bytes("spk"),
        apk: want.bytes("apk"),
        head: 0,
      });
      // A card with `head` (rule 391) gives it, and is taken as one without it.
      const headed = named("verify-own-talk-card-head");
      expect((await open(headed)).verifyOwnTalkCard(headed.inputs.bytes("card"))).toMatchObject({ ok: true, head: 1 });
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const members = { type: "talk-card", account: want.bytes("account"), pk: want.bytes("pk") };
      expect(ok(crypto.decodeObject("talk-card", taken.inputs.bytes("card"))).object).toMatchObject(members);
      for (const [id, code] of [
        ["verify-own-talk-card-wrong-account", "wrong_account"],
        ["verify-own-talk-card-pk-no-key", "invalid_key"],
        ["verify-own-talk-card-old-identity", "old_identity"],
        ["verify-own-talk-card-bad-signature", "bad_signature"],
        ["verify-own-talk-card-rotations-behind", "stale_card"],
      ] as const) {
        const refused = named(id);
        expect((await open(refused)).verifyOwnTalkCard(refused.inputs.bytes("card")), id).toEqual({ ok: false, code });
      }
    });

    test("a phone makes and opens talk keys by its own chain, and is given no secret", async () => {
      const sent = { id: "aaaaaaaaaaaaaaaaaaaaaa", envelope: new Uint8Array(8).fill(4), card: new Uint8Array(9).fill(5) };
      const answers = new Map<string, TapeMap>([
        ["device.make_talk", { ...sent, ...keys, handle: 900 }],
        ["device.open_talk", { ...keys, handle: 901 }],
      ]);
      const { crypto, asked } = phone(await load(), answers);
      const { device, chain } = await account(crypto);
      expect(device.makeTalk({ chain, n: 7, now: T0 + 1 })).toEqual({ ok: true, ...sent, keys, talk: expect.any(Talk) });
      const record = { id: sent.id, version: 1, seen: null, envelope: sent.envelope };
      expect(device.openTalk({ chain, ...record })).toEqual({ ok: true, keys, talk: expect.any(Talk) });
      const handles = { handle: expect.any(Number), chain: expect.any(Number) };
      expect(asked).toEqual([
        ["device.make_talk", { ...handles, n: 7, now: T0 + 1 }],
        ["device.open_talk", { ...handles, ...record }],
      ]);
      const stranger = (await account(phone(await load(), answers).crypto)).chain;
      expect(() => device.makeTalk({ chain: stranger, n: 7, now: T0 + 1 })).toThrow(SyloCryptoError);
    });

    test("a phone wraps its talk keys for a browser and asks whether its card is owed a turn, by its own chain (crypto objects rules 389 and 391)", async () => {
      const envelope = new Uint8Array(12).fill(6);
      const answers = new Map<string, TapeMap>([
        ["device.open_talk", { ...keys, handle: 901 }],
        ["talk.seal_wrap", { envelope }],
        ["talk_card.turn_owed", { owed: true }],
      ]);
      const { crypto, asked } = phone(await load(), answers);
      const { device, chain } = await account(crypto);
      const { talk } = ok(device.openTalk({ chain, id: "aaaaaaaaaaaaaaaaaaaaaa", version: 1, seen: null, envelope: new Uint8Array(8) }));
      const web = new Uint8Array(16).fill(8);
      const card = new Uint8Array(9).fill(5);
      expect(talk.sealWrap({ chain, newest: card, device: web, now: T0 + 2 })).toEqual({ ok: true, envelope });
      expect(chain.talkTurnOwed(card)).toEqual({ ok: true, owed: true });
      expect(asked.slice(1)).toEqual([
        ["talk.seal_wrap", { handle: expect.any(Number), chain: expect.any(Number), newest: card, device: web, now: T0 + 2 }],
        ["talk_card.turn_owed", { chain: expect.any(Number), card }],
      ]);
      const stranger = (await account(phone(await load(), answers).crypto)).chain;
      expect(() => talk.sealWrap({ chain: stranger, newest: card, device: web, now: T0 + 2 })).toThrow(SyloCryptoError);
    });

    test("a phone asks for the talk keys a rotation left it by its chain, and says when they are stored", async () => {
      const sent = { id: "aaaaaaaaaaaaaaaaaaaaaa", envelope: new Uint8Array(8).fill(4), card: new Uint8Array(9).fill(5) };
      const answers = new Map<string, TapeMap>([
        ["device.rotated_talk", { talk: { ...sent, ...keys, handle: 902 } }],
        ["device.talk_stored", {}],
        ["device.rotate_begin", { handle: 903, digest: keys.pk, body: null, message: null }],
      ]);
      const { crypto, asked } = phone(await load(), answers);
      const { device, chain } = await account(crypto);
      expect(device.rotatedTalk({ chain, now: T0 + 1 })).toEqual({ ok: true, made: { ...sent, keys, talk: expect.any(Talk) } });
      device.talkStored();
      answers.set("device.rotated_talk", { talk: null });
      expect(device.rotatedTalk({ chain, now: T0 + 2 })).toEqual({ ok: true, made: null });
      const [handle, given] = [expect.any(Number), expect.any(Number)];
      expect(asked).toEqual([
        ["device.rotated_talk", { handle, chain: given, now: T0 + 1 }],
        ["device.talk_stored", { handle }],
        ["device.rotated_talk", { handle, chain: given, now: T0 + 2 }],
      ]);
      // A rotation makes them only when it is told the account has a talk card.
      asked.length = 0;
      const plan = { chain, now: T0 + 3, authority: "words" } as const;
      device.beginRotation(plan);
      device.beginRotation({ ...plan, talk: true });
      expect(asked.map(([, args]) => args.talk)).toEqual([false, true]);
    });

    test("a contact's card is checked with everything its reader has or lacks, each said", async () => {
      const contact = new Uint8Array(32).fill(6);
      const { crypto, asked } = phone(await load(), new Map([["talk_card.verify", { account: contact, head: 0, ...keys }]]));
      const [first, held, card] = [7, 8, 9].map((fill) => new Uint8Array(12).fill(fill)) as [Uint8Array, Uint8Array, Uint8Array];
      const id = new Uint8Array(32).fill(10);
      const pin = { first: id, n: 3, line: id, rotations: 1, identity: id, floor: 2, epoch: 2 };
      expect(crypto.verifyTalkCard({ contact, first, line: [held], pin, firstId: id, held, card })).toEqual({ ok: true, account: contact, head: 0, ...keys });
      expect(crypto.verifyTalkCard({ contact, first: null, line: [], pin: null, firstId: null, held: null, card }).ok).toBe(true);
      const nothing: TapeValue = null;
      expect(asked.map(([, args]) => args)).toEqual([
        { contact, first, line: [held], pin, first_id: id, held, card },
        { contact, first: nothing, line: [], pin: nothing, first_id: nothing, held: nothing, card },
      ]);
    });
  });
}
