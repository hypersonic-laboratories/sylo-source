// The download in a build with a backend: what one export reads of the session at the press (this device's source, or none; what your
// Sylo shows; the Unlock Log read again first), and its link to the session: what an export left goes when a session starts and ends,
// and one still packing at the end stops. The session, the platform's files and this device's name are stood in for.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  session: {} as Record<string, unknown>,
  cleared: 0,
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@/session/session", () => ({ useSession: { getState: () => fake.session } }));
vi.mock("@/core/export/export-core", async () => await import("../../../core/export/export-core"));
vi.mock("@/core/export/shown", async () => await import("../../../core/export/shown"));
vi.mock("@/core/export/documents", async () => await import("../../../core/export/documents"));
vi.mock("@/core/pairing/label", () => ({ deviceLabel: () => "iPhone 17 Pro on iOS 26" }));
vi.mock("./export-files", () => ({
  clearExports: () => {
    fake.cleared += 1;
  },
  exportFiles: {
    create: async () => ({ sink: { append: async () => undefined, read: async () => new Uint8Array() }, close: async () => undefined }),
    handOver: async () => "shared",
    clear: () => {
      fake.cleared += 1;
    },
    clearLater: () => undefined,
  },
}));

const { askNow, linkDownload, liveExport } = await import("./live-download");

beforeEach(() => {
  fake.session = {};
  fake.cleared = 0;
});

describe("what an export reads at the press", () => {
  it("with no session on the account, a source with no device: the export makes nothing", async () => {
    const ask = askNow();
    expect(await ask.source.device()).toBeUndefined();
    expect(ask.madeOn).toEqual({ platform: "ios", words: "iPhone 17 Pro on iOS 26" });
    expect(ask.shown?.()).toBeUndefined();
    expect(typeof (await ask.unlockLog?.())).toBe("string");
  });

  it("the session's own source, what your Sylo shows now, and the Unlock Log read again before it is listed", async () => {
    const source = { device: async () => undefined, target: { origin: "https://api.example.com", backendToken: async () => "t" } };
    const asked: string[] = [];
    fake.session = {
      exports: source,
      chat: {
        getSnapshot: () => ({
          threads: new Map([["t1", { title: "Trip", pinned: false, archived: false }]]),
          items: [{ kind: "person", key: "k", text: "hi", status: "sent", seq: 4, reaction: "👍" }],
          routines: undefined,
          runs: [],
          erasing: ["gone"],
          erased: [],
        }),
      },
      unlockLog: {
        refresh: async () => void asked.push("refresh"),
        getSnapshot: () => {
          asked.push("snapshot");
          return { status: "ready", entries: [], checks: { chain: { ok: true, seq: 0 }, releases: { state: "unknown", restarts: [] } } };
        },
      },
    };
    const ask = askNow();
    expect(ask.source).toBe(source);
    const shown = ask.shown?.();
    expect(shown?.titles.get("t1")).toBe("Trip");
    expect(shown?.reactions.get(4)).toEqual({ reaction: "👍" });
    expect(shown?.erasing).toEqual(["gone"]);
    expect(await ask.unlockLog?.()).toEqual([]);
    expect(asked).toEqual(["refresh", "snapshot"]);
  });
});

describe("an export and the account's deletion", () => {
  it("reads the deletion at the press: pending changes nothing, a finished purge stops the export", () => {
    let status = "pending";
    fake.session = { deletion: { getSnapshot: () => ({ status }) } };
    const ask = askNow();
    expect(ask.deleted?.()).toBe(false);
    status = "deleted";
    expect(ask.deleted?.()).toBe(true);
    fake.session = {};
    expect(askNow().deleted?.()).toBe(false);
  });
});

describe("the link to the session", () => {
  it("empties what an export left when a session starts and when it ends", () => {
    const unlink = linkDownload();
    expect(fake.cleared).toBe(1);
    unlink();
    expect(fake.cleared).toBe(2);
  });

  it("stops an export still packing when the session ends, and keeps nothing of it", async () => {
    const device = { id: new Uint8Array(16), account: () => new Uint8Array(32), openRecord: () => undefined };
    let open: (value: typeof device) => void = () => undefined;
    const unavailable = async () => Response.json({ error: "unavailable" }, { status: 503 });
    const unlink = linkDownload();
    const running = liveExport.start({
      source: {
        device: () => new Promise((resolve) => (open = resolve)),
        target: { origin: "https://api.example.com", backendToken: async () => "t", fetch: unavailable },
      },
      madeOn: { platform: "ios", words: "a phone" },
    });
    expect(liveExport.getState().status).toBe("packing");
    const cleared = fake.cleared;
    unlink();
    expect(liveExport.getState()).toMatchObject({ status: "packing", cancelling: true });
    open(device);
    await running;
    expect(liveExport.getState()).toEqual({ status: "cancelled" });
    expect(fake.cleared).toBeGreaterThan(cleared + 1);
    liveExport.settle();
  });
});
