// The name and look send (auth/profile.ts) is loaded and run when the onboarding store changes. When it cannot be (its module is not there, or its stores
// are not yet: a launch's lazy import outliving the module graph it was made in), that must not surface as a rejection nothing handles (it once failed
// a whole test run, "Cannot read properties of undefined (reading 'getState')" from pushNow, while every test passed), and the change is not lost:
// nothing waits on the device until the send has handed it to the session, so it is made again.
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("./storage", async () => {
  const { createJSONStorage } = await import("zustand/middleware");
  return {
    zustandStorage: createJSONStorage(() => ({
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: (k: string, v: string) => void disk.set(k, v),
      removeItem: (k: string) => void disk.delete(k),
    })),
  };
});

vi.mock("@/api/config", () => ({ MOCK: false }));

const loads = vi.hoisted(() => ({ loaded: 0, synced: 0, loadFails: 0, syncFails: 0 }));
const reports = vi.hoisted(() => [] as unknown[]);
vi.mock("./profile-sync", () => ({
  loadProfileReport: async () => ({ reportProfileFailure: (error: unknown) => void reports.push(error) }),
  loadProfileSync: async () => {
    loads.loaded += 1;
    if (loads.loadFails > 0) {
      loads.loadFails -= 1;
      throw new Error("the module did not load");
    }
    return {
      syncProfile: () => {
        loads.synced += 1;
        if (loads.syncFails > 0) {
          loads.syncFails -= 1;
          throw new TypeError("Cannot read properties of undefined (reading 'getState')");
        }
      },
    };
  },
}));

import { useSession } from "@/session/session";
import { useOnboarding } from "./onboarding";

const unhandled: unknown[] = [];
process.on("unhandledRejection", (reason: unknown) => void unhandled.push(reason));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
let name = 0;
/** A change of the person's to the store: the send is made. */
const change = () => useOnboarding.setState({ agentName: `Pip${(name += 1)}` });
/** The session does something (a connection, what your Sylo holds heard). */
const sessionMoves = () => useSession.setState({});

beforeEach(async () => {
  await settle();
  unhandled.length = 0;
  reports.length = 0;
  Object.assign(loads, { loaded: 0, synced: 0, loadFails: 0, syncFails: 0 });
});

describe("the name and look send, when it cannot be made", () => {
  it("ends quietly when the send throws", async () => {
    loads.syncFails = 1;
    change();
    await vi.waitFor(() => expect(loads.synced).toBe(1));
    await settle();
    expect(unhandled).toEqual([]);
    // it is quiet to the person, not to the error tracker
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeInstanceOf(TypeError);
  });

  it("tells the error tracker when the module did not load", async () => {
    loads.loadFails = 1;
    change();
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({ message: "the module did not load" });
  });

  it("is made again at the next thing the session does, whether the module did not load or the send threw before it handed the change over", async () => {
    for (const failure of ["loadFails", "syncFails"] as const) {
      loads[failure] = 1;
      change();
      await vi.waitFor(() => expect(loads.loaded).toBe(1));
      await settle();
      expect(loads.synced).toBe(failure === "syncFails" ? 1 : 0);
      sessionMoves();
      await vi.waitFor(() => expect(loads.synced).toBe(failure === "syncFails" ? 2 : 1));
      await settle();
      expect(unhandled).toEqual([]);
      // it got through: the session moving again makes nothing more
      const done = loads.loaded;
      sessionMoves();
      await settle();
      expect(loads.loaded).toBe(done);
      Object.assign(loads, { loaded: 0, synced: 0 });
    }
  });

  it("is made again at the next change of the store when the last one did not get through", async () => {
    loads.loadFails = 1;
    change();
    await vi.waitFor(() => expect(loads.loaded).toBe(1));
    await settle();
    change();
    await vi.waitFor(() => expect(loads.synced).toBe(1));
  });
});
