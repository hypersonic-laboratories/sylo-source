// The guide following a connection of the mailbox the person picked, where more than one is offered (./record `followConnect`, through ./tasks
// `mailProvider`): the second mailbox in the table is followed from under way to its end as the first is, so the creature says how it ended and the
// task is done by it. Driven through the real live connect source over a stand-in connect core, as ./record.test.ts drives the first.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { account, FakeConnectCore } from "../connect/fake-core";
import { LiveConnectors } from "../connect/live";

const GMAIL = { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };
const OUTLOOK = { id: "outlook", name: "Outlook", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };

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

let m: Awaited<ReturnType<typeof load>>;

/** The live source over a stand-in core that offers both mailboxes, followed the way the guide follows it: every state it shows, in order. */
function watched() {
  m.news.forgetGuideNews();
  m.onboarding.useOnboarding.getState().set({ guide: { connect: null, import: null } });
  const core = new FakeConnectCore({ status: "ready" });
  const source = new LiveConnectors(core, [GMAIL, OUTLOOK]);
  let following = false;
  source.subscribe(() => {
    const now = source.getState();
    following = m.record.followConnect(following, now);
    m.record.takeConnectors(now);
  });
  return { core, source, following: () => following };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  m = await load();
});

describe("connecting the second mailbox from the guide", () => {
  it("is followed while it is under way, and marks the task done by its address", async () => {
    const { core, source, following } = watched();
    source.connect("outlook", "draft");
    core.phase("consent");
    expect(following()).toBe(true);
    core.endConnect({ kind: "connected", connection: "conn-1", level: "draft" }, [account("conn-1", "outlook", "juno@outlook.example")]);
    await flush();
    expect(following()).toBe(false);
    expect(m.guide()?.connect).toBe("connected");
    expect(m.news.guideNews()?.news).toEqual({ kind: "connected", address: "juno@outlook.example" });
  });

  it.each([
    [{ kind: "cancelled" } as const, "cancelled"],
    [{ kind: "expired" } as const, "expired"],
    [{ kind: "failed", code: "unavailable" } as const, "failed"],
  ])("says how it ended without one (%o) once, and leaves the task open", async (outcome, end) => {
    const { core, source, following } = watched();
    source.connect("outlook", "draft");
    core.phase("consent");
    core.endConnect(outcome);
    // the attempt has gone and its end isn't shown yet: still followed
    expect(following()).toBe(true);
    await flush();
    expect(following()).toBe(false);
    expect(m.news.guideNews()).toEqual({ seq: 1, news: { kind: "connect-ended", end } });
    expect(m.guide()?.connect).toBeNull();
    // the other mailbox, picked next, is followed the same way
    source.connect("gmail", "draft");
    core.phase("consent");
    expect(following()).toBe(true);
    core.endConnect({ kind: "declined" });
    await flush();
    expect(m.news.guideNews()).toEqual({ seq: 2, news: { kind: "connect-ended", end: "declined" } });
  });
});
