// The real Locked world on the real crypto core against a stand-in for your Sylo's side: set-up, an upload that is sealed before it leaves, its bytes opened on the device, a move out
// that releases the keys of the subtree, and the secret zeroed at relock. The stand-in keeps what the object would keep: outer forms only, never a key.
import { type ProvenActivation, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedItem, LockInfo } from "@sylo/protocol/client/drive-locked";
import { describe, expect, it } from "vitest";
import type { ChatStore, FilesEvent } from "@/core/chat/store";
import type { LockWhy } from "@/core/device/app-device";
import { appLog } from "@/core/diagnostics/app-log";
import type { HeldLock, LockDevice } from "./lock-device";
import { type LockHost, RealLockedWorld } from "./real-world";

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const account = new Uint8Array(32).fill(9);
const MARKER = "passport number 123456789 ".repeat(40);

const activationPk = (() => {
  const made = crypto.lockMake();
  if (!made.ok) throw new Error("no key");
  return made.lp;
})();

type Sent = { type: string; [key: string]: unknown };

function rig(
  options: {
    check?: boolean;
    host?: Partial<LockHost>;
    refuseSetup?: boolean;
    refuseOpen?: boolean;
    cancel?: boolean;
    /** A signature refused with this reason (the person's check failed, the keys stopped opening): not a cancel. */
    refuse?: string;
    /** Why this phone has no check (spec 2.3.9); it then has none. */
    why?: LockWhy;
    shared?: boolean;
    existing?: boolean;
    /** A copy of the lock this device kept before it was told it can't sign for Locked. */
    keptCopy?: boolean;
    lagReads?: number;
    /** The first read is answered from what the server held when it was asked, but only once `release()` is called. */
    holdFirstRead?: boolean;
    /** An opening signed on a proven connection: the activation the device named, which its releases are sealed to (crypto objects spec, rule 369). */
    proven?: ProvenActivation;
  } = {},
) {
  const heard = new Set<(event: FilesEvent) => void>();
  const emit = (event: FilesEvent) => {
    for (const listener of [...heard]) listener(event);
  };
  const sent: Sent[] = [];
  const lists = { asked: 0 };
  const made = options.existing ? crypto.lockMake() : undefined;
  let info: LockInfo | undefined =
    made?.ok === true
      ? { lock: encodeBase64url(made.lock), kid: encodeBase64url(made.kid), lp: encodeBase64url(made.lp), made: "2026-11-12T10:00:00.000Z" }
      : undefined;
  const items = new Map<string, LockedItem>();
  const streams = new Map<string, Uint8Array>();
  const open = new Map<string, { size: number; first?: Sent; parts: string[] }>();
  const done = (opId: string, id?: string) => emit({ kind: "files_result", opId, outcome: "done", ...(id === undefined ? {} : { id }) });
  let lag = 0;
  let release = () => {};
  const page = (requestId: string) => {
    const shown = lag > 0 ? undefined : info;
    if (lag > 0) lag -= 1;
    const rows = [...items.values()];
    const send = () =>
      emit({
        kind: "locked_page",
        requestId,
        outcome: "answered",
        page: { type: "locked_page", requestId, ...(shown === undefined ? {} : { info: shown }), items: rows },
      });
    if (options.holdFirstRead && lists.asked === 1) release = send;
    else send();
  };
  const chat = {
    takesLocked: true,
    takesLockedPassword: true,
    takesFiles: true,
    onFiles: (listener: (event: FilesEvent) => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    abandonFiles: () => undefined,
    locked: {
      list: (requestId: string) => {
        lists.asked += 1;
        page(requestId);
      },
      setUp: (opId: string, lock: string, kid: string, lp: string) => {
        sent.push({ type: "lock_setup", lock, kid, lp });
        if (options.refuseSetup) return emit({ kind: "files_result", opId, outcome: "refused", code: "unavailable" });
        info = { lock, kid, lp, made: "2026-11-12T10:00:00.000Z" };
        lag = options.lagReads ?? 0;
        done(opId);
      },
      update: (opId: string, id: string, sealed: string) => {
        sent.push({ type: "locked_update", id, sealed });
        const row = items.get(id);
        if (row) items.set(id, { ...row, sealed, version: row.version + 1 });
        done(opId);
      },
      make: (opId: string, made: { id: string; wrap: string; sealed: string; lockPut: string }) => {
        sent.push({ type: "locked_make", ...made });
        items.set(made.id, {
          id: made.id,
          lock: info?.lock ?? "",
          kid: info?.kid ?? "",
          wrap: made.wrap,
          sealed: made.sealed,
          size: 0,
          version: 1,
          at: "2026-11-12T10:00:00.000Z",
        });
        done(opId, made.id);
      },
      abandon: () => undefined,
      open: (request: string, statement: string, releases: { item: string; sealed: string }[]) => {
        sent.push({ type: "lock_open", request, statement, releases });
        if (options.refuseOpen) return emit({ kind: "files_result", opId: request, outcome: "refused", code: "busy" });
        done(request);
      },
      decline: (request: string) => {
        sent.push({ type: "lock_open_declined", request });
      },
      deleteAll: (opId: string) => {
        info = undefined;
        items.clear();
        done(opId);
      },
    },
    putFile: (opId: string, part: number, parts: number, data: string, first?: Sent) => {
      const one = open.get(opId) ?? { size: 0, parts: [] };
      if (first) one.first = first;
      one.parts.push(data);
      open.set(opId, one);
      if (part !== parts) return;
      const locked = one.first?.locked as { id: string; wrap: string; sealed: string } | undefined;
      const stream = Uint8Array.from(one.parts.flatMap((text) => [...(decodeBase64url(text) ?? [])]));
      sent.push({ type: "file_put", first: one.first, stream });
      if (locked) {
        streams.set(locked.id, stream);
        items.set(locked.id, {
          id: locked.id,
          lock: info?.lock ?? "",
          kid: info?.kid ?? "",
          wrap: locked.wrap,
          sealed: locked.sealed,
          size: stream.length,
          version: 1,
          at: "2026-11-12T10:00:00.000Z",
        });
      }
      done(opId, locked?.id);
    },
    readFile: (requestId: string, id: string) => {
      const bytes = streams.get(id);
      emit(bytes ? { kind: "file_body", requestId, outcome: "answered", id, bytes } : { kind: "file_body", requestId, outcome: "refused", code: "not_found" });
    },
    moveItems: (opId: string, ids: string[], to: string | undefined, lock: { opens?: { releases: { item: string }[] } }) => {
      sent.push({ type: "items_move", ids, to, ...lock });
      for (const id of ids) items.delete(id);
      done(opId);
    },
    deleteItems: (opId: string, ids: string[]) => {
      sent.push({ type: "items_delete", ids });
      for (const id of ids) items.delete(id);
      done(opId);
    },
  } as unknown as ChatStore;
  let kept: HeldLock | undefined = options.keptCopy && made?.ok === true ? { lock: made.lock.slice(), kid: made.kid.slice(), ls: made.ls.slice() } : undefined;
  const handed: HeldLock[] = [];
  const puts: string[][] = [];
  const named: { lock: Uint8Array; kid: Uint8Array }[] = [];
  // every platform prompt this device would show: its unseal and its statement each ask, unless an answer shares one check between them
  const prompts = { asked: 0, ended: 0 };
  const refusal = () => (options.cancel ? "cancelled" : options.refuse);
  const signedOpen = async (input: { items: readonly string[]; work: string }) => {
    const reason = refusal();
    return reason !== undefined
      ? { ok: false as const, reason }
      : {
          ok: true as const,
          statement: new TextEncoder().encode(`open:${input.work}:${input.items.join(",")}`),
          activation: activationPk,
          ...(options.proven === undefined ? {} : { proven: options.proven }),
        };
  };
  const device: LockDevice = {
    hasCheck: () => (options.why === undefined ? (options.check ?? true) : false),
    checkWhy: () => options.why,
    checkName: () => "your fingerprint or screen lock",
    ...(options.shared
      ? {
          answering: () => ({
            unseal: async (...args: Parameters<LockDevice["unseal"]>) => device.unseal(...args),
            signOpen: signedOpen,
            end: () => {
              prompts.ended += 1;
            },
          }),
        }
      : {}),
    unseal: async () => {
      prompts.asked += 1;
      if (options.cancel) return { result: "cancelled" };
      if (!kept) return { result: "none" };
      const held = { lock: kept.lock.slice(), kid: kept.kid.slice(), ls: kept.ls.slice() };
      handed.push(held);
      return { result: "passed", held };
    },
    keep: async (held) => {
      kept = { lock: held.lock.slice(), kid: held.kid.slice(), ls: held.ls.slice() };
      return true;
    },
    forget: async () => {
      kept = undefined;
    },
    signOpen: async (input) => {
      prompts.asked += 1;
      return signedOpen(input);
    },
    signPut: async (input) => {
      const reason = refusal();
      if (reason !== undefined) return { ok: false, reason };
      puts.push([...input.items]);
      named.push({ lock: input.lock.slice(), kid: input.kid.slice() });
      return { ok: true, statement: new TextEncoder().encode(`put:${input.items.join(",")}`) };
    },
  };
  const world = new RealLockedWorld(chat, {
    crypto,
    account,
    platform: "phone",
    device,
    workerPk: undefined,
    now: () => 1_000_000,
    statementId: (statement) => Uint8Array.from(Array.from({ length: 32 }, (_, at) => statement[at % statement.length] ?? 0)),
    ...options.host,
  });
  const writeLock = () => {
    const one = crypto.lockMake();
    if (one.ok) info = { lock: encodeBase64url(one.lock), kid: encodeBase64url(one.kid), lp: encodeBase64url(one.lp), made: "2026-11-12T10:00:00.000Z" };
  };
  return { world, writeLock, release: () => release(), lists, sent, items, handed, puts, named, device, prompts, kept: () => kept };
}

const file = (name: string, text: string) => {
  const bytes = new TextEncoder().encode(text);
  return { name, size: bytes.length, read: async () => bytes.slice() };
};

describe("real Locked world", () => {
  it("is not loaded until the lock's record is read, so a first tap after a reload is never told it is not set up", async () => {
    const { world } = rig();
    expect(world.isSetUp()).toBe(false);
    expect(world.loaded()).toBe(false);
    await world.refresh();
    expect(world.loaded()).toBe(true);
  });

  it("reads one at a time: calls made while a read is in flight are that read, and send one locked_list", async () => {
    const { world, lists } = rig();
    await Promise.all([world.refresh(), world.refresh(), world.refresh()]);
    // the one in flight and the one that waited behind it for every caller that asked meanwhile
    expect(lists.asked).toBe(2);
    expect(world.loaded()).toBe(true);
    await world.refresh();
    expect(lists.asked).toBe(3);
  });

  it("a refresh asked after a write gets a read that starts after the write, not the one already in flight", async () => {
    const { world, writeLock, release, lists } = rig({ holdFirstRead: true });
    const early = world.refresh();
    expect(lists.asked).toBe(1);
    writeLock();
    const late = world.refresh();
    expect(world.refresh()).toBe(late);
    release();
    await early;
    await late;
    expect(lists.asked).toBe(2);
    expect(world.isSetUp()).toBe(true);
  });

  it("reads the lock again when the first read after set-up still shows the old record, so Drive's card does not stay at set-up", async () => {
    const { world } = rig({ lagReads: 2 });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    expect(world.isSetUp()).toBe(true);
  });

  it("sets up with a check, seals an upload before it leaves, opens its bytes on the device and zeroes the secret at relock", async () => {
    const { world, sent, puts, handed } = rig();
    await world.refresh();
    expect(world.isSetUp()).toBe(false);
    expect((await world.setUp()).ok).toBe(true);
    expect(sent[0]).toMatchObject({ type: "lock_setup" });
    expect(world.isSetUp()).toBe(true);
    expect(await world.check("Open")).toBe("passed");

    expect((await world.addFiles([file("passport.txt", MARKER)], null)).ok).toBe(true);
    const put = sent.find((one) => one.type === "file_put") as unknown as {
      first: { locked: { id: string; lockPut: string }; name: string };
      stream: Uint8Array;
    };
    expect(put.first.name).toBe("Locked");
    expect(puts).toEqual([[put.first.locked.id]]);
    expect(new TextDecoder("latin1").decode(put.stream)).not.toContain("passport number");
    expect(JSON.stringify(sent)).not.toContain("passport.txt");

    const entries = await world.entries();
    expect(entries.map((entry) => entry.name)).toEqual(["passport.txt"]);
    const opened = await world.openFile?.(put.first.locked.id);
    expect(opened && new TextDecoder().decode(opened.bytes)).toBe(MARKER);

    world.drop();
    expect(handed.at(-1)?.ls.every((byte) => byte === 0)).toBe(true);
    expect(await world.entries()).toEqual([]);
    expect(await world.openFile?.(put.first.locked.id)).toBeUndefined();
  });

  it("reads again and tells its screens each time the key page changes, so the Drive's card is drawn from what Locked is now", async () => {
    let change: () => void = () => undefined;
    const { world } = rig({ host: { onKeyPageChange: (listener) => ((change = listener), () => undefined) } });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    let told = 0;
    world.onChange(() => {
      told += 1;
    });
    change();
    await world.refresh();
    expect(told).toBeGreaterThan(0);
    expect(world.isSetUp()).toBe(true);
  });

  it("asks one check for a batch of files: one statement names every file, each upload carries it with the list, and a lone file names itself", async () => {
    const { world, sent, puts } = rig();
    await world.refresh();
    await world.setUp();
    await world.check("Open");
    expect((await world.addFiles([file("a.txt", "one"), file("b.txt", "two"), file("c.txt", "three")], null)).ok).toBe(true);
    const uploads = sent.filter((one) => one.type === "file_put") as unknown as { first: { locked: { id: string; lockPut: string; batch?: string[] } } }[];
    expect(uploads).toHaveLength(3);
    // one check, one statement, naming all three ids
    expect(puts).toHaveLength(1);
    const ids = uploads.map((one) => one.first.locked.id);
    expect(puts[0]).toEqual(ids);
    expect(new Set(uploads.map((one) => one.first.locked.lockPut)).size).toBe(1);
    for (const one of uploads) expect(one.first.locked.batch).toEqual(ids);
    // a single file is its own statement with no list
    expect((await world.addFiles([file("d.txt", "four")], null)).ok).toBe(true);
    expect(puts).toHaveLength(2);
    const last = sent.filter((one) => one.type === "file_put").at(-1) as unknown as { first: { locked: { id: string; batch?: string[] } } };
    expect(puts[1]).toEqual([last.first.locked.id]);
    expect(last.first.locked.batch).toBeUndefined();
  });

  it("turns a file that is too big away before any check is asked, so a batch is never half put in", async () => {
    const { world, sent, puts } = rig();
    await world.refresh();
    await world.setUp();
    await world.check("Open");
    const big = { name: "big.bin", size: 11 * 1024 * 1024, read: async () => new Uint8Array(1) };
    expect((await world.addFiles([file("a.txt", "one"), big], null)).ok).toBe(false);
    expect(puts).toEqual([]);
    expect(sent.some((one) => one.type === "file_put")).toBe(false);
  });

  it("makes a folder with a statement naming it, renames inside Locked, and moves out the subtree with a release for each item", async () => {
    const { world, sent } = rig();
    await world.refresh();
    await world.setUp();
    await world.check("Open");
    const made = await world.makeFolder("Taxes", null);
    expect(made.ok && made.id).toBeTruthy();
    const folder = made.ok ? (made.id as string) : "";
    expect((await world.addFiles([file("t4.txt", "t4")], folder)).ok).toBe(true);
    expect((await world.rename(folder, "Taxes 2025")).ok).toBe(true);
    expect((await world.entries()).map((entry) => entry.name).sort()).toEqual(["Taxes 2025", "t4.txt"]);
    expect((await world.rename(folder, "a/b")).ok).toBe(false);
    expect((await world.moveInside(folder, folder)).ok).toBe(false);

    expect((await world.moveOut([folder], null)).ok).toBe(true);
    const move = sent.find((one) => one.type === "items_move") as unknown as { opens: { statement: string; releases: { item: string }[] } };
    expect(move.opens.releases).toHaveLength(2);
    expect(new Set(move.opens.releases.map((release) => release.item)).size).toBe(2);
    expect(JSON.stringify(sent)).not.toContain("Taxes");
  });

  it("seals each release of an opening signed on a proven connection to that activation, never to a key, and to the key where none was proven", async () => {
    const seals: { readonly proven: boolean; readonly key: boolean }[] = [];
    // the core's seal, recorded: a proven activation is the device's own handle, which this stand-in only names
    const sealing = new Proxy(crypto, {
      get(target, name) {
        if (name === "lockReleaseSeal") {
          return (input: Parameters<SyloCrypto["lockReleaseSeal"]>[0]) => {
            seals.push({ proven: input.proven !== undefined, key: input.activationPk !== undefined });
            return input.proven === undefined ? target.lockReleaseSeal(input) : { ok: true, sealed: new Uint8Array([7]) };
          };
        }
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const moveOut = async (proven: ProvenActivation | undefined) => {
      const { world } = rig({ host: { crypto: sealing }, ...(proven === undefined ? {} : { proven }) });
      await world.refresh();
      await world.setUp();
      await world.check("Open");
      const made = await world.makeFolder("Taxes", null);
      const folder = made.ok ? (made.id as string) : "";
      expect((await world.moveOut([folder], null)).ok).toBe(true);
    };
    await moveOut({ proven: true } as unknown as ProvenActivation);
    expect(seals).toEqual([{ proven: true, key: false }]);
    seals.length = 0;
    await moveOut(undefined);
    expect(seals).toEqual([{ proven: false, key: true }]);
  });

  it("sends nothing for what needs Locked open while it is closed, and refuses a file too big", async () => {
    const { world, sent, puts } = rig();
    await world.refresh();
    await world.setUp();
    sent.length = 0;
    expect((await world.moveOut(["fAAAAAAAAAAAAAAAAAAAAA"], null)).ok).toBe(false);
    expect((await world.makeFolder("x", null)).ok).toBe(false);
    expect(sent).toEqual([]);
    const big = { name: "big.bin", size: 11 * 1024 * 1024, read: async () => new Uint8Array(1) };
    expect((await world.addFiles([big], null)).ok).toBe(false);
    expect(puts).toEqual([]);
  });

  describe("writes into Locked need only the statement, not an open Locked (spec 2.3.9)", () => {
    it("an upload with Locked closed (the system picker relocked it) asks exactly one signature and no custody check, and the files go", async () => {
      const { world, sent, puts, named, prompts, items, handed } = rig({ existing: true });
      await world.refresh();
      prompts.asked = 0;
      const answer = await world.addFiles([file("a.txt", "one")], null);
      expect(answer.ok).toBe(true);
      expect(puts).toHaveLength(1);
      expect(prompts.asked).toBe(0);
      expect(handed).toHaveLength(0);
      expect(sent.filter((one) => one.type === "file_put")).toHaveLength(1);
      expect(items.size).toBe(1);
      // the statement names the lock from lock-info, which a closed Locked still has
      expect(named[0]?.lock).toHaveLength(16);
      expect(named[0]?.kid).toHaveLength(16);
    });

    it("a move in with Locked closed asks one signature and no custody check, and the move goes with its statement", async () => {
      const { world, sent, puts, prompts, handed } = rig({ existing: true });
      await world.refresh();
      prompts.asked = 0;
      const ids = ["fAAAAAAAAAAAAAAAAAAAAA"];
      expect((await world.moveIn(ids, null)).ok).toBe(true);
      expect(puts).toEqual([ids]);
      expect(prompts.asked).toBe(0);
      expect(handed).toHaveLength(0);
      expect(sent.find((one) => one.type === "items_move")).toMatchObject({ ids, locked: true });
    });

    it("a move in to a folder inside Locked still opens it first, as only an open Locked can name that folder", async () => {
      const { world, prompts } = rig({ existing: true });
      await world.refresh();
      prompts.asked = 0;
      await world.moveIn(["fAAAAAAAAAAAAAAAAAAAAA"], "dBBBBBBBBBBBBBBBBBBBBB");
      expect(prompts.asked).toBe(1);
    });
  });

  describe("every reason a write was not signed reaches the screen in its own words and the log (spec 2.3.9)", () => {
    const lines = () => appLog.getSnapshot().filter((entry) => entry.event === "locked.sign");

    it("a check that failed says so, never that Locked stayed closed, and logs the op and the reason with no content", async () => {
      const { world, sent } = rig({ existing: true, refuse: "failed" });
      await world.refresh();
      sent.length = 0;
      const before = lines().length;
      const answers = [await world.addFiles([file("secret-name.txt", "x")], null), await world.moveIn(["fAAAAAAAAAAAAAAAAAAAAA"], null)];
      for (const answer of answers) {
        expect(answer).toEqual({ ok: false, words: "Your fingerprint or screen lock didn’t go through. Try again.", retry: true });
      }
      expect(sent).toEqual([]);
      const added = lines().slice(0, lines().length - before);
      expect(added.map((entry) => entry.fields)).toEqual([
        { op: "put", reason: "failed" },
        { op: "put", reason: "failed" },
      ]);
      expect(JSON.stringify(added)).not.toContain("secret-name");
    });

    it("each reason has its own words: invalidated, unavailable and a core's code, none of them the closed words", async () => {
      const said: Record<string, string> = {};
      for (const reason of ["invalidated", "unavailable", "lock_expired"]) {
        const { world } = rig({ existing: true, refuse: reason });
        await world.refresh();
        const answer = await world.moveIn(["fAAAAAAAAAAAAAAAAAAAAA"], null);
        said[reason] = answer.ok ? "" : answer.words;
      }
      expect(said).toEqual({
        invalidated: "This phone joined before it had a screen lock, so Locked can’t use it. Sign this phone in again to use Locked here.",
        unavailable: "Couldn’t ask for your fingerprint or screen lock. Try again.",
        lock_expired: "Couldn’t do that. Try again.",
      });
    });

    it("a cancel shows nothing: empty words, no closed words", async () => {
      const { world } = rig({ existing: true, cancel: true });
      await world.refresh();
      expect(await world.addFiles([file("a.txt", "one")], null)).toEqual({ ok: false, words: "", retry: true });
    });

    it("an opening or a password change that was refused says its reason too", async () => {
      const { world } = rig({ existing: true, keptCopy: true, refuse: "failed" });
      await world.refresh();
      expect(await world.check("Open")).toBe("passed");
      const out = await world.moveOut(["fAAAAAAAAAAAAAAAAAAAAA"], null);
      expect(out).toMatchObject({ ok: false, words: "Your fingerprint or screen lock didn’t go through. Try again." });
    });
  });

  describe("a phone that can't sign for Locked (spec 2.3.9)", () => {
    it("has no check, offers no set-up and refuses every write with the reason's words, one path left", async () => {
      const { world, sent } = rig({ why: "no_hardware" });
      await world.refresh();
      expect(world.checkWhy()).toBe("no_hardware");
      expect(world.canSetUp()).toBe(false);
      expect(world.canWrite()).toBe(false);
      const words = "This phone can’t keep Locked’s keys in secure hardware. Set up Locked on your phone or computer.";
      expect(await world.setUp()).toEqual({ ok: false, words });
      expect(await world.addFiles([file("a.txt", "one")], null)).toEqual({ ok: false, words });
      expect(await world.moveIn(["fAAAAAAAAAAAAAAAAAAAAA"], null)).toEqual({ ok: false, words });
      expect(sent).toEqual([]);
    });

    it("says its words for each reason, and a phone with a check says none", async () => {
      for (const [why, words] of [
        ["no_lock", "Locked needs a screen lock on this phone. Add one in Settings, then come back."],
        ["keys_moving", "This phone’s keys are still being set up. Try again in a minute."],
        ["asks_nobody", "This phone joined before it had a screen lock, so Locked can’t use it. Sign this phone in again to use Locked here."],
      ] as const) {
        const { world } = rig({ why });
        await world.refresh();
        expect(await world.setUp()).toEqual({ ok: false, words });
      }
      const fine = rig();
      await fine.world.refresh();
      expect(fine.world.checkWhy()).toBeUndefined();
      expect(fine.world.canSetUp()).toBe(true);
    });

    it("forgets a copy of the lock it kept before it was told, when the world first loads, and keeps what a phone with moving keys has", async () => {
      const soft = rig({ existing: true, keptCopy: true, why: "no_hardware" });
      expect(soft.kept()).toBeDefined();
      await soft.world.refresh();
      expect(soft.kept()).toBeUndefined();
      const moving = rig({ existing: true, keptCopy: true, why: "keys_moving" });
      await moving.world.refresh();
      expect(moving.kept()).toBeDefined();
      const fine = rig({ existing: true, keptCopy: true });
      await fine.world.refresh();
      expect(fine.kept()).toBeDefined();
    });
  });

  it("gives a second device its own copy from the vault item, behind its own check, and a device with no vault item stays closed", async () => {
    let inVault: HeldLock | undefined;
    const vault: Partial<LockHost> = {
      keepInVault: async (held) => {
        inVault = { lock: held.lock.slice(), kid: held.kid.slice(), ls: held.ls.slice() };
        return true;
      },
      readFromVault: async () => inVault && { lock: inVault.lock.slice(), kid: inVault.kid.slice(), ls: inVault.ls.slice() },
      forgetInVault: async () => {
        inVault = undefined;
      },
    };
    const { world, device, kept } = rig({ host: vault });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    expect(inVault).toBeDefined();
    // the second device: set up elsewhere, no copy here
    await device.forget();
    expect(kept()).toBeUndefined();
    expect(await world.check("Open")).toBe("passed");
    expect(kept()?.ls).toEqual(inVault?.ls);
    const mine = inVault;
    // another lock in the vault is not this lock's: nothing opens
    await device.forget();
    const other = crypto.lockMake();
    if (!other.ok) throw new Error("no key");
    inVault = { lock: other.lock, kid: other.kid, ls: other.ls };
    world.drop();
    expect(await world.check("Open")).toBe("missing");
    expect(kept()).toBeUndefined();
    // deleting Locked removes the vault item with the copy
    inVault = mine;
    await world.refresh();
    expect((await world.deleteAll()).ok).toBe(true);
    expect(inVault).toBeUndefined();
  });

  it("takes the vault item back out when the set-up the server refused", async () => {
    let inVault: HeldLock | undefined;
    const { world, kept } = rig({
      refuseSetup: true,
      host: {
        keepInVault: async (held) => {
          inVault = { lock: held.lock.slice(), kid: held.kid.slice(), ls: held.ls.slice() };
          return true;
        },
        forgetInVault: async () => {
          inVault = undefined;
        },
      },
    });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(false);
    expect(inVault).toBeUndefined();
    expect(kept()).toBeUndefined();
  });

  it("never sets an existing lock up again: it touches neither this device's copy nor the vault's item, and says why", async () => {
    let inVault: HeldLock | undefined;
    const forgot: unknown[] = [];
    const { world, sent, kept } = rig({
      host: {
        keepInVault: async (held) => {
          inVault = { lock: held.lock.slice(), kid: held.kid.slice(), ls: held.ls.slice() };
          return true;
        },
        forgetInVault: async (only) => {
          forgot.push(only);
          inVault = undefined;
        },
      },
    });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    const copy = kept()?.ls.slice();
    const item = inVault?.ls.slice();
    sent.length = 0;
    // a stale screen that still offered set-up: the answer is the words, and nothing of the lock moves
    const again = await world.setUp();
    expect(again).toEqual({ ok: false, words: expect.stringContaining("already set up") });
    expect(sent).toEqual([]);
    expect(forgot).toEqual([]);
    expect(kept()?.ls).toEqual(copy);
    expect(inVault?.ls).toEqual(item);
  });

  it("reads the lock's record itself before it sets up: a phone that has not read it yet is refused for an existing lock, with nothing touched", async () => {
    const { world, sent, kept } = rig({ existing: true });
    expect(world.loaded()).toBe(false);
    const answer = await world.setUp();
    expect(answer).toEqual({ ok: false, words: expect.stringContaining("already set up") });
    expect(world.isSetUp()).toBe(true);
    expect(sent).toEqual([]);
    expect(kept()).toBeUndefined();
  });

  it("takes out only the vault item of the set-up that did not go through", async () => {
    const forgot: { lock: Uint8Array }[] = [];
    const kept: Uint8Array[] = [];
    const { world } = rig({
      refuseSetup: true,
      host: {
        keepInVault: async (held) => {
          kept.push(held.lock.slice());
          return true;
        },
        forgetInVault: async (only) => {
          if (only) forgot.push({ lock: only.lock.slice() });
        },
      },
    });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(false);
    expect(forgot).toHaveLength(1);
    expect(forgot[0]?.lock).toEqual(kept[0]);
  });

  it("tells a vault with no copy of the lock from a vault that could not be read", async () => {
    const asks = { read: async (): Promise<HeldLock | undefined> => undefined };
    const { world, device } = rig({ host: { keepInVault: async () => true, readFromVault: () => asks.read() } });
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    await device.forget();
    world.drop();
    expect(await world.check("Open")).toBe("missing");
    asks.read = async () => {
      throw new Error("offline");
    };
    expect(await world.check("Open")).toBe("unreadable");
  });

  describe("your Sylo's cards", () => {
    async function withItems(options: Parameters<typeof rig>[0] = {}) {
      const made = rig(options);
      await made.world.refresh();
      await made.world.setUp();
      await made.world.check("Open");
      const folder = await made.world.makeFolder("Taxes", null);
      const id = folder.ok ? (folder.id as string) : "";
      await made.world.addFiles([file("t4.txt", "t4")], id);
      return { ...made, folder: id };
    }

    it("answers an opening request after the check: one release for every item and folder, the secret not left held, and nothing in the clear", async () => {
      const { world, sent, items, handed } = await withItems();
      world.drop();
      sent.length = 0;
      handed.length = 0;
      const answered = await world.answerOpen("devopen1");
      expect(answered).toEqual({ ok: true });
      expect(handed).toHaveLength(1);
      const open = sent.find((one) => one.type === "lock_open") as unknown as { request: string; releases: { item: string }[]; statement: string };
      expect(open.request).toBe("devopen1");
      expect(open.releases.map((release) => release.item).sort()).toEqual([...items.keys()].sort());
      expect(open.releases).toHaveLength(2);
      expect(new TextDecoder().decode(decodeBase64url(open.statement))).toContain("open:devopen1:");
      // the secret was held for this call only: the screen's Locked is still closed, and the copy was zeroed
      expect(await world.entries()).toEqual([]);
      expect(handed[0]?.ls.every((byte) => byte === 0)).toBe(true);
      expect(JSON.stringify(sent)).not.toContain("Taxes");
    });

    it("leaves a Locked the screen already holds open as it was, and asks only the one check", async () => {
      const { world, handed } = await withItems();
      handed.length = 0;
      expect(await world.answerOpen("devopen2")).toEqual({ ok: true });
      expect(handed).toHaveLength(0);
      expect((await world.entries()).length).toBe(2);
    });

    it("sends lock_open_declined on No and nothing else", async () => {
      const { world, sent } = await withItems();
      sent.length = 0;
      world.declineOpen("devopen3");
      expect(sent).toEqual([{ type: "lock_open_declined", request: "devopen3" }]);
    });

    it("sends nothing when the check is cancelled, and says the card may be answered again", async () => {
      const options = { cancel: false };
      const { world, sent } = await withItems(options);
      world.drop();
      options.cancel = true;
      sent.length = 0;
      expect(await world.answerOpen("devopen4")).toMatchObject({ ok: false, retry: true });
      expect(await world.answerPut(["fAAAAAAAAAAAAAAAAAAAAA"])).toMatchObject({ ok: false, retry: true });
      expect(sent).toEqual([]);
    });

    it("gives the server's refusal as words, and answers an empty Locked as not opened rather than leaving the command to wait", async () => {
      const { world } = await withItems({ refuseOpen: true });
      const refused = await world.answerOpen("devopen5");
      expect(refused).toEqual({ ok: false, words: "Your Sylo is busy. Try again." });
      const empty = rig();
      await empty.world.refresh();
      await empty.world.setUp();
      expect(await empty.world.answerOpen("devopen6")).toEqual({ ok: false, words: "Nothing is in Locked yet." });
      expect(empty.sent.filter((one) => one.type !== "lock_setup")).toEqual([{ type: "lock_open_declined", request: "devopen6" }]);
    });

    it("asks the person's check once for an opening where the platform shares one, and twice where it cannot", async () => {
      for (const [shared, asked] of [
        [true, 1],
        [false, 2],
      ] as const) {
        const { world, prompts, sent } = await withItems({ shared });
        world.drop();
        sent.length = 0;
        prompts.asked = 0;
        prompts.ended = 0;
        expect(await world.answerOpen("devopen9")).toEqual({ ok: true });
        expect(prompts.asked).toBe(asked);
        expect(prompts.ended).toBe(shared ? 1 : 0);
        expect(sent.find((one) => one.type === "lock_open")).toBeDefined();
        // each answer asks anew: one opening's check is no leave to open the next
        prompts.asked = 0;
        expect(await world.answerOpen("devopen10")).toEqual({ ok: true });
        expect(prompts.asked).toBe(asked);
      }
    });

    it("answers a request id as the server sends it, long id text, and refuses only what the statement could not name", async () => {
      const { world, sent } = await withItems();
      world.drop();
      sent.length = 0;
      const id = "Zk3_-aB9xQ2mN7pR4tV8wY";
      expect(await world.answerOpen(id)).toEqual({ ok: true });
      expect(sent.find((one) => one.type === "lock_open")).toMatchObject({ request: id });
    });

    it("answers a request that is not id text as not opened, without asking a check", async () => {
      const { world, sent, handed } = await withItems();
      world.drop();
      sent.length = 0;
      handed.length = 0;
      expect(await world.answerOpen("turn:abc")).toEqual({ ok: false, words: "That request can’t be answered here." });
      expect(handed).toHaveLength(0);
      expect(sent).toEqual([{ type: "lock_open_declined", request: "turn:abc" }]);
    });

    it("moves the named items in under a lock-put naming them, asking the signing check alone", async () => {
      const { world, sent, puts, handed } = rig();
      await world.refresh();
      await world.setUp();
      handed.length = 0;
      puts.length = 0;
      sent.length = 0;
      const ids = ["fAAAAAAAAAAAAAAAAAAAAA", "dBBBBBBBBBBBBBBBBBBBBB"];
      expect((await world.answerPut(ids)).ok).toBe(true);
      expect(puts).toEqual([ids]);
      expect(handed).toHaveLength(0);
      const move = sent.find((one) => one.type === "items_move") as unknown as { ids: string[]; locked: boolean; lockPut: string };
      expect(move.ids).toEqual(ids);
      expect(move.locked).toBe(true);
      expect(new TextDecoder().decode(decodeBase64url(move.lockPut))).toBe(`put:${ids.join(",")}`);
    });

    it("a browser with a passkey adds and moves in, but renames and places nothing inside Locked: the key page does not relay it", async () => {
      const { world, sent } = rig({ host: { platform: "web" } });
      await world.refresh();
      sent.length = 0;
      expect(world.canRename()).toBe(false);
      for (const answer of [await world.rename("fAAAAAAAAAAAAAAAAAAAAA", "b.txt"), await world.moveInside("fAAAAAAAAAAAAAAAAAAAAA", null)]) {
        expect(answer.ok).toBe(false);
      }
      expect(sent.filter((one) => one.type === "locked_update")).toEqual([]);
    });

    it("answers neither card in a browser", async () => {
      const { world, sent } = rig({ host: { platform: "web" } });
      await world.refresh();
      sent.length = 0;
      expect((await world.answerOpen("devopen7")).ok).toBe(false);
      expect((await world.answerPut(["fAAAAAAAAAAAAAAAAAAAAA"])).ok).toBe(false);
      expect(sent).toEqual([]);
    });
  });
});
