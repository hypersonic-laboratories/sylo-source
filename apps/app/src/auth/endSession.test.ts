/**
 * Ending the session leaves nothing of the person on the device for the next one to sign in: each store that held their things is
 * cleared. Every module endSession reaches is stood in for (the app's `@/` paths don't resolve under vitest); what it cleared is noted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// the app's tests have no Node types: the one call this reads source with, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const cleared: string[] = [];
// what the device store holds: nothing but what a test seeds
const held = new Map<string, string>();
// the order of the steps that matter: an iPhone's notice keys wiped and the key page's retire, then the session ending
const order: string[] = [];
const signOut = vi.fn((_how: { readonly again: boolean }) => void order.push("session ends"));

const letGo = () => ({ unlink: () => {}, letGo: () => {} });
vi.mock("expo-router", () => ({ router: { replace: () => {} } }));
vi.mock("@/features/chat/history", () => ({ forgetActiveChat: () => {}, useHistory: { getState: () => ({ clear: () => {} }) } }));
vi.mock("@/features/chat/live-chat", () => ({ endLive: () => {} }));
vi.mock("@/features/chat/noted/live-link", () => ({ liveReceipts: letGo() }));
vi.mock("@/features/chat/noted/detail-receipts-link", () => ({ liveDetailReceipts: letGo() }));
vi.mock("@/features/chat/noted/page-receipts-link", () => ({ livePageReceipts: letGo() }));
vi.mock("@/features/chat/noted/todo-receipts-link", () => ({ liveTodoReceipts: letGo() }));
vi.mock("@/features/chat/store", () => ({ useChat: { getState: () => ({ reset: () => {} }) } }));
vi.mock("@/features/mepedia/keeping/live-link", () => ({ liveKeeping: letGo() }));
vi.mock("@/features/mepedia/noted/live-link", () => ({ liveNoted: letGo(), liveWritten: letGo() }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ reset: () => {} }) } }));
vi.mock("@/session/session", () => ({
  signedOutRoute: () => "/",
  useSession: { getState: () => ({ signOut: (how: { readonly again: boolean }) => signOut(how) }) },
}));
// the web build's key page: ending the session retires this computer's device on it first (features/web-device)
vi.mock("@/features/web-device/use-key-page", () => ({ retireKeyPage: async () => void order.push("key page retired") }));
// an iPhone's notice keys in the shared keychain group (core/notifications/notice-keys.ts): every way a session ends wipes them
vi.mock("@/core/notifications/push-module", () => ({ wipeNoticeKeys: () => void order.push("notice keys wiped") }));
vi.mock("@/state/onboarding", () => ({ useOnboarding: { getState: () => ({ reset: () => cleared.push("name and look") }) } }));
vi.mock("./profile", () => ({ forgetServerProfile: () => {} }));

vi.mock("@/features/ideas/live-store", () => ({ onSessionEnd: () => {}, forgetLocalIdeas: () => cleared.push("ideas") }));
// the Library's store is the real one, built as the app builds it for a signed-in phone: what sign-out must empty is what it holds
vi.mock("@/features/library/store", async () => {
  const { createLibraryStore } = await import("../features/library/library-store");
  const library = createLibraryStore({
    initial: [],
    loading: true,
    samples: false,
    source: {
      files: async () => undefined,
      documents: async () => undefined,
      removeFile: async () => (cleared.push("file_delete"), "done" as const),
      removeDocument: async () => "done",
    },
    build: () => [],
    now: () => 0,
  });
  return { useLibrary: { getState: library.getState, setState: library.setState } };
});
// the Journal's store is the real one too, over a source that reads nothing
vi.mock("@/features/sylo/journal/store", async () => {
  const { createJournal } = await import("../features/sylo/journal/create");
  const useJournal = createJournal(
    () => ({
      list: async () => ({ days: [], more: false }),
      day: async () => ({ entries: [], more: false }),
      run: async () => Promise.reject(new Error("none")),
      live: () => () => {},
    }),
    () => 0,
  );
  return { useJournal };
});
// and so is the per-unit items store, over a source that reads nothing
vi.mock("@/features/sylo/journal/items/store", async () => {
  const { createItems } = await import("../features/sylo/journal/items/create");
  const useJournalItems = createItems(
    () => ({
      day: async () => ({ items: [], more: false, live: [] }),
      period: async () => Promise.reject(new Error("none")),
      changed: () => () => {},
    }),
    () => 0,
  );
  return { useJournalItems };
});
// and so is the storage the plan and the Library's bar read
vi.mock("@/core/platform/storage", () => ({
  deviceStore: () => ({
    get: async (key: string) => held.get(key),
    set: async (key: string, value: string) => void (cleared.push(`device-set:${key}`), held.set(key, value)),
    delete: async (key: string) => void (cleared.push(`device:${key}`), held.delete(key)),
  }),
}));
vi.mock("@/core/files/storage", async () => await import("../core/files/storage"));
vi.mock("@/core/diagnostics/forget-person", () => ({ forgetPersonsDetail: () => cleared.push("diagnostic detail") }));
vi.mock("@/apps/record", () => ({ useLocalPlaces: { getState: () => ({ set: (entries: unknown) => entries === undefined && cleared.push("app places") }) } }));
vi.mock("@/features/library/drive-view", () => ({ forgetDriveView: () => cleared.push("drive view") }));
vi.mock("@/features/mepedia/graph/use-graph-view", () => ({ forgetGraphView: () => cleared.push("graph view") }));
vi.mock("@/features/mepedia/pictures", () => ({ resetPictures: () => cleared.push("page pictures") }));
vi.mock("@/features/chat/cards/artifacts/picture-cache", () => ({ forgetMadePictures: () => cleared.push("made pictures") }));
vi.mock("@/features/library/thumb/thumbs", () => ({ forgetThumbs: () => cleared.push("thumbnails") }));
// the plan and the week's Sparks are the real stores, in a signed-in build (what they import by the app's paths is stood in for)
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/features/things/time", async () => await import("../features/things/time"));
vi.mock("@/design", () => ({ mixOklab: (a: string) => a, withAlpha: (a: string) => a }));
vi.mock("@/design/glyphs/sylo-open-book", () => ({ OPEN_BOOK_GLYPH: "" }));

const { endSession, endErasedSession, endDeletedSession } = await import("./endSession");
const { useLibrary } = await import("@/features/library/store");
const { useStorage } = await import("@/core/files/storage");
const { useJournal } = await import("@/features/sylo/journal/store");
const { useJournalItems } = await import("@/features/sylo/journal/items/store");
const { itemFromFile } = await import("../features/library/stored");
const { memory } = await import("../features/feed/memory");
const { planShown, usePlanStore } = await import("../features/settings/sparks");
const { useUsageStore } = await import("../features/settings/sparks-usage");

beforeEach(() => {
  held.clear();
  cleared.length = 0;
  order.length = 0;
});

const aFile = {
  id: "fAAAAAAAAAAAAAAAAAAAAA",
  name: "Receipt.pdf",
  media: "application/pdf",
  size: 3,
  sha256: "A".repeat(43),
  source: { kind: "download" as const },
  at: "2026-10-22T10:00:00.000Z",
  waiting: false,
  words: false,
};

describe("ending the session", () => {
  // sign_out_sends_retire: every path that ends a session reaches endSession, which retires the key page's device before the login that frames it goes;
  // and an iPhone's notice keys are wiped before both, the account deleted among them, where no keeper is left to wipe them
  it("wipes an iPhone's notice keys and retires the key page's device first, on every way a session ends", async () => {
    for (const end of [() => endSession({ navigate: false }), endErasedSession, endDeletedSession]) {
      order.length = 0;
      await end();
      expect(order).toEqual(["notice keys wiped", "key page retired", "session ends"]);
    }
  });

  it("empties the last person's Library, its Undo and its pending deletes, and the storage their Sylo read", async () => {
    vi.useFakeTimers();
    try {
      useLibrary.setState({ loading: false, items: [itemFromFile(aFile)] });
      useStorage.getState().set({ used: 5, limit: 10 });
      useLibrary.getState().remove([aFile.id]);
      expect(useLibrary.getState().undoable).not.toBeNull();
      await endSession({ navigate: false });
      expect(useLibrary.getState().items).toEqual([]);
      expect(useLibrary.getState().undoable).toBeNull();
      expect(useLibrary.getState().loading).toBe(true);
      expect(useStorage.getState().usage).toBeUndefined();
      // the Undo's timer is gone: it would have sent the delete to the next person's Sylo
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cleared).not.toContain("file_delete");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says whether the person left or is only sent back to sign in, as the chat's own way back does", async () => {
    signOut.mockClear();
    await endSession({ navigate: false });
    await endSession({ navigate: false, again: true });
    expect(signOut.mock.calls).toEqual([[{ again: false }], [{ again: true }]]);
    const screen = fs.readFileSync(new URL("../app/(app)/chat/index.tsx", import.meta.url), "utf8");
    expect(screen).toContain("const signInAgain = useCallback(() => void endSession({ again: true }), []);");
  });

  it("empties the days of the journal the last person's Sylo kept, and what was read of them", async () => {
    useJournal.setState({ days: [{ day: "2026-10-23", count: 2, notable: 1, moreEntries: false }], live: true, more: false, cursor: "2026-10-23" });
    await endSession({ navigate: false });
    expect(useJournal.getState().days).toEqual([]);
    expect(useJournal.getState().live).toBe(false);
    expect(useJournal.getState().more).toBe(true);
  });

  it("empties the per-unit items and rollups the last person's Sylo kept", async () => {
    useJournalItems.setState({ days: { "2026-10-23": { items: [], more: false, live: [] } as never }, live: true });
    await endSession({ navigate: false });
    expect(useJournalItems.getState().days).toEqual({});
    expect(useJournalItems.getState().live).toBe(false);
  });

  it("forgets the plan and the week the last person's Sylo said, so the next person's plan is unread until their own Sylo says it", async () => {
    usePlanStore.getState().setLive({ plan: "max", used: 7_000_000, limit: 10_000_000_000, renews: 1 });
    useUsageStore.getState().set({ state: "ready", used: 7_000_000, rows: [], apps: [] });
    await endSession({ navigate: false });
    const { plan, live } = usePlanStore.getState();
    expect(live).toBe(false);
    expect(planShown(plan, live, undefined)).toBeUndefined();
    expect(useUsageStore.getState().reading).toEqual({ state: "idle" });
  });

  it("lets go of what was done to the last person's ideas, so the next one is offered no Undo of theirs", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("ideas");
  });

  it("takes the words out of the diagnostic log and turns off the switch that allowed them, so the next person starts with neither", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("diagnostic detail");
  });

  it("clears the one-time note that their ChatGPT plan pays, so the next person is told it too", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("device:sylo.chatgpt.plan-confirmed");
  });

  it("forgets the places the last person gave their apps on this device, so the next one's Sylo is never sent them", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("app places");
    expect(cleared).toContain("graph view");
    expect(cleared).toContain("drive view");
  });

  // The dialog says the keys stay on the phone (features/settings/logout-words.ts): signing out touches the sign-in state and nothing of the device.
  it("leaves the device store's keys, shelf, spare and standing byte for byte as they were", async () => {
    const seeded = {
      "sylo.device": '{"platform":"a","heads":["x"]}',
      "sylo.device.q1w2e3r4t5y6": '{"platform":"b","heads":["y"]}',
      "sylo.devices": '[{"slot":"sylo.device.q1w2e3r4t5y6","account":"acct"}]',
      "sylo.device.spare": '{"platform":"c","heads":["z"]}',
      "sylo.standing": '{"user":"u","account":"acct"}',
    };
    for (const end of [() => endSession({ navigate: false }), endErasedSession, endDeletedSession]) {
      for (const [key, value] of Object.entries(seeded)) {
        held.set(key, value);
      }
      cleared.length = 0;
      await end();
      expect(Object.fromEntries(Object.keys(seeded).map((key) => [key, held.get(key)]))).toEqual(seeded);
      expect(cleared.filter((entry) => /^device(-set)?:sylo\.(device|devices|standing)(\.|$)/.test(entry))).toEqual([]);
    }
  });

  it("the app's sign-out reaches the device store only to forget the sign-in: the credential, profile, phone check and pending sign-in", () => {
    const text = fs.readFileSync(new URL("../session/owner.ts", import.meta.url), "utf8");
    const from = text.indexOf("readonly signOut = (");
    const body = text.slice(from, text.indexOf("readonly tellDeleted", from));
    expect(from).toBeGreaterThan(0);
    const forgets = [...body.matchAll(/\bforget[A-Za-z]*\(store\)/g)].map((match) => match[0]);
    expect(forgets.sort()).toEqual(
      ["forgetCredential(store)", "forgetPendingSignIn(store)", "forgetPhoneChecked(store)", "forgetProfile(store)", "forgetProfile(store)"].sort(),
    );
    expect(body).not.toMatch(
      /dropKeptDevices|DEVICE_KEY|SPARE_KEY|sylo\.device|sylo\.standing|standing|setAside|unshelve|current\.forget|\.erase|eraseAccount/,
    );
  });

  it("clears the pictures the last person gave their pages, so the next one is never shown them", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("page pictures");
  });

  it("lets go of the model names this device kept, on the device and in memory", async () => {
    const { kv } = await import("../state/storage");
    const { useModel } = await import("../features/settings/model-store");
    kv.set("sylo.model.names", JSON.stringify({ "a/b": "Maker: Model" }));
    useModel.getState().reset();
    expect(useModel.getState().names).toEqual({ "a/b": "Maker: Model" });
    await endSession({ navigate: false });
    expect(kv.getString("sylo.model.names")).toBeUndefined();
    expect(useModel.getState().names).toEqual({});
  });

  it("clears the pictures their Sylo made that the cards held, so the next person is never shown them", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("made pictures");
  });

  it("clears the small pictures made of the last person's files and pages, so the next person is never shown them", async () => {
    await endSession({ navigate: false });
    expect(cleared).toContain("thumbnails");
  });

  it("lets go of the person's feed in memory: no posts, brief or old chat stay held after Log out", async () => {
    const chat = { refreshFeed: () => {} };
    memory.kept = { owner: chat, store: "s", posts: [], more: false, brief: undefined };
    memory.openAsker.check(chat, { status: "ready", lastAt: undefined }, Date.now());
    await endSession({ navigate: false });
    expect(memory.kept).toBeUndefined();
    expect(memory.openOp).toBeUndefined();
    // nothing of the chat is remembered as asked: it is due again, as a chat never asked of
    expect(memory.openAsker.check(chat, { status: "ready", lastAt: undefined }, Date.now())).toBe(true);
  });

  it("after a removed device's keys are erased clears what Log out clears, the name and look among it", async () => {
    await endSession({ navigate: false });
    const loggedOut = [...cleared];
    cleared.length = 0;
    await endErasedSession();
    expect(cleared).toEqual(loggedOut);
    expect(cleared).toContain("name and look");
  });

  it("after the account's deletion (a purge, or the person's own Delete) clears what Log out clears, the name and look among it", async () => {
    await endSession({ navigate: false });
    const loggedOut = [...cleared];
    cleared.length = 0;
    await endDeletedSession();
    expect(cleared).toEqual(loggedOut);
    expect(cleared).toContain("name and look");
  });
});
