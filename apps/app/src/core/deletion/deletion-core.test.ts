// When the deletion's core reads the deletion: on its timer, a minute apart from the moment a deletion is asked for or read, and at once when
// any of the app's calls is refused 401 (backend API spec, rule 124). The device and the backend are stood in for, so only the timing is
// under test; the checks and the erasing are deletion.test.ts's, against the real crypto core.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRefusals } from "../auth/refusals.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type DeletingDevice, DeletionCore, type DeletionSource } from "./deletion-core.ts";

const ORIGIN = "https://api.example.com";
const NOW = Date.UTC(2026, 9, 14, 23, 43, 0);
const WAIT_MS = 7 * 24 * 60 * 60_000;
const MINUTE = 60_000;
const ACCOUNT = new Uint8Array(32).fill(3);

/** The backend's deletion route as the core reaches it: one deletion at most, and every request refused 401 once the purge is done or the session has ended. */
interface Backend {
  deletion: { readonly requested: number; readonly due: number } | undefined;
  purged: boolean;
  /** The session ended some other way: the account is still there. */
  ended: boolean;
  /** What the backend answers when asked whether the account was purged, where it isn't its record: it out of reach, or one that has no such route. */
  word: (() => Response) | undefined;
  /** The headers each of those asks carried. */
  asked: Record<string, string>[];
  reads: number;
  /** While true, a read's answer (the deletion as it stood when the read arrived) waits in `held` until the test lets it go. */
  holding: boolean;
  held: (() => void)[];
}

const device: DeletingDevice = {
  account: () => ACCOUNT,
  presenceRequestProof: async () => ({ ok: true, proof: new Uint8Array([1, 2, 3]) }),
  checkDeletionProof: () => ({ ok: true, device: new Uint8Array(16) }),
  adoptChain: async () => false,
};

function answer(backend: Backend): Response {
  const held = backend.deletion;
  return Response.json(
    held === undefined
      ? {}
      : { deletion: { ...held, device: encodeBase64url(new Uint8Array(16)), proof: encodeBase64url(new Uint8Array([1, 2, 3])), started: false } },
  );
}

function setUp(refusals = new SessionRefusals(), on: DeletingDevice = device) {
  const backend: Backend = { deletion: undefined, purged: false, ended: false, word: undefined, asked: [], reads: 0, holding: false, held: [] };
  const fetchFn = refusals.watching(async (url: string, init: RequestInit) => {
    if (url === `${ORIGIN}/v1/purged/${encodeBase64url(ACCOUNT)}`) {
      backend.asked.push((init.headers ?? {}) as Record<string, string>);
      return backend.word?.() ?? Response.json({ purged: backend.purged });
    }
    if (backend.purged || backend.ended) {
      return Response.json({ error: "unauthenticated" }, { status: 401 });
    }
    if (init.method === "POST") {
      backend.deletion ??= { requested: Date.now(), due: Date.now() + WAIT_MS };
    } else if (init.method === "DELETE") {
      backend.deletion = undefined;
      return Response.json({});
    } else {
      backend.reads += 1;
      if (backend.holding) {
        const answered = answer(backend);
        return new Promise<Response>((resolve) => backend.held.push(() => resolve(answered)));
      }
    }
    return answer(backend);
  });
  const erase = vi.fn(async () => undefined);
  const onDeleted = vi.fn();
  const source: DeletionSource = {
    target: { origin: ORIGIN, backendToken: async () => "token", fetch: fetchFn },
    device: async () => on,
    account: async () => encodeBase64url(ACCOUNT),
    erase,
    onDeleted,
    refusals,
    store: memoryStore(),
  };
  const core = new DeletionCore(source);
  /** Another of the app's calls, such as the Unlock Log's, answered 401, as every call is after the purge. */
  const refusedElsewhere = () => refusals.watching(async () => Response.json({ error: "unauthenticated" }, { status: 401 }))(`${ORIGIN}/v1/unlock-log`, {});
  /** The app opened again on the same phone, its sign-in still kept. */
  const relaunched = () => new DeletionCore(source);
  return { backend, core, relaunched, erase, onDeleted, refusedElsewhere };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("when the deletion's core reads", () => {
  it("reads every quarter hour while nothing waits, and every minute from the moment a deletion is asked for here", async () => {
    const { backend, core } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect([backend.reads, core.getSnapshot().status]).toEqual([1, "none"]);
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(backend.reads).toBe(1);

    expect(await core.ask()).toEqual({ ok: true });
    expect(core.getSnapshot()).toMatchObject({ status: "pending", due: NOW + 14 * MINUTE + WAIT_MS });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(backend.reads).toBe(2);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(backend.reads).toBe(3);

    // Cancelled, it goes back to the quarter hour.
    expect(await core.cancel()).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(backend.reads).toBe(3);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(backend.reads).toBe(4);
    core.dispose();
  });

  it("reads every minute once it reads a deletion another device asked for", async () => {
    const { backend, core } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    backend.deletion = { requested: Date.now(), due: Date.now() + WAIT_MS };
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    expect([backend.reads, core.getSnapshot().status]).toEqual([2, "pending"]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(backend.reads).toBe(3);
    core.dispose();
  });

  it("reads at once when any call is refused 401, and so lands where the purge leaves it without waiting for its timer", async () => {
    const { backend, core, erase, onDeleted, refusedElsewhere } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(await core.ask()).toEqual({ ok: true });
    const due = NOW + WAIT_MS;

    // The wait ends and the purge begins between two of the timer's reads.
    vi.setSystemTime(due + 1000);
    backend.purged = true;
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.getSnapshot()).toEqual({ status: "deleted" });
    expect(erase).toHaveBeenCalledExactlyOnceWith(encodeBase64url(ACCOUNT));
    expect(onDeleted).toHaveBeenCalledOnce();

    // Deleted, it reads no more, on a refusal or on a timer.
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(onDeleted).toHaveBeenCalledOnce();
    core.dispose();
  });

  it("erases nothing on a 401 alone: without a deletion this device checked, whose wait has ended, the read only says it doesn't know", async () => {
    const { backend, core, erase, onDeleted, refusedElsewhere } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(0);
    expect([backend.reads, core.getSnapshot().status]).toEqual([2, "none"]);

    // A deletion kept here whose wait hasn't ended: the session ended some other way.
    expect(await core.ask()).toEqual({ ok: true });
    backend.purged = true;
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.getSnapshot()).toEqual({ status: "unknown" });
    expect(erase).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    core.dispose();
  });

  it("erases nothing when the backend has no record of the purge: a cancel this phone missed, then a session that ended", async () => {
    const { backend, core, erase, onDeleted, refusedElsewhere } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(await core.ask()).toEqual({ ok: true });
    // Offline from here: another device keeps the account, the wait would have ended, and this session lapses.
    vi.setSystemTime(NOW + WAIT_MS + 1000);
    backend.ended = true;
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.getSnapshot()).toEqual({ status: "unknown" });
    expect(erase).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    // Asked with the account's id alone: there is no session to show.
    expect(backend.asked.map((headers) => Object.keys(headers).map((name) => name.toLowerCase()))).toEqual([expect.not.arrayContaining(["authorization"])]);
    core.dispose();
  });

  it("asks again a minute on when the backend doesn't say, in an app opened only after the purge too", async () => {
    const { backend, core, relaunched, erase } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(await core.ask()).toEqual({ ok: true });
    core.dispose();
    vi.setSystemTime(NOW + WAIT_MS + 1000);
    backend.purged = true;
    backend.word = () => Response.error();
    const next = relaunched();
    next.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(erase).not.toHaveBeenCalled();
    backend.word = undefined;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(erase).toHaveBeenCalledExactlyOnceWith(encodeBase64url(ACCOUNT));
    expect(next.getSnapshot()).toEqual({ status: "deleted" });
    next.dispose();
  });

  it.each([
    ["is out of reach", () => Response.error()],
    ["has no such route yet", () => Response.json({ error: "not_found" }, { status: 404 })],
    ["answers something else", () => Response.json({ purged: "yes" })],
  ])("erases nothing while the backend %s, and does once it says the account was purged", async (_when, word) => {
    const { backend, core, erase, onDeleted } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(await core.ask()).toEqual({ ok: true });
    vi.setSystemTime(NOW + WAIT_MS + 1000);
    backend.purged = true;
    backend.word = word;
    await core.refresh();
    expect(erase).not.toHaveBeenCalled();
    // Still waiting on it, so asked again a minute on.
    expect(core.getSnapshot().status).toBe("pending");
    backend.word = undefined;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(core.getSnapshot()).toEqual({ status: "deleted" });
    expect(erase).toHaveBeenCalledExactlyOnceWith(encodeBase64url(ACCOUNT));
    expect(onDeleted).toHaveBeenCalledOnce();
    core.dispose();
  });

  it("hears no refusal once disposed", async () => {
    const { backend, core, refusedElsewhere } = setUp();
    core.start();
    await vi.advanceTimersByTimeAsync(0);
    core.dispose();
    await refusedElsewhere();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(backend.reads).toBe(1);
  });
});

describe("a read that crosses an ask or a cancel", () => {
  it("answered after Keep my account, never puts the cancelled deletion back on screen", async () => {
    const { backend, core } = setUp();
    expect(await core.ask()).toEqual({ ok: true });
    // the minute's read goes while the deletion still stands, and its answer comes back after the cancel landed
    backend.holding = true;
    const read = core.refresh();
    await vi.advanceTimersByTimeAsync(0);
    backend.holding = false;
    expect(await core.cancel()).toEqual({ ok: true });
    expect(core.getSnapshot().status).toBe("none");
    backend.held.shift()?.();
    await read;
    expect(core.getSnapshot().status).toBe("none");
    core.dispose();
  });

  it("answered after Delete, never takes the deletion just asked for off the screen", async () => {
    const { backend, core } = setUp();
    backend.holding = true;
    const read = core.refresh();
    await vi.advanceTimersByTimeAsync(0);
    backend.holding = false;
    expect(await core.ask()).toEqual({ ok: true });
    expect(core.getSnapshot().status).toBe("pending");
    backend.held.shift()?.();
    await read;
    expect(core.getSnapshot().status).toBe("pending");
    core.dispose();
  });

  it("while Face ID is up, keeps the ask in progress, so the hold doesn't come back to be held twice", async () => {
    let check: (() => void) | undefined;
    const slow: DeletingDevice = {
      ...device,
      presenceRequestProof: () => new Promise((resolve) => (check = () => resolve({ ok: true, proof: new Uint8Array([1, 2, 3]) }))),
    };
    const { core } = setUp(new SessionRefusals(), slow);
    const asked = core.ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.getSnapshot().busy).toBe("asking");
    await core.refresh();
    expect(core.getSnapshot().busy).toBe("asking");
    check?.();
    expect(await asked).toEqual({ ok: true });
    expect(core.getSnapshot()).toMatchObject({ status: "pending" });
    expect(core.getSnapshot().busy).toBeUndefined();
    core.dispose();
  });

  it("hands on the groups only once the person's check passed, and asks nothing when some couldn't be (chats spec, rule 47)", async () => {
    const order: string[] = [];
    const checked: DeletingDevice = {
      ...device,
      presenceRequestProof: async () => {
        order.push("check");
        return { ok: true, proof: new Uint8Array([1, 2, 3]) };
      },
    };
    const { backend, core } = setUp(new SessionRefusals(), checked);
    expect(
      await core.ask(async () => {
        order.push("hand on");
        return false;
      }),
    ).toEqual({ ok: false, problem: "groups_unreached" });
    expect(order).toEqual(["check", "hand on"]);
    // nothing was asked of the backend
    expect(backend.deletion).toBeUndefined();
    // a check the person cancelled hands nothing on
    const cancelled: DeletingDevice = { ...device, presenceRequestProof: async () => ({ ok: false, reason: "cancelled" }) };
    let handed = false;
    const other = setUp(new SessionRefusals(), cancelled).core;
    await other.ask(async () => {
      handed = true;
      return true;
    });
    expect(handed).toBe(false);
    // handed on, the deletion is asked for
    expect(await core.ask(async () => true)).toEqual({ ok: true });
    core.dispose();
    other.dispose();
  });
});
