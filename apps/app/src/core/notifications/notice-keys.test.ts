// The notice keys an iPhone keeps for its notification extension (./notice-keys.ts): written for the session's account when the session
// starts, rewritten at each epoch turn this device keeps and 76 minutes after each write, wiped once another device removed this one and at
// sign-out (with nothing a write under way was doing landing after it), and never written for another account.
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepNoticeKeys, type NoticeKeysDevice, type NoticeKeysHost, noticeKeysHost, REWRITE_MS } from "./notice-keys.ts";

const KEY = new Uint8Array(65).fill(4);

/** The shared group's side; `key` null for a build with no extension. */
function fakeHost(key: Uint8Array | null = KEY) {
  const state = { kept: [] as number[], wipes: 0, keyAsked: 0 };
  const host: NoticeKeysHost = {
    key: async () => {
      state.keyAsked += 1;
      return key ?? undefined;
    },
    keep: async (sealed) => {
      state.kept.push(sealed[0] ?? -1);
    },
    wipe: () => {
      state.wipes += 1;
    },
  };
  return { host, state };
}

/** This device: each seal answers the next of `answers` (an epoch's number as the item's first byte), and its heads move on `move()`. */
function fakeDevice(answers: (number | "not_listed" | undefined)[]) {
  const listeners = new Set<() => void>();
  const sealedFor: Uint8Array[] = [];
  const device: NoticeKeysDevice = {
    sealNoticeKeys: (noticePk) => {
      sealedFor.push(noticePk);
      const answer = answers.shift();
      return typeof answer === "number" ? new Uint8Array([answer]) : answer;
    },
    onHeadsMoved: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const move = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return { device, sealedFor, listeners, move };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the notice keys an iPhone keeps for its notification extension", () => {
  it("are sealed to the extension's key when the session starts, and again at each epoch turn this device keeps", async () => {
    const { host, state } = fakeHost();
    const phone = fakeDevice([1, 2]);
    const keeper = keepNoticeKeys(host, async () => phone.device);
    await settle();
    expect(state.kept).toEqual([1]);
    expect(phone.sealedFor).toEqual([KEY]);
    phone.move();
    await settle();
    expect(state.kept).toEqual([1, 2]);
    keeper.stop();
    phone.move();
    keeper.refresh();
    await settle();
    expect(state.kept).toEqual([1, 2]);
    expect(phone.listeners.size).toBe(0);
  });

  it("are wiped, never rewritten, once the chain no longer lists this device or the phone knows another device removed it", async () => {
    const listed = fakeHost();
    const phone = fakeDevice([1, "not_listed"]);
    keepNoticeKeys(listed.host, async () => phone.device);
    await settle();
    phone.move();
    await settle();
    expect(listed.state).toMatchObject({ kept: [1], wipes: 1 });

    const removed = fakeHost();
    keepNoticeKeys(removed.host, async () => "removed");
    await settle();
    expect(removed.state).toEqual({ kept: [], wipes: 1, keyAsked: 0 });
  });

  it("are never written for another account's session, a build with no extension, or a seal the core refuses, which is told once", async () => {
    const other = fakeHost();
    keepNoticeKeys(other.host, async () => undefined);
    await settle();
    expect(other.state).toEqual({ kept: [], wipes: 0, keyAsked: 0 });

    const none = fakeHost(null);
    const phone = fakeDevice([1]);
    keepNoticeKeys(none.host, async () => phone.device);
    await settle();
    expect(none.state.kept).toEqual([]);
    expect(phone.sealedFor).toEqual([]);

    const refused = fakeHost();
    const failures: string[] = [];
    const refusing = fakeDevice([undefined, undefined]);
    const keeper = keepNoticeKeys(
      refused.host,
      async () => refusing.device,
      (failure) => failures.push(failure),
    );
    await settle();
    keeper.refresh();
    await settle();
    expect(refused.state.kept).toEqual([]);
    expect(failures).toEqual(["seal"]);
  });

  it("write nothing once stopped before the device opened, and take a throw for a failure", async () => {
    const late = fakeHost();
    let open: (device: NoticeKeysDevice) => void = () => undefined;
    const keeper = keepNoticeKeys(late.host, () => new Promise((resolve) => (open = resolve)));
    keeper.stop();
    open(fakeDevice([1]).device);
    await settle();
    expect(late.state.kept).toEqual([]);

    const throwing = fakeHost();
    const failures: string[] = [];
    const broken: NoticeKeysDevice = {
      sealNoticeKeys: () => {
        throw new TypeError("no chain");
      },
      onHeadsMoved: () => () => undefined,
    };
    keepNoticeKeys(
      throwing.host,
      async () => broken,
      (failure) => failures.push(failure),
    );
    await settle();
    expect(failures).toEqual(["threw:TypeError"]);
  });
});

describe("the notice keys, over time and at sign-out", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ask for the device again at the next write when it couldn't be told at the start (no backend token yet, offline)", async () => {
    const { host, state } = fakeHost();
    const phone = fakeDevice([1]);
    const answers: (NoticeKeysDevice | undefined)[] = [undefined, phone.device];
    const keeper = keepNoticeKeys(host, async () => answers.shift());
    await settle();
    expect(state.kept).toEqual([]);
    keeper.refresh();
    await settle();
    expect(state.kept).toEqual([1]);
    expect(phone.listeners.size).toBe(1);
    keeper.stop();
  });

  it("are wiped at the next write once the phone learns another device removed this one, after a write while it was listed", async () => {
    const { host, state } = fakeHost();
    const phone = fakeDevice([1]);
    const answers: (NoticeKeysDevice | "removed")[] = [phone.device, "removed"];
    const keeper = keepNoticeKeys(host, async () => answers.shift() ?? "removed");
    await settle();
    keeper.refresh();
    await settle();
    expect(state).toMatchObject({ kept: [1], wipes: 1 });
    keeper.stop();
  });

  it("are written again 76 minutes after each write while the app runs, so a previous epoch past its end leaves the item", async () => {
    vi.useFakeTimers();
    const { host, state } = fakeHost();
    const phone = fakeDevice([1, 1, 1]);
    const keeper = keepNoticeKeys(host, async () => phone.device);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.kept).toEqual([1]);
    await vi.advanceTimersByTimeAsync(REWRITE_MS - 1);
    expect(state.kept).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.kept).toEqual([1, 1]);
    // A write in between (a turn, the app coming forward) starts the 76 minutes again.
    await vi.advanceTimersByTimeAsync(REWRITE_MS / 2);
    keeper.refresh();
    await vi.advanceTimersByTimeAsync(REWRITE_MS - 1);
    expect(state.kept).toEqual([1, 1, 1]);
    keeper.stop();
    await vi.advanceTimersByTimeAsync(REWRITE_MS * 2);
    expect(state.kept).toEqual([1, 1, 1]);
  });

  it("at sign-out stop first and wipe now and once more after a write under way, so no key or item it was making lands after the wipe", async () => {
    const order: string[] = [];
    let giveKey: (key: Uint8Array) => void = () => undefined;
    const host: NoticeKeysHost = {
      key: () => new Promise((resolve) => (giveKey = resolve)),
      keep: async () => {
        order.push("keep");
      },
      wipe: () => {
        order.push("wipe");
      },
    };
    const phone = fakeDevice([1]);
    const keeper = keepNoticeKeys(host, async () => phone.device);
    await settle();
    keeper.wipe();
    // The key the write was asking for comes after the wipe (the key module made one): nothing is kept, and it goes with the second wipe.
    giveKey(KEY);
    await settle();
    expect(order).toEqual(["wipe", "wipe"]);
    expect(phone.sealedFor).toEqual([]);
    expect(phone.listeners.size).toBe(0);
    phone.move();
    keeper.refresh();
    await settle();
    expect(order).toEqual(["wipe", "wipe"]);
  });

  it("at sign-out wipe again after an item the write was already keeping", async () => {
    const order: string[] = [];
    let kept: () => void = () => undefined;
    const host: NoticeKeysHost = {
      key: async () => KEY,
      keep: () =>
        new Promise((resolve) => {
          order.push("keeping");
          kept = () => {
            order.push("kept");
            resolve();
          };
        }),
      wipe: () => {
        order.push("wipe");
      },
    };
    const keeper = keepNoticeKeys(host, async () => fakeDevice([1]).device);
    await settle();
    keeper.wipe();
    kept();
    await settle();
    expect(order).toEqual(["keeping", "wipe", "kept", "wipe"]);
  });
});

describe("the key module's side of the shared group", () => {
  it("is there only in a build whose module names the group and has every function", async () => {
    const calls: string[] = [];
    const native = {
      noticeGroup: () => "ABCDE12345.im.sylo.app.notice",
      noticeKey: async () => KEY,
      noticeKeep: async (sealed: Uint8Array) => {
        calls.push(`keep:${sealed.length}`);
      },
      noticeWipe: () => {
        calls.push("wipe");
      },
    };
    const host = noticeKeysHost(native);
    expect(await host?.key()).toEqual(KEY);
    await host?.keep(new Uint8Array(3));
    host?.wipe();
    expect(calls).toEqual(["keep:3", "wipe"]);
    expect(await noticeKeysHost({ ...native, noticeKey: async () => null })?.key()).toBeUndefined();
    expect(noticeKeysHost(null)).toBeUndefined();
    expect(noticeKeysHost({ ...native, noticeGroup: () => null })).toBeUndefined();
    expect(noticeKeysHost({ ...native, noticeGroup: () => "" })).toBeUndefined();
    const { noticeWipe: _, ...older } = native;
    expect(noticeKeysHost(older)).toBeUndefined();
  });

  it("wipes once more as a write under way ends, through any host over the module: a stopped keeper's keep never lands after a wipe", async () => {
    const calls: string[] = [];
    let land = () => {};
    const native = {
      noticeGroup: () => "ABCDE12345.im.sylo.app.notice",
      noticeKey: async () => KEY,
      noticeKeep: (sealed: Uint8Array) =>
        new Promise<void>((resolve) => {
          land = () => {
            calls.push(`keep:${sealed.length}`);
            resolve();
          };
        }),
      noticeWipe: () => {
        calls.push("wipe");
      },
    };
    const keeping = noticeKeysHost(native)?.keep(new Uint8Array(3));
    // a session's end wipes through a host of its own (push-module.native.ts), not the keeper's
    noticeKeysHost(native)?.wipe();
    expect(calls).toEqual(["wipe"]);
    land();
    await keeping;
    await Promise.resolve();
    expect(calls).toEqual(["wipe", "keep:3", "wipe"]);
    // and a write that has ended is not waited on again
    noticeKeysHost(native)?.wipe();
    expect(calls).toEqual(["wipe", "keep:3", "wipe", "wipe"]);
  });
});
