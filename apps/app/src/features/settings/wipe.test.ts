// Delete account, as the app does it (./wipe `wipePod` in a build with a backend): the server first, then the phone check's sign-out,
// then this device's own session, without navigating; a delete the server didn't make throws and touches nothing here. Data controls
// draws other things beside the hold now; this is what the hold still does. Everything outside the function is stood in for.
import { beforeEach, describe, expect, it, vi } from "vitest";

const far = vi.hoisted(() => ({
  calls: [] as string[],
  mock: false,
  deleteFails: undefined as undefined | { code?: string },
  signOutFails: false,
}));

vi.mock("@/api", () => ({
  api: {
    deleteMe: () => {
      far.calls.push("deleteMe");
      return far.deleteFails === undefined ? Promise.resolve() : Promise.reject(far.deleteFails);
    },
  },
  get MOCK() {
    return far.mock;
  },
}));
vi.mock("@/auth/driver", () => ({
  phoneDriver: {
    signOut: () => {
      far.calls.push("signOut");
      return far.signOutFails ? Promise.reject(new Error("no network")) : Promise.resolve();
    },
  },
}));
vi.mock("@/auth/endSession", () => ({
  endSession: (how: unknown) => {
    far.calls.push(`endSession ${JSON.stringify(how)}`);
    return Promise.resolve();
  },
}));

/** A sample store, as far as the sample wipe reads and clears one: every clearing is noted. */
const sampleStore = (name: string, state: Record<string, unknown>) => ({
  getState: () => ({
    ...state,
    load: (what: string) => far.calls.push(`${name}.load ${what}`),
    reset: () => far.calls.push(`${name}.reset`),
  }),
  setState: () => far.calls.push(`${name}.setState`),
});
vi.mock("@/features/chat/store", () => ({ turnNeedsYou: () => false, useChat: sampleStore("chat", { items: [] }) }));
vi.mock("@/features/mepedia/store", () => ({ useMepedia: sampleStore("mepedia", { pages: [] }) }));
vi.mock("@/features/onboarding/connect/connectors", () => ({ useConnectors: sampleStore("connectors", { connections: {} }) }));
vi.mock("@/features/sylo/ways", () => ({ useWays: sampleStore("ways", { ways: [] }) }));
vi.mock("@/features/things/store", () => ({ useThings: sampleStore("things", { things: [] }) }));
vi.mock("@/features/vault/pod", () => ({ resetPod: () => far.calls.push("resetPod") }));
vi.mock("@/features/vault/store", () => ({ useVault: sampleStore("vault", { logins: [], cards: [] }) }));
vi.mock("@/state/onboarding", () => ({ sentenceCase: (name: string) => name }));
vi.mock("./messaging", () => ({ useChannels: sampleStore("channels", { links: {} }) }));

const { useWipe, wipePod } = await import("./wipe");

beforeEach(() => {
  far.calls = [];
  far.mock = false;
  far.deleteFails = undefined;
  far.signOutFails = false;
  useWipe.setState({ undoable: null, wipedAt: null, generation: 0 });
});

describe("Delete account, in a build with a backend", () => {
  it("deletes on the server first, then signs out of the phone check, then ends this device's session without navigating", async () => {
    await wipePod();
    expect(far.calls).toEqual(["deleteMe", "signOut", 'endSession {"remote":false,"navigate":false}']);
  });

  it("throws what the server said and touches nothing on this device when the account wasn't deleted", async () => {
    for (const failure of [{ code: "unavailable" }, { code: "network" }, { code: "server" }, {}]) {
      far.calls = [];
      far.deleteFails = failure;
      await expect(wipePod()).rejects.toBe(failure);
      expect(far.calls).toEqual(["deleteMe"]);
    }
  });

  it("goes on when the session was already gone at the server: there is nothing left there to delete", async () => {
    far.deleteFails = { code: "unauthorized" };
    await wipePod();
    expect(far.calls).toEqual(["deleteMe", "signOut", 'endSession {"remote":false,"navigate":false}']);
  });

  it("still ends this device's session when the phone check's sign-out fails", async () => {
    far.signOutFails = true;
    await wipePod();
    expect(far.calls).toEqual(["deleteMe", "signOut", 'endSession {"remote":false,"navigate":false}']);
  });

  it("never touches a sample store, and holds nothing for an Undo: a deletion that happened can't be taken back", async () => {
    await wipePod();
    expect(far.calls.filter((call) => /\.(?:load|reset|setState)|resetPod/.test(call))).toEqual([]);
    expect(useWipe.getState().undoable).toBeNull();
  });
});

describe("the sample wipe, in the sample-data build alone", () => {
  it("asks the server nothing and ends no session: it clears the sample stores and holds them for Undo", () => {
    far.mock = true;
    expect(wipePod()).toBeUndefined();
    expect(far.calls.filter((call) => /deleteMe|signOut|endSession/.test(call))).toEqual([]);
    expect(far.calls).toContain("mepedia.load empty");
    expect(far.calls).toContain("chat.reset");
    expect(useWipe.getState().undoable?.message).toBe("Wiped your pod");
  });
});
