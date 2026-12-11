// What the guide takes into the device's record from the live sources, and what it tells the creature: driven through the real live
// connect source (features/onboarding/connect/live.ts) over a stand-in connect core, and through the onboarding store itself.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NotedImport } from "../../mepedia/noted/source";
import { account, FakeConnectCore } from "../connect/fake-core";
import { LiveConnectors } from "../connect/live";
import type { ConnectorsState } from "../connect/source";

const GMAIL = { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };

async function load() {
  vi.resetModules();
  vi.doMock("@/api/config", () => ({ MOCK: false }));
  // the name and look sync (auth/profile.ts) is not under test here, and under the app's alias it loads the session and this store again after the modules are reset
  vi.doMock("../../../state/profile-sync", () => ({ loadProfileSync: async () => ({ syncProfile: () => {} }) }));
  vi.doMock("@/release", () => import("../../../release"));
  vi.doMock("@/session/session", () => import("../../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("../path"));
  vi.doMock("../../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    const values = new Map<string, string>();
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => values.get(name) ?? null,
        setItem: (name: string, value: string) => void values.set(name, value),
        removeItem: (name: string) => void values.delete(name),
      })),
    };
  });
  const onboarding = await import("../../../state/onboarding");
  const record = await import("./record");
  const news = await import("./news");
  return { onboarding, record, news, guide: () => onboarding.useOnboarding.getState().guide };
}

type Loaded = Awaited<ReturnType<typeof load>>;
let m: Loaded;

/** The guide due. Nothing on the walk starts it any more (it is off the path), so its record is made as a typed address would. */
function due() {
  m.news.forgetGuideNews();
  m.onboarding.useOnboarding.getState().set({ guide: { connect: null, import: null } });
}

/** The live source over a stand-in core, followed the way the guide follows it: every state it shows, in order. */
function watched() {
  const core = new FakeConnectCore({ status: "ready" });
  const source = new LiveConnectors(core, [GMAIL]);
  let following = false;
  const seen: ConnectorsState[] = [];
  source.subscribe(() => {
    const now = source.getState();
    seen.push(now);
    following = m.record.followConnect(following, now);
    m.record.takeConnectors(now);
  });
  return { core, source, seen, following: () => following };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function run(batch: string, came: number, kind: "done" | "sending" = "done"): NotedImport {
  const base = { batch, from: "claude" as const, lines: came, answered: came, came, same: 0, leftOut: 0, read: { skipped: 0, split: 0, over: 0 } };
  return kind === "done" ? { ...base, kind, rest: 0 } : { ...base, kind };
}

beforeEach(async () => {
  m = await load();
});

describe("connecting from the guide", () => {
  it("marks the task done when the connection is made, and thanks them once, by the address once it is listed", async () => {
    due();
    const { core, source, following } = watched();
    source.connect("gmail", "draft");
    core.phase("consent");
    expect(following()).toBe(true);
    expect(m.guide()?.connect).toBeNull();
    core.endConnect({ kind: "connected", connection: "conn-1", level: "draft" }, [account("conn-1", "gmail", "juno@example.com")]);
    await flush();
    expect(m.guide()?.connect).toBe("connected");
    expect(following()).toBe(false);
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "connected", address: "juno@example.com" } });
  });

  it.each([
    [{ kind: "declined" } as const, "declined"],
    [{ kind: "cancelled" } as const, "cancelled"],
    [{ kind: "expired" } as const, "expired"],
    [{ kind: "failed", code: "unavailable" } as const, "failed"],
  ])("says a connection that ended without one (%o) once, after the attempt goes, and leaves the task open", async (outcome, end) => {
    due();
    const { core, source, following } = watched();
    source.connect("gmail", "draft");
    core.phase("consent");
    core.endConnect(outcome);
    // the attempt has gone and its end isn't shown yet: still followed
    expect(following()).toBe(true);
    expect(m.news.guideNews()).toBeUndefined();
    await flush();
    expect(following()).toBe(false);
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "connect-ended", end } });
    expect(m.guide()?.connect).toBeNull();
    // the next try works
    source.connect("gmail", "draft");
    core.endConnect({ kind: "connected", connection: "conn-2", level: "draft" }, [account("conn-2", "gmail", "a@example.com")]);
    await flush();
    expect(m.guide()?.connect).toBe("connected");
    expect(m.news.guideNews()?.news).toEqual({ kind: "connected", address: "a@example.com" });
  });

  it("takes an email already listed as connected (a page that went out and came back, the result arriving with the next read)", () => {
    due();
    const { core, source } = watched();
    expect(source.getState().accounts).toEqual([]);
    core.set({ accounts: [account("conn-9", "gmail", "back@example.com")] });
    expect(m.guide()?.connect).toBe("connected");
    expect(m.news.guideNews()?.news).toEqual({ kind: "connected", address: "back@example.com" });
  });

  it("opens the task again when the account goes elsewhere, once the accounts are read; never on a read not made or failed", async () => {
    due();
    const { core, source } = watched();
    source.connect("gmail", "draft");
    core.endConnect({ kind: "connected", connection: "conn-1", level: "draft" }, [account("conn-1", "gmail", "juno@example.com")]);
    await flush();
    expect(m.guide()?.connect).toBe("connected");
    // a read that is under way or failed says nothing of the account
    core.set({ status: "loading", accounts: [] });
    expect(m.guide()?.connect).toBe("connected");
    core.set({ status: "unavailable" });
    expect(m.guide()?.connect).toBe("connected");
    // read, and gone (disconnected in Settings on another device): the task is open again, the skip and the import untouched
    m.record.takeImport(run("b1", 2));
    core.set({ status: "ready", accounts: [] });
    expect(m.guide()).toEqual({ connect: null, import: { notes: 2, batches: ["b1"] } });
    // connected again: done again, and thanked again
    core.set({ accounts: [account("conn-2", "gmail", "juno@example.com")] });
    expect(m.guide()?.connect).toBe("connected");
    expect(m.news.guideNews()?.news).toEqual({ kind: "connected", address: "juno@example.com" });
  });

  it("says nothing of a state it didn't see under way, and nothing of a lapsed account", () => {
    due();
    const { core } = watched();
    core.set({ accounts: [account("conn-3", "gmail", "old@example.com", { lapsed: true })] });
    expect(m.guide()?.connect).toBeNull();
    expect(m.news.guideNews()).toBeUndefined();
  });
});

describe("importing from the guide", () => {
  it("counts an import with notes once, however often it is seen, and tells the creature once", () => {
    due();
    expect(m.record.takeImport(run("b1", 9, "sending"))).toBe(false);
    expect(m.record.takeImport(run("b1", 9))).toBe(true);
    expect(m.record.takeImport(run("b1", 9))).toBe(false);
    expect(m.guide()?.import).toEqual({ notes: 9, batches: ["b1"] });
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "imported", notes: 9 } });
    expect(m.record.takeImport(run("b2", 0))).toBe(false);
    expect(m.record.takeImport(undefined)).toBe(false);
    expect(m.news.guideNews()?.seq).toBe(1);
  });
});

describe("leaving the import page opened from the guide", () => {
  /** Mepedia's import source, as much of it as leaving the page touches. */
  function brings(importing: NotedImport | undefined) {
    const settled: number[] = [];
    let now = importing;
    const source = {
      getState: () => ({ importing: now }),
      does: {
        settleImport: () => {
          settled.push(1);
          now = undefined;
        },
      },
    };
    return { source, settled: () => settled.length };
  }

  it("counts an ended import with notes and lets it go, whichever way the page was left", () => {
    due();
    const b = brings(run("b1", 5));
    m.record.leaveImport(b.source);
    expect(m.guide()?.import).toEqual({ notes: 5, batches: ["b1"] });
    expect(m.news.guideNews()?.news).toEqual({ kind: "imported", notes: 5 });
    expect(b.settled()).toBe(1);
    // left again (the back button, then the page unmounting): nothing more
    m.record.leaveImport(b.source);
    expect(b.settled()).toBe(1);
    expect(m.news.guideNews()?.seq).toBe(1);
  });

  it("tells the creature an import of nothing new, lets it go, and leaves the task open", () => {
    due();
    const b = brings(run("b2", 0));
    m.record.leaveImport(b.source);
    expect(m.guide()?.import).toBeNull();
    expect(m.news.guideNews()?.news).toEqual({ kind: "import-nothing" });
    expect(b.settled()).toBe(1);
  });

  it("leaves an import on its way, or none, as it is: the guide follows it", () => {
    due();
    for (const importing of [run("b3", 4, "sending"), undefined]) {
      const b = brings(importing);
      m.record.leaveImport(b.source);
      expect(b.settled()).toBe(0);
    }
    expect(m.guide()?.import).toBeNull();
    expect(m.news.guideNews()).toBeUndefined();
  });
});

describe("the filing after the guide's import, and the globe being born from it", () => {
  type Labels = NonNullable<NotedImport["labels"]>;
  const filed = (inUse: number): Labels => ({ kind: "done", count: 9, subjects: inUse, inUse, missed: 0 });
  const withLabels = (labels: Labels | undefined, about?: NotedImport["about"]): NotedImport => ({
    ...run("b1", 9),
    ...(labels ? { labels } : {}),
    ...(about ? { about } : {}),
  });
  /** Mepedia's import source, changing as a filing goes. */
  function brings(first: NotedImport | undefined) {
    let now = first;
    let settled = 0;
    const source = {
      getState: () => ({ importing: now }),
      does: {
        settleImport: () => {
          settled++;
          now = undefined;
        },
      },
    };
    return { source, set: (next: NotedImport | undefined) => void (now = next), settled: () => settled };
  }

  it("owes the globe once a filing names someone, and says nothing more: the moment is the reaction", () => {
    due();
    m.record.takeImport(withLabels({ kind: "filing" }));
    expect(m.guide()?.globe).toBeUndefined();
    m.record.takeImport(withLabels(filed(7)));
    expect(m.guide()?.globe).toBe("due");
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "imported", notes: 9 } });
  });

  it("says once, plainly, that a filing named no one or failed; no globe, and the task stays done", () => {
    for (const [labels, news] of [
      [filed(0), "filed-nothing"],
      [{ kind: "failed", why: "busy" }, "filing-failed"],
    ] as const) {
      due();
      m.record.takeImport(withLabels(labels));
      m.record.takeImport(withLabels(labels));
      expect(m.guide()?.globe).toBe(news === "filed-nothing" ? "nothing" : "failed");
      expect(m.guide()?.import).toEqual({ notes: 9, batches: ["b1"] });
      expect(m.news.guideNews()).toEqual({ seq: 2, news: { kind: news } });
      m.onboarding.leftGuide();
    }
  });

  it("plays once: born for good the moment it begins, so a quit mid-way (a relaunch) never replays it", async () => {
    due();
    m.record.takeImport(withLabels(filed(3)));
    expect(m.onboarding.guideBorn()).toBe(true);
    expect(m.guide()?.globe).toBe("born");
    expect(m.onboarding.guideBorn()).toBe(false);
    // a filing again after it, of anything, owes nothing more
    m.record.takeImport(withLabels(filed(5)));
    m.record.takeImport(withLabels({ kind: "failed", why: "busy" }));
    expect(m.guide()?.globe).toBe("born");
    // the record is what survives a quit: a relaunch reads it back with the import done and the globe born, and the guide still due
    const stored = m.onboarding.useOnboarding.getState();
    expect(stored.guide).toEqual({ connect: null, import: { notes: 9, batches: ["b1"] }, globe: "born" });
    expect(m.onboarding.onboardingFacts().guideDue).toBe(true);
  });

  it("is never owed after the guide, on a device the guide never was, or for an import the guide didn't count", async () => {
    m.record.takeImport(withLabels(filed(3)));
    expect(m.guide()).toBeNull();
    expect(m.onboarding.guideBorn()).toBe(false);
    due();
    // nothing came in: never counted, so its filing is nothing to the guide
    m.record.takeImport({ ...withLabels(filed(3)), came: 0 });
    expect(m.guide()?.globe).toBeUndefined();
    m.onboarding.leftGuide();
    m.record.takeImport(withLabels(filed(3)));
    expect(m.guide()).toBeNull();
  });

  it("holds the import while it's being filed when the page is left, and lets it go once the filing has ended and been heard", async () => {
    due();
    const b = brings(withLabels({ kind: "filing" }));
    m.record.leaveImport(b.source);
    expect(b.settled()).toBe(0);
    expect(m.guide()?.import).toEqual({ notes: 9, batches: ["b1"] });
    // the guide follows it: still filing, nothing let go of
    m.record.followImport(b.source);
    await flush();
    expect(b.settled()).toBe(0);
    b.set(withLabels(filed(4)));
    m.record.followImport(b.source);
    expect(m.guide()?.globe).toBe("due");
    await flush();
    expect(b.settled()).toBe(1);
  });

  it("holds it too while a file's own subjects are still being filed, before your Sylo's filing starts", async () => {
    due();
    const b = brings(withLabels(undefined, { count: 3, filed: 1, failed: 0 }));
    m.record.leaveImport(b.source);
    expect(b.settled()).toBe(0);
    b.set(withLabels(undefined, { count: 3, filed: 3, failed: 0 }));
    m.record.followImport(b.source);
    await flush();
    // what follows is done (an older Sylo files nothing): let go of
    expect(b.settled()).toBe(1);
  });

  it("never lets go of an import it wasn't holding, or a newer one than it held", async () => {
    due();
    const b = brings(withLabels(filed(2)));
    m.record.followImport(b.source);
    await flush();
    expect(b.settled()).toBe(0);
    const held = brings(withLabels({ kind: "filing" }));
    m.record.leaveImport(held.source);
    held.set({ ...withLabels(filed(2)), batch: "b2" });
    m.record.followImport(held.source);
    await flush();
    expect(held.settled()).toBe(0);
  });
});

describe("skipping", () => {
  it("tells the creature of a skip once, and never skips a task done", () => {
    due();
    m.record.skip("connect");
    m.record.skip("connect");
    expect(m.guide()?.connect).toBe("skipped");
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "skipped", task: "connect" } });
    m.record.takeImport(run("b1", 2));
    m.record.skip("import");
    expect(m.guide()?.import).toEqual({ notes: 2, batches: ["b1"] });
    expect(m.news.guideNews()?.news).toEqual({ kind: "imported", notes: 2 });
  });
});

describe("Make it yours gone on from again", () => {
  it("keeps the guide's progress: Make it yours asked again (the profile lost) never starts the guide over", () => {
    due();
    m.record.skip("connect");
    m.record.takeImport(run("b1", 3));
    m.news.tellGuide({ kind: "imported", notes: 3 });
    // the walk sent them back to Make it yours (on the account, no profile: path.ts), which starts no guide
    m.onboarding.madeItYours();
    expect(m.guide()).toEqual({ connect: "skipped", import: { notes: 3, batches: ["b1"] } });
    // the same guide, so what it was told still stands
    expect(m.news.guideNews()?.news).toEqual({ kind: "imported", notes: 3 });
  });
});

describe("what the creature was told", () => {
  it("is no news once the guide is finished (Done for now)", () => {
    due();
    m.record.skip("connect");
    expect(m.news.guideNews()?.news).toEqual({ kind: "skipped", task: "connect" });
    m.onboarding.leftGuide();
    expect(m.news.guideNews()).toBeUndefined();
  });

  it("is no news to a new guide: a session that ended mid-guide never hands its address to the next account's guide", () => {
    due();
    m.news.tellGuide({ kind: "connected", address: "old@example.com" });
    // the session ends (auth/endSession.ts resets the store); a new account, on this phone, in the same run of the app, makes its Sylo
    m.onboarding.useOnboarding.getState().reset();
    due();
    expect(m.news.guideNews()).toBeUndefined();
  });
});

describe("where the guide isn't due", () => {
  it("moves nothing and tells nothing: finished, or never due on this device", async () => {
    for (const finish of [false, true]) {
      m = await load();
      if (finish) {
        due();
        m.onboarding.leftGuide();
      }
      const { core } = watched();
      m.record.skip("import");
      m.record.takeImport(run("b1", 9));
      core.set({ accounts: [account("conn-1", "gmail", "a@example.com")] });
      expect(m.guide()).toBeNull();
      expect(m.news.guideNews()).toBeUndefined();
    }
  });
});
