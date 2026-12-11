// Turning Remote on and off from the Hub: a yes is signed only after the person's check and sent only then, a no is signed with no check, a companion signs nothing,
// and a device where Remote is already added and no grant stands asks once and signs one.
import type { RemoteGrantInfo } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import {
  addRemote,
  type GrantAsked,
  type GrantSigned,
  keptAsked,
  linkRemoteGrant,
  type RemoteGrantChat,
  type RemoteGrantDevice,
  removeRemote,
} from "./remote-grant.ts";

function rig(
  options: {
    readonly grant?: RemoteGrantInfo;
    readonly companion?: boolean;
    readonly takes?: boolean;
    readonly added?: boolean;
    readonly heard?: boolean;
    readonly open?: boolean;
    readonly answer?: GrantSigned;
    readonly asked?: readonly string[];
    readonly seq?: number;
  } = {},
) {
  const sent: string[] = [];
  const signs: { on: boolean; seq: number }[] = [];
  const listeners = new Set<() => void>();
  let opened = 0;
  const state = {
    grant: options.grant,
    added: options.added ?? true,
    answer: options.answer ?? ({ ok: true, signed: "SIGNED" } as GrantSigned),
    check: undefined as Promise<void> | undefined,
  };
  const chat: RemoteGrantChat = {
    get remoteGrant() {
      return state.grant;
    },
    appsHeard: options.heard ?? true,
    takesRemoteGrant: options.takes ?? true,
    remoteGrantSet: (grant) => {
      sent.push(grant);
      return true;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () =>
      ({
        isOpen: options.open ?? true,
        ...(options.companion === true ? { isCompanion: true as const } : {}),
        appsRecord: {
          apps: !state.added
            ? [{ app: "chat", place: "tab" }]
            : [
                { app: "chat", place: "tab" },
                { app: "remote", place: "tab" },
              ],
          saved: [],
        },
      }) as ReturnType<RemoteGrantChat["getSnapshot"]>,
  };
  const device: RemoteGrantDevice = {
    account: "acct",
    sign: async (on, seq) => {
      signs.push({ on, seq });
      opened += on ? 1 : 0;
      await state.check;
      return state.answer;
    },
  };
  const asked = new Set<string>(options.asked ?? []);
  const seqs = new Map<string, number>(options.seq === undefined ? [] : [["acct", options.seq]]);
  const memory: GrantAsked = {
    has: async (account) => asked.has(account),
    add: async (account) => void asked.add(account),
    seq: async (account) => seqs.get(account) ?? 0,
    saw: async (account, seq) => void seqs.set(account, Math.max(seq, seqs.get(account) ?? 0)),
  };
  const source = { device: async () => device };
  const unlink = linkRemoteGrant(chat, source, memory);
  return {
    chat,
    sent,
    signs,
    opened: () => opened,
    asked,
    memory,
    seqs,
    unlink,
    state,
    // the record changes on this device at once, as the store's does, while your Sylo has not told the grant back yet
    addLocally: () => {
      state.added = true;
      for (const listener of listeners) {
        listener();
      }
      return true;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("adding Remote from the Hub", () => {
  it("signs a yes at one above the newest seq, sends it, and only then adds", async () => {
    const { sent, signs, state, unlink } = rig({ grant: { on: false, seq: 4, signer: "dev" }, added: false });
    const add = vi.fn(() => true);
    expect(await addRemote(add)).toBeUndefined();
    expect(signs).toEqual([{ on: true, seq: 5 }]);
    expect(sent).toEqual(["SIGNED"]);
    expect(add).toHaveBeenCalledOnce();
    expect(state.grant?.seq).toBe(4);
    unlink();
  });

  it("asks once for one add: the record showing Remote before your Sylo tells the grant back starts no second check", async () => {
    const rigged = rig({ added: false });
    expect(await addRemote(rigged.addLocally)).toBeUndefined();
    await flush();
    await flush();
    expect(rigged.signs).toEqual([{ on: true, seq: 1 }]);
    expect(rigged.opened()).toBe(1);
    expect(rigged.sent).toEqual(["SIGNED"]);
    rigged.unlink();
  });

  it("joins a second press made while the check is open, so it is one check and one grant", async () => {
    const rigged = rig({ added: false });
    let pass = () => {};
    rigged.state.check = new Promise((resolve) => {
      pass = resolve;
    });
    const add = vi.fn(rigged.addLocally);
    const first = addRemote(add);
    const second = addRemote(add);
    await flush();
    pass();
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    await flush();
    expect(rigged.signs).toHaveLength(1);
    expect(rigged.sent).toEqual(["SIGNED"]);
    expect(add).toHaveBeenCalledOnce();
    rigged.unlink();
  });

  it("signs above the no kept from a removal, which the record no longer tells once Remote is gone", async () => {
    const rigged = rig({ grant: { on: true, seq: 3, signer: "dev" } });
    await flush();
    expect(await removeRemote(() => true)).toBe(true);
    expect(rigged.signs).toEqual([{ on: false, seq: 4 }]);
    // the Remote entry, and the grant it told, are gone from the record
    rigged.state.grant = undefined;
    rigged.state.added = false;
    expect(await addRemote(rigged.addLocally)).toBeUndefined();
    expect(rigged.signs).toEqual([
      { on: false, seq: 4 },
      { on: true, seq: 5 },
    ]);
    rigged.unlink();
  });

  it("changes nothing and sends nothing when the person dismisses the check or the device cannot confirm", async () => {
    for (const reason of ["cancelled", "unavailable", "keys_moving", "refused"] as const) {
      const { sent, state, unlink } = rig({ added: false });
      state.answer = { ok: false, reason };
      const add = vi.fn(() => true);
      expect(await addRemote(add)).toEqual(expect.any(String));
      expect(sent).toEqual([]);
      expect(add).not.toHaveBeenCalled();
      unlink();
    }
  });

  it("does not ask again for a yes that already stands", async () => {
    const { signs, unlink } = rig({ grant: { on: true, seq: 2, signer: "dev" }, added: false });
    expect(await addRemote(() => true)).toBeUndefined();
    expect(signs).toEqual([]);
    unlink();
  });

  it("signs nothing for a companion, and adds as before to a Sylo that takes no grants", async () => {
    const companion = rig({ companion: true, added: false });
    const add = vi.fn(() => true);
    expect(await addRemote(add)).toEqual(expect.any(String));
    expect(companion.signs).toEqual([]);
    expect(companion.sent).toEqual([]);
    expect(add).not.toHaveBeenCalled();
    companion.unlink();
    const old = rig({ takes: false, added: false });
    expect(await addRemote(add)).toBeUndefined();
    expect(old.signs).toEqual([]);
    expect(add).toHaveBeenCalledOnce();
    old.unlink();
  });
});

describe("removing Remote from the Hub", () => {
  it("removes it and signs a no at the next seq, which asks nobody", async () => {
    const { sent, signs, opened, unlink } = rig({ grant: { on: true, seq: 6, signer: "dev" } });
    const remove = vi.fn(() => true);
    expect(await removeRemote(remove)).toBe(true);
    expect(signs).toEqual([{ on: false, seq: 7 }]);
    expect(opened()).toBe(0);
    expect(sent).toEqual(["SIGNED"]);
    unlink();
  });

  it("signs nothing when no yes stands, and nothing when the record refused the removal", async () => {
    const none = rig({ added: true });
    expect(await removeRemote(() => true)).toBe(true);
    expect(none.signs).toEqual([]);
    none.unlink();
    const kept = rig({ grant: { on: true, seq: 1, signer: "dev" } });
    expect(await removeRemote(() => false)).toBe(false);
    expect(kept.signs).toEqual([]);
    kept.unlink();
  });
});

describe("a device where Remote was added before there were grants", () => {
  it("asks once for the check and signs a yes, and not again at the next launch", async () => {
    const first = rig();
    await flush();
    expect(first.signs).toEqual([{ on: true, seq: 1 }]);
    expect(first.sent).toEqual(["SIGNED"]);
    expect([...first.asked]).toEqual(["acct"]);
    first.unlink();
    // the next launch: the apps record still says no grant, and the ask is remembered
    const again = rig({ asked: ["acct"] });
    await flush();
    expect(again.signs).toEqual([]);
    again.unlink();
  });

  it("remembers a refusal, so a dismissed check is not asked at every launch", async () => {
    const { signs, sent, asked, unlink } = rig({ answer: { ok: false, reason: "cancelled" } });
    await flush();
    expect(signs).toHaveLength(1);
    expect(sent).toEqual([]);
    expect([...asked]).toEqual(["acct"]);
    unlink();
  });

  it("asks nobody when a grant stands, Remote is not added, the record has not come in, or this is a companion", async () => {
    for (const options of [
      { grant: { on: false, seq: 1, signer: "dev" } },
      { added: false },
      { heard: false },
      { companion: true },
      { takes: false },
      { open: false },
    ]) {
      const quiet = rig(options);
      await flush();
      expect(quiet.signs).toEqual([]);
      expect(quiet.sent).toEqual([]);
      quiet.unlink();
    }
  });

  it("does not remember an ask this device could not make, so the next launch tries again", async () => {
    const { signs, sent, asked, unlink } = rig({ answer: { ok: false, reason: "keys_moving" } });
    await flush();
    expect(signs).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(asked.size).toBe(0);
    unlink();
  });
});

describe("the memory of the ask", () => {
  it("is kept for each account on its own", async () => {
    const memory = keptAsked(memoryStore());
    expect(await memory.has("one")).toBe(false);
    await memory.add("one");
    expect(await memory.has("one")).toBe(true);
    expect(await memory.has("two")).toBe(false);
  });

  it("keeps the newest seq of each account and never lowers it", async () => {
    const memory = keptAsked(memoryStore());
    expect(await memory.seq("one")).toBe(0);
    await memory.saw("one", 4);
    await memory.saw("one", 2);
    expect(await memory.seq("one")).toBe(4);
    expect(await memory.seq("two")).toBe(0);
  });
});
