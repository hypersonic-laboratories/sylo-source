// The desktop window's computer: its take-in, run and asked again until the Mac says the Sylo is home, each head the Mac signed posted by
// this device; and `movedIn`, which only this device's own chain and the relay's online state answer.
import { describe, expect, it, vi } from "vitest";
import {
  type Home,
  type HomeStatus,
  type Moved,
  readTakeInAnswer,
  TAKE_IN_STEPS,
  type TakeInAnswer,
  type TakeInSource,
} from "../../../core/desktop/home-commands.ts";
import { moveRefusedLine } from "../../../core/home/copy.ts";
import {
  anotherComputerHome,
  anotherComputerMovedIn,
  beginMove,
  desktopComputerHome,
  type HomeAnswer,
  type HomeWatch,
  homeMovedIn,
  MOVE_STEPS,
  type MoveConnection,
  type MoveProgress,
  noComputerHome,
} from "./computer.ts";

function home(answers: TakeInAnswer[], statuses: HomeStatus[] = []): Home & { readonly asked: { tag: string; heads: number; moved?: Moved }[] } {
  const asked: { tag: string; heads: number; moved?: Moved }[] = [];
  return {
    asked,
    status: async () => statuses.shift() ?? { ok: true },
    takeIn: async (tag, heads, moved) => {
      asked.push({ tag, heads: heads.length, ...(moved === undefined ? {} : { moved }) });
      return answers.shift() ?? { ok: false, code: "failed" };
    },
    cancel: async () => ({ ok: true }),
    setAutoUpdate: async () => ({ ok: true }),
    updateNeeded: async () => ({ ok: true }),
    settings: async () => ({ ok: false, code: "unavailable" }),
    setKeepAwake: async () => ({ ok: false, code: "unsupported" }),
    leave: async () => ({ ok: false, code: "unsupported" }),
  };
}

function source(posts: ("stored" | "conflict" | "offline" | "failed")[] = []): TakeInSource & { readonly posted: Uint8Array[] } {
  const posted: Uint8Array[] = [];
  return {
    posted,
    who: async () => ({ tag: "TagAbc", heads: [Uint8Array.of(1)] }),
    post: async (head) => {
      posted.push(head);
      return posts.shift() ?? "stored";
    },
  };
}

describe("the desktop's take-in", () => {
  it("names the same steps as the Mac", () => {
    expect([...MOVE_STEPS]).toEqual([...TAKE_IN_STEPS]);
  });

  it("posts the head the Mac signed, asks again, and is home with every step done", async () => {
    const head = Uint8Array.of(9, 9);
    const mac = home([{ ok: false, code: "commit", head }, { ok: true }]);
    const device = source();
    const steps: MoveProgress[] = [];
    const answer = await desktopComputerHome({ holdsHere: true, home: mac, source: () => device, pollMs: 1 }).takeIn((step) => steps.push(step));
    expect(answer).toEqual({ ok: true });
    expect(device.posted).toEqual([head]);
    expect(mac.asked).toEqual([
      { tag: "TagAbc", heads: 1 },
      { tag: "TagAbc", heads: 1 },
    ]);
    expect(steps.at(-1)).toEqual({ done: MOVE_STEPS, now: null });
  });

  it("asks again after another device's head came first, and stops when the head can't be posted", async () => {
    const mac = home([{ ok: false, code: "commit", head: Uint8Array.of(1) }, { ok: false, code: "commit", head: Uint8Array.of(2) }, { ok: true }]);
    const device = source(["conflict", "stored"]);
    expect(await desktopComputerHome({ holdsHere: true, home: mac, source: () => device, pollMs: 1 }).takeIn(() => {})).toEqual({ ok: true });
    expect(device.posted).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    for (const [posted, code] of [
      ["offline", "offline"],
      ["failed", "failed"],
    ] as const) {
      const stuck = home([{ ok: false, code: "commit", head: Uint8Array.of(1) }]);
      const answer = await desktopComputerHome({ holdsHere: true, home: stuck, source: () => source([posted]), pollMs: 1 }).takeIn(() => {});
      expect(answer).toEqual({ ok: false, code });
    }
  });

  it("tells the walk the Mac's refusals in its own words", async () => {
    for (const [code, said] of [
      ["offline", { ok: false, code: "offline" }],
      ["refused", { ok: false, code: "refused" }],
      ["declined", { ok: false, code: "refused" }],
      ["throttled", { ok: false, code: "refused" }],
      ["busy", { ok: false, code: "refused" }],
      ["failed", { ok: false, code: "failed" }],
      ["unsupported", { ok: false, code: "unavailable" }],
    ] as const) {
      const mac = home([{ ok: false, code }]);
      expect(await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), pollMs: 1 }).takeIn(() => {})).toEqual(said);
    }
  });

  it("waits while the cloud still brings things over from a move back, or this Mac still keeps its copy, and says so", async () => {
    const mac = home([{ ok: false, code: "refused", reason: "putting_back" }]);
    const answer = await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), pollMs: 1 }).takeIn(() => {});
    expect(answer).toEqual({ ok: false, code: "refused", reason: "putting_back" });
    expect(moveRefusedLine("putting_back", "this Mac")).toBe("Your Sylo is still bringing things over to the cloud. Try again once it's done.");
  });

  it("reports each step the Mac says, never one after the end", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    const statuses: HomeStatus[] = [
      { ok: true, where: { place: "preparing", step: "space", done: [] } },
      { ok: true, where: { place: "preparing", step: "keys", done: ["space"] } },
      { ok: true, where: { place: "moving", step: "moving", done: ["space", "keys"] } },
    ];
    const mac: Home = {
      ...home([]),
      status: async () => {
        const next = statuses.shift();
        if (statuses.length === 0) release();
        return next ?? { ok: true, where: { place: "preparing", step: "space", done: [] } };
      },
      takeIn: async () => {
        await held;
        return { ok: true };
      },
    };
    const steps: MoveProgress[] = [];
    await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), pollMs: 1 }).takeIn((step) => steps.push(step));
    await new Promise((done) => setTimeout(done, 20));
    expect(steps.slice(0, 3)).toEqual([
      { done: [], now: "space" },
      { done: ["space"], now: "keys" },
      { done: ["space", "keys"], now: "moving" },
    ]);
    expect(steps.at(-1)).toEqual({ done: MOVE_STEPS, now: null });
  });

  it("is unavailable where the Mac can't hold a Sylo or this device isn't on the account", async () => {
    const mac = home([{ ok: true }]);
    expect(await desktopComputerHome({ holdsHere: false, home: mac, source: () => source(), pollMs: 1 }).takeIn(() => {})).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(await desktopComputerHome({ holdsHere: true, home: mac, source: () => undefined, pollMs: 1 }).takeIn(() => {})).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(mac.asked).toEqual([]);
    expect(noComputerHome.holdsHere).toBe(false);
  });
});

/** A session's view of where its Sylo lives that a test moves on. */
function watched(initial: ReturnType<HomeWatch["view"]>): HomeWatch & { set(view: ReturnType<HomeWatch["view"]>): void } {
  let view = initial;
  const listeners = new Set<() => void>();
  return {
    view: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      view = next;
      for (const listener of listeners) listener();
    },
  };
}

/** The window's connection to its Sylo in the cloud: what it was sent, and the cloud's answers the test gives. */
function cloud(answer: (statement: string) => Parameters<Parameters<MoveConnection["onHomeMove"]>[0]>[0] | undefined) {
  const listeners = new Set<Parameters<MoveConnection["onHomeMove"]>[0]>();
  const sent: string[] = [];
  const connection: MoveConnection = {
    beginMove: (statement) => {
      sent.push(`begin:${statement}`);
      const event = answer(statement);
      if (event !== undefined) queueMicrotask(() => listeners.forEach((listener) => listener(event)));
    },
    abortMove: (move) => {
      sent.push(`abort:${move}`);
    },
    onHomeMove: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { connection, sent, listeners };
}

describe("a move in from the cloud, from the window", () => {
  it("begins the move on the window's connection, hands the Mac what the cloud answered, and posts the head", async () => {
    const head = Uint8Array.of(7);
    const mac = home([{ ok: false, code: "begin", statement: "st-1" }, { ok: false, code: "commit", head }, { ok: true }]);
    const window = cloud(() => ({ frame: { state: "ready", manifest: "man", storage: 3 }, activation: "act" }));
    const answer = await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), connection: () => window.connection, pollMs: 1 }).takeIn(
      () => {},
    );
    expect(answer).toEqual({ ok: true });
    expect(window.sent).toEqual(["begin:st-1"]);
    expect(mac.asked[1]?.moved).toEqual({ state: "ready", manifest: "man", storage: 3, activation: "act" });
    expect(window.listeners.size).toBe(0);
  });

  it("ends the move of the statement before first, and the cloud's move when the Mac stops, telling the walk why", async () => {
    const mac = home([
      { ok: false, code: "begin", statement: "st-2", abort: "old-id" },
      { ok: false, code: "refused", abort: "id-2", reason: "newer" },
    ]);
    const window = cloud(() => ({ frame: { state: "ready", manifest: "man", storage: 4 }, activation: "act" }));
    const answer = await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), connection: () => window.connection, pollMs: 1 }).takeIn(
      () => {},
    );
    expect(answer).toEqual({ ok: false, code: "refused", reason: "newer" });
    expect(window.sent).toEqual(["abort:old-id", "begin:st-2", "abort:id-2"]);
    expect(moveRefusedLine("newer", "this Mac")).toBe("Update Sylo on this Mac first.");
  });

  it("hands back a refusal or an end, and fails without a connection", async () => {
    const refused = cloud(() => ({ frame: { state: "refused", code: "moving" } }));
    expect(await beginMove(refused.connection, "st")).toEqual({ state: "refused", code: "moving" });
    const ended = cloud(() => ({ frame: { state: "aborted" } }));
    expect(await beginMove(ended.connection, "st")).toEqual({ state: "aborted" });
    const mac = home([{ ok: false, code: "begin", statement: "st" }]);
    expect(await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), pollMs: 1 }).takeIn(() => {})).toEqual({
      ok: false,
      code: "failed",
    });
  });

  it("hands the Mac the code the cloud ended the move with, as an export that couldn't go on says why", async () => {
    const refused = cloud(() => ({ frame: { state: "aborted", code: "quota_exceeded" } }));
    expect(await beginMove(refused.connection, "st")).toEqual({ state: "aborted", code: "quota_exceeded" });
    const mac = home([
      { ok: false, code: "begin", statement: "st" },
      { ok: false, code: "refused", reason: "ended" },
    ]);
    const answer = await desktopComputerHome({ holdsHere: true, home: mac, source: () => source(), connection: () => refused.connection, pollMs: 1 }).takeIn(
      () => {},
    );
    expect(mac.asked[1]?.moved).toEqual({ state: "aborted", code: "quota_exceeded" });
    expect(answer).toEqual({ ok: false, code: "refused", reason: "ended" });
  });

  it("cancels while it waits for the cloud's package: the wait ends, the Mac isn't asked again, and the cloud's move under it ends", async () => {
    const id = "A".repeat(43);
    const mac = home([{ ok: false, code: "begin", statement: "st-9" }]);
    const cancels: string[] = [];
    const cancelling: Home = {
      ...mac,
      cancel: async () => {
        cancels.push("cancel");
        return { ok: true, abort: id };
      },
    };
    const silent = cloud(() => undefined);
    const computer = desktopComputerHome({ holdsHere: true, home: cancelling, source: () => source(), connection: () => silent.connection, pollMs: 1 });
    const taking = computer.takeIn(() => {});
    await vi.waitFor(() => expect(silent.sent).toContain("begin:st-9"));
    expect(await computer.cancel()).toEqual({ ok: true, abort: id });
    expect(await taking).toEqual({ ok: false, code: "cancelled" });
    expect(mac.asked.length).toBe(1);
    expect(cancels).toEqual(["cancel"]);
    expect(silent.sent).toContain(`abort:${id}`);
    expect(silent.listeners.size).toBe(0);
  });

  it("posts no head once cancelled, and a cancel waits for a head being posted so the Mac decides which came first", async () => {
    const head = Uint8Array.of(5);
    let posted: () => void = () => {};
    const slow: TakeInSource = {
      who: async () => ({ tag: "TagAbc", heads: [Uint8Array.of(1)] }),
      post: () =>
        new Promise((done) => {
          posted = () => done("stored");
        }),
    };
    const order: string[] = [];
    const mac = home([{ ok: false, code: "commit", head }]);
    const cancelling: Home = {
      ...mac,
      cancel: async () => {
        order.push("cancel");
        return { ok: false, code: "committed" };
      },
    };
    const computer = desktopComputerHome({ holdsHere: true, home: cancelling, source: () => slow, pollMs: 1 });
    const taking = computer.takeIn(() => {});
    await vi.waitFor(() => expect(mac.asked.length).toBe(1));
    const cancelled = computer.cancel();
    await new Promise((done) => setTimeout(done, 20));
    expect(order).toEqual([]);
    order.push("posted");
    posted();
    expect(await cancelled).toEqual({ ok: false, code: "committed" });
    expect(order).toEqual(["posted", "cancel"]);
    expect(await taking).toEqual({ ok: false, code: "cancelled" });
    expect(mac.asked.length).toBe(1);
  });

  it("is never begun on a stop already given", async () => {
    const stopped = new AbortController();
    stopped.abort();
    const silent = cloud(() => undefined);
    expect(await beginMove(silent.connection, "st", 5, 40, stopped.signal)).toEqual({ state: "aborted" });
    expect(silent.sent).toEqual([]);
  });

  it("begins again while it waits for ready, and ends when the wait runs out", async () => {
    const silent = cloud(() => undefined);
    const waited = await beginMove(silent.connection, "st", 5, 40);
    expect(waited).toEqual({ state: "aborted" });
    expect(silent.sent.length).toBeGreaterThan(2);
    expect(silent.listeners.size).toBe(0);
  });

  it("reads the Mac's begin, its abort and its reason, and nothing else", () => {
    expect(readTakeInAnswer({ ok: false, code: "begin", statement: "c3Q", abort: "aWQ" })).toEqual({
      ok: false,
      code: "begin",
      statement: "c3Q",
      abort: "aWQ",
    });
    expect(readTakeInAnswer({ ok: false, code: "begin" })).toEqual({ ok: false, code: "failed" });
    expect(readTakeInAnswer({ ok: false, code: "refused", reason: "elsewhere" })).toEqual({ ok: false, code: "refused", reason: "elsewhere" });
    expect(readTakeInAnswer({ ok: false, code: "refused", reason: "Not a code!" })).toEqual({ ok: false, code: "refused" });
  });
});

describe("movedIn", () => {
  const device = Uint8Array.of(1, 2, 3);

  it("resolves once this device's chain names the computer and the relay says it is online", async () => {
    const watch = watched({ where: "cloud", state: "offline" });
    const answer = homeMovedIn(watch, device, 1000);
    watch.set({ where: "home", device: "AQID", state: "starting" });
    watch.set({ where: "home", device: "AQID", state: "online" });
    expect(await answer).toEqual({ ok: true });
  });

  it("never on the relay's word alone, says another device as it is, and is offline after the wait", async () => {
    const online = watched({ where: "cloud", state: "online" });
    expect(await homeMovedIn(online, device, 10)).toEqual({ ok: false, code: "offline" });
    const other = watched({ where: "home", device: "BAUG", state: "online" });
    expect(await homeMovedIn(other, device, 1000)).toEqual({ ok: false, code: "elsewhere" });
  });

  it("is unavailable where nothing says which computer was approved", async () => {
    const watch = watched({ where: "home", device: "AQID", state: "online" });
    const mac = desktopComputerHome({ holdsHere: true, home: home([]), source: () => source(), watch: () => watch });
    expect(await mac.movedIn("MacBook Air")).toEqual({ ok: false, code: "unavailable" });
    const named = desktopComputerHome({ holdsHere: true, home: home([]), source: () => source(), watch: () => watch, joined: async () => device });
    expect(await named.movedIn("MacBook Air")).toEqual({ ok: true });
  });
});

describe("another computer, from a phone", () => {
  const approved = Uint8Array.of(1, 2, 3);
  /** The phone's side: the session's view, and the device the pairing's name turns into (what it was asked, kept for the test). */
  function phone(view: ReturnType<HomeWatch["view"]>, joined: Uint8Array | undefined) {
    const watch = watched(view);
    const asked: { computer: string; setUpAt: number | null }[] = [];
    const computer = anotherComputerHome({
      watch: () => watch,
      joined: async (name, setUpAt) => {
        asked.push({ computer: name, setUpAt });
        return joined;
      },
    });
    return { watch, asked, computer };
  }

  it("holds nothing itself, and resolves only once its own chain names the device the person approved, online", async () => {
    const { watch, asked, computer } = phone({ where: "cloud", state: "offline" }, approved);
    expect(computer.holdsHere).toBe(false);
    expect(await computer.takeIn(() => undefined)).toEqual({ ok: false, code: "unavailable" });
    let answer: HomeAnswer | undefined;
    const moved = computer.movedIn("MacBook Air on macOS 27", 1_000).then((a) => {
      answer = a;
    });
    await Promise.resolve();
    // the relay saying a home is online says nothing while the chain names none
    watch.set({ where: "cloud", state: "online" });
    // the chain names the approved device, still starting: not yet
    watch.set({ where: "home", device: "AQID", state: "starting" });
    await Promise.resolve();
    expect(answer).toBeUndefined();
    watch.set({ where: "home", device: "AQID", state: "online" });
    await moved;
    expect(answer).toEqual({ ok: true });
    expect(asked).toEqual([{ computer: "MacBook Air on macOS 27", setUpAt: 1_000 }]);
  });

  it("never says moved in when a different device took the Sylo in: the honest error instead", async () => {
    const { watch, computer } = phone({ where: "cloud", state: "offline" }, approved);
    const answer = computer.movedIn("MacBook Air on macOS 27");
    // another device of the account names itself in the head, online: never "lives on MacBook Air"
    watch.set({ where: "home", device: "BAUG", state: "online" });
    expect(await answer).toEqual({ ok: false, code: "elsewhere" });
    // and a chain that names it from the start answers so at once
    const already = phone({ where: "home", device: "BAUG", state: "online" }, approved);
    expect(await already.computer.movedIn("MacBook Air on macOS 27")).toEqual({ ok: false, code: "elsewhere" });
  });

  it("says nothing of a computer it can't tell apart, and is unavailable without the session's view", async () => {
    const unknown = phone({ where: "home", device: "AQID", state: "online" }, undefined);
    expect(await unknown.computer.movedIn("MacBook Air on macOS 27")).toEqual({ ok: false, code: "unknown" });
    const noView = anotherComputerHome({ watch: () => undefined, joined: async () => approved });
    expect(await noView.movedIn("MacBook Air on macOS 27")).toEqual({ ok: false, code: "unavailable" });
    expect(await anotherComputerMovedIn({}, "MacBook Air on macOS 27")).toEqual({ ok: false, code: "unavailable" });
  });

  it("is offline when the chain never names the device in time, so nothing is claimed", async () => {
    const { computer } = phone({ where: "cloud", state: "online" }, approved);
    const side = { watch: () => watched({ where: "cloud", state: "online" }), joined: async () => approved };
    expect(await anotherComputerMovedIn(side, "MacBook Air on macOS 27", null, 10)).toEqual({ ok: false, code: "offline" });
    expect(computer.holdsHere).toBe(false);
  });
});
