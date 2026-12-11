// The Mac's host link follows its device through a key move: one place decides, from the host's state, the hosts list the session received and the
// device's own note of its move. These are the cases that matter: it relinks once and forgets the old host, it lets go of a link your Sylo no
// longer lists, it recovers a Mac a build before this one unlinked, and it never acts on a list that did not arrive.
import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { Answer, HandsState, HostDevice, RelinkTarget } from "@/core/desktop/hands-commands";
import { readState } from "../../core/desktop/hands-commands";

import { decide, type FollowDeps, followMove, type Moving } from "./follow-move";

const PERMISSIONS = { accessibility: "granted", screenRecording: "granted", fullDiskAccess: "notAsked", calendars: "notAsked", contacts: "notAsked" };
const HOST = "h".repeat(64);
const NEW_HOST = "n".repeat(64);
const MACHINE = "m".repeat(43);
const T0 = 1_000_000;

function stateOf(extra: Record<string, unknown>): HandsState {
  return readState({ supported: true, version: 1, paused: false, linked: false, permissions: PERMISSIONS, folders: [], ...extra }) as HandsState;
}
const linked = (made: string): HandsState => stateOf({ linked: true, link: { hostId: HOST, made } });
const UNLINKED = stateOf({});

const listed = (hostId: string, state: ListedHost["state"], machine: string | null = MACHINE, platform: ListedHost["platform"] = "macos"): ListedHost => ({
  hostId,
  platform,
  state,
  since: 1,
  linkedAt: 1,
  ...(machine === null ? {} : { machine }),
});

const RETIRING: Moving = { retiring: true, at: T0 };
const SETTLED: Moving = { retiring: false, at: undefined };
const DEVICE: HostDevice = { tag: "tag", head: new Uint8Array([1]), heads: [new Uint8Array([1])] };

function rig(over: Partial<FollowDeps> & { moving?: Moving; relinks?: Answer<{ replaced: string | undefined }>[] } = {}) {
  const calls: string[] = [];
  const relinked: RelinkTarget[] = [];
  const answers = [...(over.relinks ?? [])];
  const source = async () => "t".repeat(40);
  const deps: FollowDeps = {
    hands: {
      relink: async (_token, _device, target) => {
        relinked.push(target);
        calls.push(`relink ${JSON.stringify(target)}`);
        return answers.shift() ?? { ok: true, replaced: target.replaces };
      },
      unlink: async () => {
        calls.push("unlink");
        return { ok: true };
      },
    },
    token: () => source,
    device: () => async () => ({ ...DEVICE, moving: over.moving ?? RETIRING }),
    hosts: () => [listed(HOST, "ready")],
    forgetHost: (hostId) => {
      calls.push(`forget ${hostId}`);
    },
    leftAt: () => undefined,
    refresh: async () => {
      calls.push("refresh");
    },
    ...over,
  };
  return { deps, calls, relinked };
}

describe("the decision", () => {
  const HOSTS = [listed(HOST, "ready")];

  it("relinks a link made under another device when your Sylo still lists it", () => {
    expect(decide(linked("other"), HOSTS, RETIRING, undefined)).toEqual({ kind: "relink", replaces: HOST });
    // the move can be long over: a link made under another device is followed whether or not a retire is pending
    expect(decide(linked("other"), HOSTS, SETTLED, undefined)).toEqual({ kind: "relink", replaces: HOST });
  });

  it("lets go of a link your Sylo no longer lists, and relinks nothing", () => {
    expect(decide(linked("other"), [listed(NEW_HOST, "ready")], RETIRING, undefined)).toEqual({ kind: "unlink" });
    expect(decide(linked("other"), [], RETIRING, undefined)).toEqual({ kind: "unlink" });
  });

  it("decides nothing until the session received a hosts list: an empty list your Sylo never sent is not a removal", () => {
    expect(decide(linked("other"), undefined, RETIRING, undefined)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, undefined, RETIRING, undefined)).toEqual({ kind: "none" });
    expect(decide(undefined, HOSTS, RETIRING, undefined)).toEqual({ kind: "none" });
  });

  it("leaves a link made under this device alone", () => {
    expect(decide(linked("this"), HOSTS, RETIRING, undefined)).toEqual({ kind: "none" });
  });

  it("treats a link that does not say its device as another's only while a move is not finished", () => {
    expect(decide(linked("unknown"), HOSTS, RETIRING, undefined)).toEqual({ kind: "relink", replaces: HOST });
    expect(decide(linked("unknown"), HOSTS, SETTLED, undefined)).toEqual({ kind: "none" });
  });

  it("recovers a Mac that holds no link when the device backs its move and your Sylo lists the Mac, offline ones first", () => {
    const other = "o".repeat(43);
    const hosts = [listed("a".repeat(64), "ready", other), listed(HOST, "offline", MACHINE), listed("b".repeat(64), "offline", MACHINE)];
    expect(decide(UNLINKED, hosts, RETIRING, undefined)).toEqual({ kind: "recover", machines: [MACHINE, other] });
  });

  it("never recovers when the person unlinked since the move began, when no move is pending, or when the device does not back the note", () => {
    const hosts = [listed(HOST, "offline")];
    expect(decide(UNLINKED, hosts, RETIRING, T0)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, hosts, RETIRING, T0 + 5)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, hosts, RETIRING, T0 - 1)).toEqual({ kind: "recover", machines: [MACHINE] });
    expect(decide(UNLINKED, hosts, SETTLED, undefined)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, hosts, { retiring: false, at: T0 }, undefined), "a move that is over").toEqual({ kind: "none" });
    expect(decide(UNLINKED, hosts, { retiring: true, at: undefined }, undefined)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, hosts, undefined, undefined)).toEqual({ kind: "none" });
  });

  it("recovers only for Mac hosts that name a computer", () => {
    expect(decide(UNLINKED, [listed(HOST, "offline", null)], RETIRING, undefined)).toEqual({ kind: "none" });
    expect(decide(UNLINKED, [listed(HOST, "offline", MACHINE, "windows" as ListedHost["platform"])], RETIRING, undefined)).toEqual({ kind: "none" });
  });
});

describe("on a PC", () => {
  const WINDOWS = "windows" as ListedHost["platform"];

  // breaks if only `macos` hosts are recovered: a PC whose link a device move forgot is never linked again
  it("recovers a PC that holds no link from its own computer's records, offline ones first, and never a Mac's", () => {
    const hosts = [
      listed("a".repeat(64), "ready", "o".repeat(43)),
      listed(HOST, "offline", MACHINE, WINDOWS),
      listed("b".repeat(64), "ready", "p".repeat(43), WINDOWS),
    ];
    expect(decide(UNLINKED, hosts, RETIRING, undefined, "windows")).toEqual({ kind: "recover", machines: [MACHINE, "p".repeat(43)] });
  });

  // breaks if the offline records forgotten after a recovery are looked for among the Macs alone
  it("relinks with the PC's computer, then forgets that computer's offline record", async () => {
    const { deps, calls } = rig({
      platform: "windows",
      hosts: () => [listed(HOST, "offline", MACHINE, WINDOWS), listed("a".repeat(64), "ready", MACHINE, WINDOWS)],
    });
    await followMove(deps).check(UNLINKED);
    expect(calls).toEqual([`relink ${JSON.stringify({ machine: MACHINE })}`, `forget ${HOST}`, "refresh"]);
  });
});

describe("following the move", () => {
  it("relinks once and then forgets the old host on your Sylo, in that order", async () => {
    const { deps, calls } = rig();
    const follow = followMove(deps);
    await follow.check(linked("other"));
    expect(calls).toEqual([`relink ${JSON.stringify({ replaces: HOST })}`, `forget ${HOST}`, "refresh"]);
  });

  it("lets go of a link your Sylo no longer lists without linking again", async () => {
    const { deps, calls, relinked } = rig({ hosts: () => [] });
    await followMove(deps).check(linked("other"));
    expect(calls).toEqual(["unlink", "refresh"]);
    expect(relinked).toEqual([]);
  });

  it("does nothing until the hosts list arrived, or when this window has no hands", async () => {
    const { deps, calls } = rig({ hosts: () => undefined });
    const follow = followMove(deps);
    await follow.check(linked("other"));
    await follow.check(undefined);
    expect(calls).toEqual([]);
  });

  it("does nothing when nobody is signed in or the device cannot be read", async () => {
    const signedOut = rig({ token: () => undefined });
    await followMove(signedOut.deps).check(linked("other"));
    expect(signedOut.calls).toEqual([]);
    const noDevice = rig({ device: () => async () => undefined });
    await followMove(noDevice.deps).check(linked("other"));
    expect(noDevice.calls).toEqual([]);
  });

  it("recovers an unlinked Mac by relinking with its computer, then forgets that computer's offline record", async () => {
    const { deps, calls } = rig({ hosts: () => [listed(HOST, "offline"), listed("a".repeat(64), "ready")] });
    await followMove(deps).check(UNLINKED);
    expect(calls).toEqual([`relink ${JSON.stringify({ machine: MACHINE })}`, `forget ${HOST}`, "refresh"]);
  });

  it("tries the next computer when the host says this one is not its own, and stops at the first that works", async () => {
    const other = "o".repeat(43);
    const { deps, relinked } = rig({
      hosts: () => [listed(HOST, "offline", MACHINE), listed("c".repeat(64), "offline", other)],
      relinks: [
        { ok: false, code: "not_this_mac" },
        { ok: true, replaced: undefined },
      ],
    });
    await followMove(deps).check(UNLINKED);
    expect(relinked).toEqual([{ machine: MACHINE }, { machine: other }]);
  });

  it("does not recover a Mac the person unlinked after the move began", async () => {
    const { deps, calls } = rig({ hosts: () => [listed(HOST, "offline")], leftAt: () => T0 + 1 });
    await followMove(deps).check(UNLINKED);
    expect(calls).toEqual([]);
  });

  it("does not act again on the same inputs after a refusal, and acts again when one changes", async () => {
    const { deps, relinked } = rig({
      relinks: [
        { ok: false, code: "unavailable" },
        { ok: false, code: "unavailable" },
      ],
    });
    const follow = followMove(deps);
    await follow.check(linked("other"));
    await follow.check(linked("other"));
    await follow.check(linked("other"));
    expect(relinked).toHaveLength(1);
    let moving = RETIRING;
    const changing = rig({
      relinks: [
        { ok: false, code: "unavailable" },
        { ok: false, code: "unavailable" },
      ],
      device: () => async () => ({ ...DEVICE, moving }),
    });
    const again = followMove(changing.deps);
    await again.check(linked("other"));
    moving = { retiring: true, at: T0 + 10 };
    await again.check(linked("other"));
    expect(changing.relinked).toHaveLength(2);
  });

  it("runs one at a time: a change during a run is looked at after it, never beside it", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inFlight = 0;
    let most = 0;
    const base = rig();
    const deps: FollowDeps = {
      ...base.deps,
      hands: {
        ...base.deps.hands,
        relink: async (token, device, target) => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await gate;
          inFlight -= 1;
          return base.deps.hands.relink(token, device, target);
        },
      },
    };
    const follow = followMove(deps);
    const first = follow.check(linked("other"));
    const second = follow.check(linked("unknown"));
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    expect(most).toBe(1);
  });
});

describe("whether the link has followed, for the move's retire step", () => {
  it("is true where there are no hands, true once the link is made under this device, and false while it is not", async () => {
    const { deps } = rig();
    const follow = followMove(deps);
    expect(await follow.followed(), "the host has not been read yet").toBe(false);
    await follow.check(undefined);
    expect(await follow.followed()).toBe(true);
    await follow.check(linked("other"));
    expect(await follow.followed()).toBe(false);
    await follow.check(linked("this"));
    expect(await follow.followed()).toBe(true);
  });

  it("is false until the hosts list arrived, and true for a link your Sylo no longer lists (it is being let go of)", async () => {
    let hosts: readonly ListedHost[] | undefined;
    const { deps } = rig({ hosts: () => hosts, relinks: [{ ok: false, code: "unavailable" }] });
    const follow = followMove(deps);
    await follow.check(linked("other"));
    expect(await follow.followed()).toBe(false);
    hosts = [];
    expect(await follow.followed()).toBe(true);
    hosts = [listed(HOST, "ready")];
    expect(await follow.followed()).toBe(false);
  });

  it("is false for a Mac with no link that the move would recover", async () => {
    const { deps } = rig({ hosts: () => [listed(HOST, "offline")], relinks: [{ ok: false, code: "unavailable" }] });
    const follow = followMove(deps);
    await follow.check(UNLINKED);
    expect(await follow.followed()).toBe(false);
  });

  it("is true once the host said none of the listed computers is its own: a Mac never linked doesn't hold the retire step for a week", async () => {
    const other = "o".repeat(43);
    let hosts: readonly ListedHost[] = [listed(HOST, "offline")];
    const { deps } = rig({
      hosts: () => hosts,
      relinks: [
        { ok: false, code: "not_this_mac" },
        { ok: false, code: "not_this_mac" },
        { ok: false, code: "not_this_mac" },
      ],
    });
    const follow = followMove(deps);
    await follow.check(UNLINKED);
    expect(await follow.followed()).toBe(true);
    // Another computer listed later may still be this one: it holds again until the host has said.
    hosts = [listed(HOST, "offline"), listed(NEW_HOST, "offline", other)];
    expect(await follow.followed()).toBe(false);
    await follow.check(stateOf({ version: 2 }));
    expect(await follow.followed()).toBe(true);
  });
});
