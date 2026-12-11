// The password's set, change and remove from a device with the lock open (spec 2.3.6.6), on the real core and the real key-release core: the statement the device's presence key signs names the
// request by its hash and the Worker's next count, the wrap it keeps opens on a device with no check through the password alone, and removing it turns that way off.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockInfo } from "@sylo/protocol/client/drive-locked";
import type { LockPwResultFrame } from "@sylo/protocol/client/drive-locked-pw";
import { describe, expect, it } from "vitest";
import type { ChatStore, FilesEvent } from "@/core/chat/store";
import { sha256 } from "@/core/platform/sha256";
import type { HeldLock, LockDevice } from "./lock-device";
import { lockWords } from "./lock-rules";
import { RealLockedWorld } from "./real-world";

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
const account = new Uint8Array(32).fill(9);
const PASSWORD = "correct horse battery staple";
const b64 = encodeBase64url;

type Asked = { op: "set" | "remove"; seq: number; generation: number; request?: Uint8Array };

function rig(options: { signed?: boolean; cancel?: boolean; workerPk?: Uint8Array | undefined } = {}) {
  const heard = new Set<(event: FilesEvent) => void>();
  const emit = (event: FilesEvent) => {
    for (const listener of [...heard]) listener(event);
  };
  let info: LockInfo | undefined;
  let verifier: Uint8Array | undefined;
  let seq = 1;
  const answered = (requestId: string, result: Omit<LockPwResultFrame, "type" | "requestId">) =>
    emit({ kind: "lock_pw_result", requestId, outcome: "answered", result: { type: "lock_pw_result", requestId, ...result } } as FilesEvent);
  const done = (opId: string) => emit({ kind: "files_result", opId, outcome: "done" });
  const sentRequests: string[] = [];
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
      list: (requestId: string) =>
        emit({
          kind: "locked_page",
          requestId,
          outcome: "answered",
          page: { type: "locked_page", requestId, ...(info === undefined ? {} : { info }), items: [] },
        }),
      setUp: (opId: string, lock: string, kid: string, lp: string) => {
        info = { lock, kid, lp, made: "2026-11-12T10:00:00.000Z" };
        done(opId);
      },
      passwordState: (requestId: string) => answered(requestId, { outcome: "state", set: verifier !== undefined, seq, off: false, generation: 1 }),
      passwordSet: (requestId: string, generation: number, statement: string, request: string) => {
        sentRequests.push(request);
        const lock = decodeBase64url(info?.lock ?? "") ?? new Uint8Array();
        const kid = decodeBase64url(info?.kid ?? "") ?? new Uint8Array();
        const enrolled = worker.lockPwEnrol({ account, lock, kid, request: decodeBase64url(request) ?? new Uint8Array() });
        if (!enrolled.ok || statement.length === 0 || generation !== 1) return answered(requestId, { outcome: "refused", code: "refused" });
        verifier = enrolled.verifier;
        seq += 1;
        answered(requestId, { outcome: "set", answer: b64(enrolled.answer) });
      },
      passwordKeep: (opId: string, record: { generation: number; salt: string; wrap: string }) => {
        if (info !== undefined) info = { ...info, pw: record };
        done(opId);
      },
      passwordRemove: (opId: string, generation: number, statement: string) => {
        if (generation === 1 && statement.length > 0 && info !== undefined) {
          const { pw: _gone, ...rest } = info;
          info = rest;
          verifier = undefined;
          seq += 1;
        }
        done(opId);
      },
      passwordOpen: (requestId: string, _generation: number, request: string) => {
        const lock = decodeBase64url(info?.lock ?? "") ?? new Uint8Array();
        const kid = decodeBase64url(info?.kid ?? "") ?? new Uint8Array();
        if (verifier === undefined) return answered(requestId, { outcome: "not_set" });
        const tried = worker.lockPwAttempt({ account, lock, kid, request: decodeBase64url(request) ?? new Uint8Array(), verifier });
        if (!tried.ok) return answered(requestId, { outcome: "refused", code: "invalid" });
        answered(requestId, tried.matched && tried.answer !== undefined ? { outcome: "ok", answer: b64(tried.answer) } : { outcome: "wrong", left: 4 });
      },
      abandon: () => undefined,
    },
  } as unknown as ChatStore;
  let kept: HeldLock | undefined;
  const asked: Asked[] = [];
  const device: LockDevice = {
    hasCheck: () => true,
    checkName: () => "Face ID",
    unseal: async () => (kept ? { result: "passed", held: { lock: kept.lock.slice(), kid: kept.kid.slice(), ls: kept.ls.slice() } } : { result: "none" }),
    keep: async (held) => {
      kept = { lock: held.lock.slice(), kid: held.kid.slice(), ls: held.ls.slice() };
      return true;
    },
    forget: async () => undefined,
    signOpen: async () => ({ ok: false, reason: "unavailable" }),
    signPut: async () => ({ ok: false, reason: "unavailable" }),
    ...(options.signed === false
      ? {}
      : {
          signPassword: async (input) => {
            if (options.cancel) return { ok: false, reason: "cancelled" };
            asked.push({ op: input.op, seq: input.seq, generation: input.generation, ...(input.request === undefined ? {} : { request: input.request }) });
            return { ok: true, statement: new TextEncoder().encode(`pw:${input.op}:${input.seq}`) };
          },
        }),
  };
  const workerPk = "workerPk" in options ? options.workerPk : worker.lockPk;
  const world = new RealLockedWorld(chat, { crypto, account, platform: "phone", device, workerPk, now: () => 1_000_000 });
  return { world, asked, sentRequests, info: () => info, chat, kept: () => kept };
}

describe("setting, changing and removing Locked's password from a device with a check", () => {
  it("sets it with a statement naming the request by its hash, then a device with no check opens with the password alone, and removing turns that off", {
    timeout: 25_000,
  }, async () => {
    const { world, asked, sentRequests, info } = rig();
    await world.refresh();
    expect((await world.setUp()).ok).toBe(true);
    expect(world.canChangePassword()).toBe(false);
    expect(await world.check("Open")).toBe("passed");
    expect(world.canChangePassword()).toBe(true);
    expect(world.hasPassword()).toBe(false);

    const set = await world.setPassword(PASSWORD);
    expect(set.ok).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ op: "set", seq: 1, generation: 1 });
    expect(b64(asked[0]?.request ?? new Uint8Array())).toBe(b64(sha256(decodeBase64url(sentRequests[0] ?? "") ?? new Uint8Array())));
    expect(world.hasPassword()).toBe(true);
    expect(JSON.stringify(info())).not.toContain(PASSWORD);

    world.drop();
    expect(await world.tryPassword("wrong horse battery staple!")).toMatchObject({ kind: "wrong" });
    expect(await world.tryPassword(PASSWORD)).toEqual({ kind: "ok" });
    // a lock opened with the password changes no password: only the device's own check does (spec 2.3.6.6)
    expect(world.canChangePassword()).toBe(false);
    expect((await world.removePassword()).ok).toBe(false);
    expect((await world.setPassword("another sentence only I know")).ok).toBe(false);
    expect(asked).toHaveLength(1);
    expect(await world.check("Open")).toBe("passed");

    expect((await world.removePassword()).ok).toBe(true);
    expect(asked[1]).toMatchObject({ op: "remove", seq: 2, generation: 1 });
    expect(asked[1]?.request).toBeUndefined();
    expect(world.hasPassword()).toBe(false);
    expect(await world.tryPassword(PASSWORD)).toEqual({ kind: "not_set" });
  });

  it("changes a password with the next count", { timeout: 25_000 }, async () => {
    const { world, asked } = rig();
    await world.refresh();
    await world.setUp();
    await world.check("Open");
    expect((await world.setPassword(PASSWORD)).ok).toBe(true);
    expect((await world.setPassword("another sentence only I know")).ok).toBe(true);
    expect(asked.map((one) => one.seq)).toEqual([1, 2]);
    world.drop();
    expect(await world.tryPassword(PASSWORD)).toMatchObject({ kind: "wrong" });
    expect(await world.tryPassword("another sentence only I know")).toEqual({ kind: "ok" });
  });

  it("refuses with no statement made while Locked is closed, on a device that cannot sign it, or with no pinned Worker key", async () => {
    const closed = rig();
    await closed.world.refresh();
    await closed.world.setUp();
    expect((await closed.world.setPassword(PASSWORD)).ok).toBe(false);
    expect((await closed.world.removePassword()).ok).toBe(false);
    expect(closed.asked).toEqual([]);

    for (const options of [{ signed: false }, { workerPk: undefined }]) {
      const open = rig(options);
      await open.world.refresh();
      await open.world.setUp();
      await open.world.check("Open");
      expect(open.world.canChangePassword()).toBe(false);
      expect((await open.world.setPassword(PASSWORD)).ok).toBe(false);
      expect(open.asked).toEqual([]);
    }
  });

  it("changes nothing when the person cancels the check that signs the statement", async () => {
    const { world, info, sentRequests } = rig({ cancel: true });
    await world.refresh();
    await world.setUp();
    await world.check("Open");
    expect((await world.setPassword(PASSWORD)).ok).toBe(false);
    expect((await world.removePassword()).ok).toBe(false);
    expect(sentRequests).toEqual([]);
    expect(info()?.pw).toBeUndefined();
  });
});

describe("a browser that opened Locked with the password", () => {
  it("only looks: every write is refused with the words, nothing is signed or sent, and set-up and delete are a phone's", { timeout: 25_000 }, async () => {
    const phone = rig();
    await phone.world.refresh();
    await phone.world.setUp();
    await phone.world.check("Open");
    expect((await phone.world.setPassword(PASSWORD)).ok).toBe(true);
    // a browser with no joined device: no check, no statement it can make, and a chat that would throw on any write frame
    const noCheck: LockDevice = {
      hasCheck: () => false,
      checkName: () => "your password",
      unseal: async () => ({ result: "none" }),
      keep: async () => false,
      forget: async () => undefined,
      signOpen: async () => {
        throw new Error("signed an opening");
      },
      signPut: async () => {
        throw new Error("signed a put");
      },
    };
    const web = new RealLockedWorld({ ...phone.chat, takesLockedWrites: false } as unknown as ChatStore, {
      crypto,
      account,
      platform: "web",
      device: noCheck,
      workerPk: worker.lockPk,
      now: () => 1_000_000,
    });
    await web.refresh();
    expect(await web.tryPassword(PASSWORD)).toEqual({ kind: "ok" });
    expect([web.canWrite(), web.canSetUp(), web.canDelete(), web.canChangePassword()]).toEqual([false, false, false, false]);
    const none = { name: "a.txt", size: 1, read: async () => new Uint8Array([1]) };
    for (const refused of [
      await web.addFiles([none], null),
      await web.moveIn(["fAAAAAAAAAAAAAAAAAAAAA"], null),
      await web.moveOut(["fAAAAAAAAAAAAAAAAAAAAA"], null),
      await web.makeFolder("Docs", null),
      await web.rename("fAAAAAAAAAAAAAAAAAAAAA", "b.txt"),
      await web.moveInside("fAAAAAAAAAAAAAAAAAAAAA", null),
    ]) {
      expect(refused).toEqual({ ok: false, words: lockWords.webWrite });
    }
    for (const refused of [
      await web.setUp(),
      await web.deleteAll(),
      await web.remove(["fAAAAAAAAAAAAAAAAAAAAA"]),
      await web.setPassword("another sentence only I know"),
      await web.removePassword(),
    ]) {
      expect(refused).toEqual({ ok: false, words: lockWords.phone });
    }
  });

  it("closes when the key page leaves unlocked: the held secret is zeroed and a screen hears it", async () => {
    const phone = rig();
    await phone.world.refresh();
    await phone.world.setUp();
    await phone.world.check("Open");
    const handed: HeldLock[] = [];
    let leave: () => void = () => undefined;
    const web = new RealLockedWorld({ ...phone.chat, takesLockedWrites: true } as unknown as ChatStore, {
      crypto,
      account,
      platform: "web",
      device: {
        hasCheck: () => true,
        checkName: () => "your passkey",
        unseal: async () => {
          const own = phone.kept();
          if (own === undefined) return { result: "none" };
          const held = { lock: own.lock.slice(), kid: own.kid.slice(), ls: own.ls.slice() };
          handed.push(held);
          return { result: "passed", held };
        },
        keep: async () => false,
        forget: async () => undefined,
        signOpen: async () => ({ ok: false, reason: "unavailable" }),
        signPut: async () => ({ ok: false, reason: "unavailable" }),
      },
      workerPk: undefined,
      onKeyPageLeavesUnlocked: (listener) => {
        leave = listener;
        return () => undefined;
      },
    });
    let closed = 0;
    web.onClosed(() => {
      closed += 1;
    });
    await web.refresh();
    expect(await web.check("Open")).toBe("passed");
    expect(handed[0]?.ls.some((byte) => byte !== 0)).toBe(true);
    expect(web.canWrite()).toBe(true);
    leave();
    expect(closed).toBe(1);
    expect(handed[0]?.ls.every((byte) => byte === 0)).toBe(true);
    expect(await web.entries()).toEqual([]);
  });

  it("holds nothing from a check that answers after the key page locked", async () => {
    const phone = rig();
    await phone.world.refresh();
    await phone.world.setUp();
    await phone.world.check("Open");
    let answer: () => void = () => undefined;
    let leave: () => void = () => undefined;
    const handed: HeldLock[] = [];
    const web = new RealLockedWorld({ ...phone.chat, takesLockedWrites: true } as unknown as ChatStore, {
      crypto,
      account,
      platform: "web",
      device: {
        hasCheck: () => true,
        checkName: () => "your passkey",
        unseal: async () => {
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          const own = phone.kept();
          if (own === undefined) return { result: "none" };
          const held = { lock: own.lock.slice(), kid: own.kid.slice(), ls: own.ls.slice() };
          handed.push(held);
          return { result: "passed", held };
        },
        keep: async () => false,
        forget: async () => undefined,
        signOpen: async () => ({ ok: false, reason: "unavailable" }),
        signPut: async () => ({ ok: false, reason: "unavailable" }),
      },
      workerPk: undefined,
      onKeyPageLeavesUnlocked: (listener) => {
        leave = listener;
        return () => undefined;
      },
    });
    await web.refresh();
    const checking = web.check("Open");
    await new Promise((resolve) => setTimeout(resolve, 0));
    leave();
    answer();
    expect(await checking).toBe("failed");
    expect(handed[0]?.ls.every((byte) => byte === 0)).toBe(true);
    expect(await web.entries()).toEqual([]);
  });
});
