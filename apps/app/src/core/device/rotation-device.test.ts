// A phone's part in "Remove and lock out" (crypto objects spec, rule 340), against the real crypto core for everything but the rotation
// itself: the core's two rotation calls are a native instance's alone (the WebAssembly module leaves them out), so they are stood in for
// here, and what is checked is what this device does around them. The biometric key alone signs; the new root key is sealed beside the
// old one, with the head, before anything can be sent; the swap wipes the old key only once told the head is stored; and a stop at any
// point is taken up at the next open. The rotation head's own checks are the core's (crypto/core/src/rotate.rs, crypto/mobile/tests).
import { BundleChain, PlatformDevice, type Rotation, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { DEVICE_KEY } from "./shelf.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const cachedModule = await loadModule();
const WRAP = Uint8Array.of(7, 7, 7);
const RECORD = `${DEVICE_KEY}.rotation`;
const NEW = { authority: "biometric", newWords: true } as const;
const seenStored = (head: Uint8Array | undefined) => JSON.stringify({ head: encodeBase64url(head ?? new Uint8Array()), stage: "stored" });

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A phone on its own account, with the core's rotation calls stood in for: `finishRotation` gives a device of the same platform keys with
 * a root key and an id of its own, as a rotation's kept device has, and that device's genesis as the head, which is only ever kept here.
 */
async function phone(options: { checks?: ("pass" | "cancelled" | "invalidated")[]; refuses?: string; bySigner?: "biometric" | "words"; words?: string } = {}) {
  const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const keys = fakeKeys(options.checks === undefined ? {} : { checks: options.checks });
  const store = memoryStore();
  const clock = { now: NOW };
  const open = (slot: string = DEVICE_KEY) => AppDevice.reopen(store, "staging", { now: () => clock.now, crypto: async () => instance, keys, slot });
  const device = await AppDevice.open(store, "staging", { now: () => clock.now, crypto: async () => instance, keys });
  const made = { head: undefined as Uint8Array | undefined, id: undefined as Uint8Array | undefined, dropped: 0, begun: [] as object[] };
  // The head that stands in for the rotation's: a real head of this device's at the place right after its genesis, which is where a
  // rotation's would sit. `nextHead` makes another for the same place, as another device's head landing there first would be.
  const nextHead = (): Uint8Array => {
    clock.now += 1000;
    const added = device.headAddingEpoch("logins");
    if (added === undefined) {
      throw new Error("no head to stand in");
    }
    return added.head;
  };
  const standIn = nextHead();
  // a native instance answers words that are none with the core's refusal; the WebAssembly module has no such call and throws
  vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: false, code: "invalid_words" });
  vi.spyOn(PlatformDevice.prototype, "beginRotation").mockImplementation((input) => {
    made.begun.push({ authority: input.authority, words: input.words, wrap: input.wrap, newWords: input.newWords });
    if (options.refuses !== undefined) {
      return { ok: false, code: options.refuses };
    }
    const rotation = {
      drop: () => {
        made.dropped += 1;
      },
    } as unknown as Rotation;
    const statement = options.bySigner === "words" ? null : { body: Uint8Array.of(1), message: Uint8Array.of(2, 3) };
    return { ok: true, rotation, digest: new Uint8Array(32), statement };
  });
  vi.spyOn(PlatformDevice.prototype, "finishRotation").mockImplementation(function (this: PlatformDevice) {
    const created = instance.createDevice({ keys: this.info().keys.map(({ role, pk }) => ({ role, pk })) });
    if (!created.ok) {
      throw new Error(created.code);
    }
    made.head = standIn;
    made.id = created.device.info().id;
    // no line here: a rotation of an account without one makes neither a handoff nor a card (crypto objects rule 357)
    return { ok: true, head: standIn, handoff: null, card: null, wrap: WRAP, words: options.words ?? null, device: created.device };
  });
  const turning = device.rotating();
  if (turning === undefined) {
    throw new Error("a phone's device with no rotation");
  }
  const vaults = () => [...keys.blobs.keys()].filter((name) => name.startsWith("sylo.vault.")).sort();
  const [vault = ""] = vaults();
  /** The new key as kept beside the vault: what it says of itself, and the sealed key after it. */
  const next = () => {
    const bytes = keys.blobs.get(`${vault}.next`);
    if (bytes === undefined) {
      return undefined;
    }
    const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4);
    const about = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as Record<string, unknown>;
    return { bytes, about, text: new TextDecoder().decode(bytes.subarray(0, 8 + length)), sealed: bytes.slice(8 + length) };
  };
  /** The swap, once this device's own chain holds the rotation's head, as the flow asks for it only then. */
  const complete = async (): Promise<boolean> => {
    if (made.head !== undefined) {
      await device.devices().keepHead(made.head);
    }
    return turning.complete();
  };
  return { instance, keys, store, device, turning, made, open, vaults, vault, next, nextHead, complete };
}

describe("who signs a rotation on a phone", () => {
  it("its own biometric key, which a genesis trusts, with no words committed and no home elsewhere", async () => {
    const p = await phone();
    expect(p.turning.signers()).toEqual({ committed: false, biometric: true, homeElsewhere: false, wrapNamed: false });
    expect(p.device.commitsRecovery()).toBe(false);
  });

  it("on the computer that hosts the person's Sylo, its own keys sign: only a home that is another device is said to be elsewhere", async () => {
    const p = await phone();
    vi.spyOn(BundleChain.prototype, "home").mockReturnValue(p.device.id);
    expect(p.turning.signers()).toEqual({ committed: false, biometric: true, homeElsewhere: false, wrapNamed: false });
    vi.spyOn(BundleChain.prototype, "home").mockReturnValue(new Uint8Array(16).fill(5));
    expect(p.turning.signers()).toMatchObject({ homeElsewhere: true });
  });

  it("a core without the rotation calls (the WebAssembly module, a phone's older binary) offers none, and commits no words", async () => {
    const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => instance, keys: fakeKeys() });
    expect(device.rotating()).toBeUndefined();
    expect(await device.signRecoveryCommit({ words: "any", wrap: WRAP }, "prompt")).toEqual({ ok: false, code: "unavailable_here" });
  });

  it("a dev device makes none", async () => {
    const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => instance, keys: null });
    expect(device.rotating()).toBeUndefined();
    expect(device.devices().rotation?.()).toBeUndefined();
    expect(device.devices().lockedOut?.()).toBe(false);
  });
});

describe("a phone that joins with the recovery words", () => {
  const Kid = new Uint8Array(32).fill(7);
  const Statement = Uint8Array.of(5, 5, 5);

  /** A join on a chain that commits a recovery key, with the core's words calls stood in for; what each head it signed carried. */
  async function join(trust: boolean | undefined) {
    const first = await phone();
    const made = first.device.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    const state = BundleChain.prototype.state;
    vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
      return { ...state.call(this), recovery: new Uint8Array(32).fill(3) };
    });
    const asked = vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: true, pk: new Uint8Array(32).fill(3), kid: Kid });
    // the first phone asked its core once whether it makes rotations: only what the join asks counts here
    asked.mockClear();
    vi.spyOn(SyloCrypto.prototype, "membersDigest").mockReturnValue({ ok: true, digest: new Uint8Array(32).fill(1) });
    vi.spyOn(SyloCrypto.prototype, "recoveryStatement").mockReturnValue({ ok: true, statement: Statement });
    const sign = PlatformDevice.prototype.signHead;
    const signed: unknown[] = [];
    vi.spyOn(PlatformDevice.prototype, "signHead").mockImplementation(function (this: PlatformDevice, members) {
      signed.push(members.ext);
      return sign.call(this, members);
    });
    const joined = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [first.device.genesis], words: made.words, wrap: made.wrap, ...(trust === undefined ? {} : { trust }) },
      { now: () => NOW, crypto: async () => first.instance, keys: fakeKeys() },
    );
    return { joined, asked, signed };
  }

  it("signs for its own head with the words' key where the build offers a lock-out: the head names that signer and carries its statement", async () => {
    const { joined, asked, signed } = await join(true);
    expect(joined.ok).toBe(true);
    expect(asked).toHaveBeenCalled();
    expect(signed).toContainEqual(expect.objectContaining({ signers: [Kid], trust: [Statement] }));
  });

  it.each([false, undefined])("adds no statement where it doesn't (trust %s): the head is plain, as it always was", async (trust) => {
    const { joined, asked, signed } = await join(trust);
    expect(joined.ok).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    expect(signed).toHaveLength(1);
    expect(JSON.stringify(signed)).not.toContain("trust");
  });
});

describe("a rotation made on a phone", () => {
  it("asks the biometric key with the prompt, and keeps the new key beside the old one, describing itself, before anything is sent", async () => {
    const p = await phone({ words: "alpha beta" });
    const before = p.keys.blobs.get(p.vault);
    const made = await p.turning.begin({ authority: "biometric", words: "the words" }, "Confirm it's you");
    expect(made).toEqual({ ok: true, head: p.made.head, wrap: WRAP, words: "alpha beta" });
    expect(p.keys.prompts).toEqual(["Confirm it's you"]);
    expect(p.made.begun).toEqual([{ authority: "biometric", words: "the words", wrap: undefined, newWords: undefined }]);
    // both keys are here: the old vault as it was, the new one beside it
    expect(p.vaults()).toEqual([p.vault, `${p.vault}.next`]);
    expect(p.keys.blobs.get(p.vault)).toEqual(before);
    // the new key says whose it is, which head it is for, and that words were made: never the words
    expect(p.next()?.about).toEqual({
      account: encodeBase64url(p.device.account()),
      tag: p.vault.slice("sylo.vault.".length),
      head: encodeBase64url(p.made.head ?? new Uint8Array()),
      wrap: encodeBase64url(WRAP),
      newWords: true,
    });
    expect(p.next()?.text).not.toContain("alpha");
    expect(await p.turning.pending()).toEqual({ head: p.made.head, wrap: WRAP, stage: "made", newWords: true });
    // nothing was written under the device's slot: the new key alone says a rotation is kept
    expect(await p.store.get(RECORD)).toBeUndefined();
    expect((await p.open())?.id).toEqual(p.device.id);
  });

  it("makes no second rotation while a new key is kept: that one is taken up first, never erased for another", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const kept = p.next()?.bytes;
    expect(await p.turning.begin(NEW, "prompt")).toEqual({ ok: false, code: "pending" });
    expect(p.made.begun).toHaveLength(1);
    expect(p.next()?.bytes).toEqual(kept);
  });

  it.each(["cancelled", "invalidated"] as const)("a check that was %s signs nothing, and nothing is kept", async (check) => {
    const p = await phone({ checks: [check] });
    expect(await p.turning.begin(NEW, "prompt")).toEqual({ ok: false, code: check });
    expect(p.made.dropped).toBe(1);
    expect(p.vaults()).toEqual([p.vault]);
    expect(await p.turning.pending()).toBeUndefined();
  });

  it("the words alone sign with no check of the key", async () => {
    const p = await phone({ bySigner: "words" });
    expect((await p.turning.begin({ authority: "words", words: "the words" }, "prompt")).ok).toBe(true);
    expect(p.keys.prompts).toEqual([]);
  });

  it.each(["home_mismatch", "unknown_key", "statement_missing", "key_mismatch"])("the core's %s is passed on, with nothing kept", async (code) => {
    const p = await phone({ refuses: code });
    expect(await p.turning.begin(NEW, "prompt")).toEqual({ ok: false, code });
    expect(p.keys.prompts).toEqual([]);
    expect(p.vaults()).toEqual([p.vault]);
  });
});

describe("once this device's chain holds the head", () => {
  it("the device takes the new key as its own, pins the head, wipes the old key, and opens again under its new id", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const sealed = p.next()?.sealed;
    expect(await p.complete()).toBe(true);
    // one vault, and it is the new key's: the old root key is gone from the phone
    expect(p.vaults()).toEqual([p.vault]);
    expect(p.keys.blobs.get(p.vault)).toEqual(sealed);
    expect(await p.store.get(RECORD)).toBeUndefined();
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(reopened?.id).not.toEqual(p.device.id);
    expect(reopened?.devices().heads()).toEqual([p.device.genesis, p.made.head]);
    expect(await reopened?.rotating()?.pending()).toBeUndefined();
    expect(await reopened?.rotating()?.complete()).toBe(false);
  });

  it("stops before the swap where the store won't take the note that the head was seen: both keys intact, and the next try goes through", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const [old, next] = [p.keys.blobs.get(p.vault), p.next()?.bytes];
    const set = p.store.set.bind(p.store);
    p.store.set = async (key, value) => {
      if (key === RECORD) {
        throw new Error("the store didn't take it");
      }
      await set(key, value);
    };
    expect(await p.complete()).toBe(false);
    expect(p.keys.blobs.get(p.vault)).toEqual(old);
    expect(p.next()?.bytes).toEqual(next);
    expect(p.device.superseded).toBe(false);
    expect((await p.open())?.id).toEqual(p.device.id);
    // the store answers again
    p.store.set = set;
    expect(await p.complete()).toBe(true);
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("swaps nothing where the note it wrote doesn't read back", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const old = p.keys.blobs.get(p.vault);
    const get = p.store.get.bind(p.store);
    p.store.get = async (key) => (key === RECORD ? undefined : get(key));
    // it throws rather than say "nothing done": the note may be down, and whoever asked keeps what they wrote of the rotation
    await expect(p.complete()).rejects.toMatchObject({ name: "DeviceUnavailable", code: "rotation_note_unread" });
    expect(p.keys.blobs.get(p.vault)).toEqual(old);
    expect(p.next()).toBeDefined();
    expect(p.device.superseded).toBe(false);
    // the store reads again: the same rotation goes through, from the note that was down all along
    p.store.get = get;
    expect(await p.complete()).toBe(true);
    expect((await p.open())?.id).toEqual(p.made.id);
  });
});

describe("a stop at each point is taken up from what the phone keeps", () => {
  it("the new key with nothing else (its note lost, or never written): the rotation is still kept, and is resumed from the key's own description", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.delete(RECORD).catch(() => undefined);
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.device.id);
    expect(await reopened?.rotating()?.pending()).toEqual({ head: p.made.head, wrap: WRAP, stage: "made" });
    expect(await reopened?.rotating()?.begin(NEW, "prompt")).toEqual({ ok: false, code: "pending" });
    // the swap waits for this device's own chain to hold the head
    expect(await reopened?.rotating()?.complete()).toBe(false);
    await reopened?.devices().keepHead(p.made.head ?? new Uint8Array());
    expect(await reopened?.rotating()?.complete()).toBe(true);
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("the head seen stored, the swap not begun: the next open takes the new key", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(p.made.head));
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(reopened?.devices().heads().at(-1)).toEqual(p.made.head);
    expect(p.vaults()).toEqual([p.vault]);
    expect(await p.store.get(RECORD)).toBeUndefined();
  });

  it("the new key written over the vault, nothing else done: the next open pins the head once and clears up", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(p.made.head));
    p.keys.blobs.set(p.vault, p.next()?.sealed ?? new Uint8Array());
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(reopened?.devices().heads()).toHaveLength(2);
    expect(p.vaults()).toEqual([p.vault]);
  });

  it("the swap done and only a stale note left: nothing is pending, and nothing is settled twice", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.complete();
    await p.store.set(RECORD, seenStored(p.made.head));
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(reopened?.devices().heads()).toHaveLength(2);
    expect(await reopened?.rotating()?.pending()).toBeUndefined();
  });

  it("a note for another head says nothing of this one", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(Uint8Array.of(1, 2, 3)));
    expect((await p.open())?.id).toEqual(p.device.id);
    expect(await p.turning.pending()).toMatchObject({ stage: "made" });
  });
});

describe("a swap that throws part way", () => {
  it("after the new key's own item went and before the note did: the instance erases nothing from then on, and the device opens on the new key", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const sealed = p.next()?.sealed;
    const remove = p.store.delete.bind(p.store);
    p.store.delete = async (key) => {
      if (key === RECORD) {
        throw new Error("the store didn't delete it");
      }
      await remove(key);
    };
    await expect(p.complete()).rejects.toThrow("the store didn't delete it");
    // the vault holds the new root key, and nothing else does
    expect(p.vaults()).toEqual([p.vault]);
    expect(p.keys.blobs.get(p.vault)).toEqual(sealed);
    expect(p.device.superseded).toBe(true);
    await p.device.forget();
    expect(p.keys.blobs.get(p.vault)).toEqual(sealed);
    p.store.delete = remove;
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("after the vault was written and before the head was pinned: the same, and the next open finishes it", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const sealed = p.next()?.sealed;
    await p.device.devices().keepHead(p.made.head ?? new Uint8Array());
    const set = p.store.set.bind(p.store);
    p.store.set = async (key, value) => {
      if (key === DEVICE_KEY) {
        throw new Error("the store didn't keep the device");
      }
      await set(key, value);
    };
    await expect(p.turning.complete()).rejects.toThrow("the store didn't keep the device");
    expect(p.keys.blobs.get(p.vault)).toEqual(sealed);
    expect(p.device.superseded).toBe(true);
    await p.device.forget();
    expect(p.keys.blobs.get(p.vault)).toEqual(sealed);
    expect(p.next()).toBeDefined();
    p.store.set = set;
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(p.vaults()).toEqual([p.vault]);
  });

  it("is never begun on a chain that doesn't hold the head, whoever asks", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const old = p.keys.blobs.get(p.vault);
    expect(await p.turning.complete()).toBe(false);
    expect(p.keys.blobs.get(p.vault)).toEqual(old);
    expect(p.next()).toBeDefined();
    expect(await p.store.get(RECORD)).toBeUndefined();
  });
});

describe("a swap that died at its write", () => {
  it.each([
    ["gone", undefined],
    ["unreadable", Uint8Array.of(1, 2, 3)],
  ])("the vault %s, with the note that the head was seen stored: the next open takes the new key and opens from it", async (_name, left) => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(p.made.head));
    if (left === undefined) {
      p.keys.blobs.delete(p.vault);
    } else {
      p.keys.blobs.set(p.vault, left);
    }
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.made.id);
    expect(reopened?.devices().heads()).toEqual([p.device.genesis, p.made.head]);
    expect(p.vaults()).toEqual([p.vault]);
  });

  it("the vault gone beside a new key nothing says was stored: the device does not take that key, and it stays where it is", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const next = p.next()?.bytes;
    p.keys.blobs.delete(p.vault);
    // no note: the head may never have been posted, or another head may hold its place. Nothing here has a verified chain to say.
    expect(await p.open()).toBeUndefined();
    expect(p.keys.blobs.has(p.vault)).toBe(false);
    expect(p.next()?.bytes).toEqual(next);
    // nor with a note for another head
    await p.store.set(RECORD, seenStored(Uint8Array.of(4)));
    expect(await p.open()).toBeUndefined();
    expect(p.next()?.bytes).toEqual(next);
  });

  it("the vault gone with no new key is a device that doesn't open, as before", async () => {
    const p = await phone();
    p.keys.blobs.delete(p.vault);
    expect(await p.open()).toBeUndefined();
  });
});

describe("a write the phone's key store stopped in or refused, which leaves what was under the name", () => {
  /** A phone whose key store takes no write under the names `isRefused` says, until `take` is called. */
  function refusing(keys: Awaited<ReturnType<typeof phone>>["keys"], isRefused: (name: string) => boolean): { readonly take: () => void } {
    const { store } = keys;
    keys.store = (name, bytes) => {
      if (isRefused(name)) {
        throw new Error("the disk is full");
      }
      store(name, bytes);
    };
    return {
      take: () => {
        keys.store = store;
      },
    };
  }

  it("the new key's own: nothing is kept or sent, and the phone can still lock out", async () => {
    const p = await phone();
    const { take } = refusing(p.keys, (name) => name.endsWith(".next"));
    await expect(p.turning.begin(NEW, "prompt")).rejects.toThrow("the disk is full");
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.device.id);
    expect(await reopened?.rotating()?.pending()).toBeUndefined();
    take();
    expect(await reopened?.rotating()?.begin(NEW, "prompt")).toMatchObject({ ok: true });
    expect(await reopened?.rotating()?.pending()).toMatchObject({ stage: "made" });
  });

  it("the swap's: both keys stay as they were, and the device opens on the new one once there is room, not before", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const [old, next] = [p.keys.blobs.get(p.vault), p.next()?.bytes];
    const { take } = refusing(p.keys, (name) => name === p.vault);
    await expect(p.complete()).rejects.toThrow("the disk is full");
    await expect(p.open()).rejects.toThrow("the disk is full");
    expect(p.keys.blobs.get(p.vault)).toEqual(old);
    expect(p.next()?.bytes).toEqual(next);
    take();
    expect((await p.open())?.id).toEqual(p.made.id);
    expect(p.vaults()).toEqual([p.vault]);
  });
});

describe("a device that moves between slots with a rotation kept", () => {
  const Aside = "sylo.device.aside";

  it("keeps it wherever it is: the new key is under its keys' tag, not its slot", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.device.keepAt(Aside);
    const aside = await p.open(Aside);
    expect(await aside?.rotating()?.pending()).toMatchObject({ head: p.made.head, stage: "made" });
    await expect(aside?.forget()).rejects.toMatchObject({ code: "rotation_kept" });
    expect(p.vaults()).toHaveLength(2);
    // and back again
    await aside?.keepAt(DEVICE_KEY);
    const back = await p.open();
    await back?.devices().keepHead(p.made.head ?? new Uint8Array());
    expect(await back?.rotating()?.complete()).toBe(true);
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("carries the note that its head was seen stored, so the open in the new slot takes the new key", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(p.made.head));
    await p.device.keepAt(Aside);
    expect((await p.open(Aside))?.id).toEqual(p.made.id);
  });

  it.each([
    ["setting aside", DEVICE_KEY, Aside],
    ["taking up", Aside, DEVICE_KEY],
  ])("a stop at any write of %s leaves a device that opens with its rotation still kept", async (_name, from, to) => {
    for (const stopAt of [1, 2, 3]) {
      const p = await phone();
      await p.turning.begin(NEW, "prompt");
      await p.store.set(RECORD, seenStored(Uint8Array.of(9)));
      const moving = from === DEVICE_KEY ? p.device : await p.device.keepAt(Aside).then(() => p.open(Aside));
      // the store stops taking writes at the nth one of the move: the note's copy, the device in its new slot, the old device's delete
      const { set, delete: remove } = p.store;
      let writes = 0;
      const stop = (): void => {
        writes += 1;
        if (writes >= stopAt) {
          throw new Error("stopped");
        }
      };
      p.store.set = async (key, value) => {
        stop();
        await set.call(p.store, key, value);
      };
      p.store.delete = async (key) => {
        stop();
        await remove.call(p.store, key);
      };
      await expect(moving?.keepAt(to)).rejects.toThrow("stopped");
      p.store.set = set;
      p.store.delete = remove;
      // wherever it stopped, the device opens from one slot or the other, and its rotation is there
      const found = (await p.open(from)) ?? (await p.open(to));
      expect(found?.id).toEqual(p.device.id);
      expect(await found?.rotating()?.pending()).toMatchObject({ head: p.made.head, stage: "made" });
      expect(p.vaults()).toHaveLength(2);
    }
  });

  it("a note left behind in a slot stops no other device taking it", async () => {
    const p = await phone();
    await p.store.set(`${Aside}.rotation`, seenStored(Uint8Array.of(7)));
    await p.device.keepAt(Aside);
    expect((await p.open(Aside))?.id).toEqual(p.device.id);
  });

  it("a kept device that doesn't open is set aside with its note, and still says it keeps a rotation", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    // a note under its slot (here one that says nothing of this head, so the open settles nothing first)
    await p.store.set(RECORD, seenStored(Uint8Array.of(9)));
    const written: string[] = [];
    const set = p.store.set.bind(p.store);
    p.store.set = async (key, value) => {
      written.push(key);
      await set(key, value);
    };
    // the vault key is gone (a restore to another phone): the device no longer opens, and a new one is made in its place
    const alias = [...p.keys.made.keys()].find((name) => name.endsWith(".vault")) ?? "";
    p.keys.remove(alias);
    const fresh = await AppDevice.open(p.store, "staging", { now: () => NOW, crypto: async () => p.instance, keys: p.keys });
    expect(fresh.id).not.toEqual(p.device.id);
    const aside = written.find((key) => key.endsWith(".rotation"));
    expect(aside).toBeDefined();
    expect(await AppDevice.keepsRotation(p.store, (aside ?? "").slice(0, -".rotation".length), p.keys)).toBe(true);
    expect(p.next()).toBeDefined();
  });
});

describe("what never erases the new root key", () => {
  it("the instance that took it: once it has swapped, its forget touches nothing", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.complete();
    expect(p.device.superseded).toBe(true);
    const held = p.keys.blobs.get(p.vault);
    await p.device.forget();
    expect(p.keys.blobs.get(p.vault)).toEqual(held);
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("the instance that took it: a mark never seals its record again, so the vault under its tag stays the new key's", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.complete();
    expect(p.device.superseded).toBe(true);
    const held = p.keys.blobs.get(p.vault);
    await expect(p.device.serverCore().kept?.()).rejects.toMatchObject({ code: "mark:superseded" });
    expect(p.keys.blobs.get(p.vault)).toEqual(held);
    expect((await p.open())?.id).toEqual(p.made.id);
  });

  it("forget, while a new key is kept: its head may be stored, and the key here the only copy", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await expect(p.device.forget()).rejects.toMatchObject({ code: "rotation_kept" });
    expect(p.vaults()).toHaveLength(2);
    expect((await p.open())?.id).toEqual(p.device.id);
  });

  it("abandon, unless this device's verified chain holds another head at the rotation head's place", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    // asked with the chain still ending before the head (a refusal, an error, a lost answer): nothing goes
    await p.turning.abandon();
    expect(await p.turning.pending()).toMatchObject({ head: p.made.head });
    expect(p.vaults()).toHaveLength(2);
    // the chain holds the very head: nothing goes either
    await p.device.devices().keepHead(p.made.head ?? new Uint8Array());
    await p.turning.abandon();
    expect(p.vaults()).toHaveLength(2);
  });

  it("a new key that names another account or key set: never posted, finished, dropped or written over", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const own = p.next();
    const about = new TextEncoder().encode(JSON.stringify({ ...own?.about, account: "someone-else" }));
    const foreign = new Uint8Array(8 + about.length + 3);
    foreign.set(own?.bytes.subarray(0, 4) ?? [], 0);
    new DataView(foreign.buffer).setUint32(4, about.length);
    foreign.set(about, 8);
    p.keys.blobs.set(`${p.vault}.next`, foreign);
    await p.store.set(RECORD, seenStored(p.made.head));
    expect(await p.turning.pending()).toBeUndefined();
    expect(await p.complete()).toBe(false);
    await p.turning.abandon();
    expect(await p.turning.begin(NEW, "prompt")).toEqual({ ok: false, code: "rotation_foreign" });
    expect((await p.open())?.id).toEqual(p.device.id);
    await expect(p.device.forget()).rejects.toMatchObject({ code: "rotation_kept" });
    expect(p.keys.blobs.get(`${p.vault}.next`)).toEqual(foreign);
    expect(p.made.begun).toHaveLength(1);
  });

  it("a new key that doesn't read is not no rotation: nothing is begun or erased over it, and the device still opens", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.store.set(RECORD, seenStored(p.made.head));
    const garbled = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9);
    p.keys.blobs.set(`${p.vault}.next`, garbled);
    await expect(p.turning.pending()).rejects.toMatchObject({ code: "rotation_unread" });
    await expect(p.turning.begin(NEW, "prompt")).rejects.toMatchObject({ code: "rotation_unread" });
    await expect(p.turning.abandon()).rejects.toMatchObject({ code: "rotation_unread" });
    await expect(p.device.forget()).rejects.toMatchObject({ code: "rotation_kept" });
    // it never stops the device opening: it opens as it was, and the device list hears of it from the look that asks
    const reopened = await p.open();
    expect(reopened?.id).toEqual(p.device.id);
    await expect(reopened?.rotating()?.pending()).rejects.toMatchObject({ code: "rotation_unread" });
    expect(p.keys.blobs.get(`${p.vault}.next`)).toEqual(garbled);
  });

  it("a key store that can't be read is not no rotation either", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const kept = p.next()?.bytes;
    const load = p.keys.load.bind(p.keys);
    p.keys.load = (name) => {
      if (name.endsWith(".next")) {
        throw new Error("the keychain didn't answer");
      }
      return load(name);
    };
    await expect(p.turning.pending()).rejects.toThrow();
    await expect(p.turning.begin(NEW, "prompt")).rejects.toThrow();
    await expect(p.device.forget()).rejects.toThrow();
    p.keys.load = load;
    expect(p.next()?.bytes).toEqual(kept);
  });

  it("a device on its own chain is neither locked out nor kept by a rotation", async () => {
    const p = await phone();
    expect(p.device.devices().lockedOut?.()).toBe(false);
    expect(p.device.devices().keptByRotation?.()).toBe(false);
  });
});

describe("the three things that do", () => {
  it("another head at the rotation head's place in this device's verified chain: the new key goes, and another rotation can be made", async () => {
    const p = await phone();
    const other = p.nextHead();
    const before = p.keys.blobs.get(p.vault);
    await p.turning.begin(NEW, "prompt");
    await p.device.devices().keepHead(other);
    await p.turning.abandon();
    expect(p.vaults()).toEqual([p.vault]);
    expect(p.keys.blobs.get(p.vault)).toEqual(before);
    expect(await p.turning.pending()).toBeUndefined();
    expect((await p.open())?.id).toEqual(p.device.id);
  });

  it("the swap, once the vault reads back as the new key (above)", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.complete();
    expect(p.next()).toBeUndefined();
  });

  it("the account deleted: everything kept of the rotation goes, readable or not", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    await p.device.forget({ rotation: "abandon" });
    expect(p.vaults()).toEqual([]);
    const garbled = await phone();
    await garbled.turning.begin(NEW, "prompt");
    garbled.keys.blobs.set(`${garbled.vault}.next`, Uint8Array.of(1, 2, 3));
    await garbled.device.forget({ rotation: "abandon" });
    expect(garbled.vaults()).toEqual([]);
  });
});

describe("leaving a server anyway, after its leave stopped on a rotation this phone hadn't seen through", () => {
  /** The aliases of the keys the platform still holds, of those `keys` made. */
  const held = (keys: ReturnType<typeof fakeKeys>, aliases: readonly string[]) => aliases.filter((alias) => keys.publicKey(alias) !== undefined);

  it("forgets the device that opens with the rotation it keeps: the new key, the vault, its keys and its record", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const aliases = [...p.keys.made.keys()];
    await expect(p.device.forget()).rejects.toMatchObject({ code: "rotation_kept" });
    await p.device.forget({ rotation: "left_server" });
    expect(p.next()).toBeUndefined();
    expect(p.vaults()).toEqual([]);
    expect(held(p.keys, aliases)).toEqual([]);
    expect(await p.store.get(DEVICE_KEY)).toBeUndefined();
    expect(await p.store.get(RECORD)).toBeUndefined();
  });

  it("erases a device that doesn't open by the tag its record names, its keys before the record", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const aliases = [...p.keys.made.keys()];
    p.keys.blobs.delete(p.vault);
    expect(await p.open()).toBeUndefined();
    const at: { keys: string[]; record: string | undefined }[] = [];
    const remove = p.store.delete.bind(p.store);
    vi.spyOn(p.store, "delete").mockImplementation(async (name: string) => {
      if (name === DEVICE_KEY) {
        at.push({ keys: held(p.keys, aliases), record: p.next()?.text });
      }
      return remove(name);
    });
    await AppDevice.forgetUnopened(p.store, DEVICE_KEY, p.keys);
    expect(at).toEqual([{ keys: [], record: undefined }]);
    expect(p.vaults()).toEqual([]);
    expect(await p.store.get(DEVICE_KEY)).toBeUndefined();
    expect(await p.store.get(RECORD)).toBeUndefined();
  });

  it("a stop between the keys and the record leaves the record, which the next try erases", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const aliases = [...p.keys.made.keys()];
    p.keys.blobs.delete(p.vault);
    const remove = p.store.delete.bind(p.store);
    const stop = vi.spyOn(p.store, "delete").mockImplementation(async (name: string) => {
      if (name === DEVICE_KEY) {
        throw new Error("the store stopped");
      }
      return remove(name);
    });
    await expect(AppDevice.forgetUnopened(p.store, DEVICE_KEY, p.keys)).rejects.toThrow();
    expect(held(p.keys, aliases)).toEqual([]);
    expect(await p.store.get(DEVICE_KEY)).toBeDefined();
    stop.mockRestore();
    await AppDevice.forgetUnopened(p.store, DEVICE_KEY, p.keys);
    expect(await p.store.get(DEVICE_KEY)).toBeUndefined();
  });

  it("erases a record that doesn't read, whose keys no tag names: they stay where the platform keeps them", async () => {
    const p = await phone();
    const aliases = [...p.keys.made.keys()];
    await p.store.set(DEVICE_KEY, "not a device's record");
    await AppDevice.forgetUnopened(p.store, DEVICE_KEY, p.keys);
    expect(await p.store.get(DEVICE_KEY)).toBeUndefined();
    expect(held(p.keys, aliases)).toEqual(aliases);
  });

  it("touches no other namespace's device: another tag's keys, vault and record stay, and it still opens", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    const other = memoryStore();
    const before = new Set(p.keys.made.keys());
    const cloud = await AppDevice.open(other, "staging", { now: () => NOW, crypto: async () => p.instance, keys: p.keys });
    const theirs = [...p.keys.made.keys()].filter((alias) => !before.has(alias));
    await p.device.forget({ rotation: "left_server" });
    p.keys.blobs.delete(p.vault);
    await AppDevice.forgetUnopened(p.store, DEVICE_KEY, p.keys);
    expect(held(p.keys, theirs)).toEqual(theirs);
    expect((await AppDevice.reopen(other, "staging", { now: () => NOW, crypto: async () => p.instance, keys: p.keys }))?.id).toEqual(cloud.id);
  });
});

describe("what leaving anyway would put at stake, read without opening the device", () => {
  /** The kept new key's item again, its description changed by `edit`, the sealed key after it as it was. */
  const rewritten = (p: Awaited<ReturnType<typeof phone>>, edit: (about: Record<string, unknown>) => Record<string, unknown>) => {
    const own = p.next();
    if (own === undefined) {
      throw new Error("no new key kept");
    }
    const about = new TextEncoder().encode(JSON.stringify(edit(own.about)));
    const bytes = new Uint8Array(8 + about.length + own.sealed.length);
    bytes.set(own.bytes.subarray(0, 4), 0);
    new DataView(bytes.buffer).setUint32(4, about.length);
    bytes.set(about, 8);
    bytes.set(own.sealed, 8 + about.length);
    p.keys.blobs.set(`${p.vault}.next`, bytes);
  };

  it("is none where no rotation is kept", async () => {
    const p = await phone();
    expect(await AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).toBe("none");
  });

  it("is the words the person typed where the kept rotation wrote its wrap with them", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    expect(p.next()?.about.newWords).toBeUndefined();
    expect(await AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).toBe("typed");
  });

  it("is new words never shown where the kept rotation made them", async () => {
    const p = await phone({ words: "new words the core made" });
    await p.turning.begin(NEW, "prompt");
    expect(await AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).toBe("new_words");
  });

  it("is no wrap where the kept rotation wrote none", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    rewritten(p, ({ wrap: _wrap, ...about }) => about);
    expect(await AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).toBe("no_wrap");
  });

  it("throws where the store won't be read, so the caller says the worst, never none", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    vi.spyOn(p.store, "get").mockRejectedValue(new Error("the store won't be read now"));
    await expect(AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).rejects.toThrow();
  });

  it("is unknown where the kept key doesn't read, or the key store won't read now: the worst is said", async () => {
    const p = await phone();
    await p.turning.begin(NEW, "prompt");
    p.keys.blobs.set(`${p.vault}.next`, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9));
    expect(await AppDevice.rotationStake(p.store, DEVICE_KEY, p.keys)).toBe("unknown");
    const locked = await phone();
    await locked.turning.begin(NEW, "prompt");
    vi.spyOn(locked.keys, "load").mockImplementation(() => {
      throw new Error("the keychain is locked");
    });
    expect(await AppDevice.rotationStake(locked.store, DEVICE_KEY, locked.keys)).toBe("unknown");
  });
});
