// "Download your data" from a press to the file handed over, against the real crypto core and a stand-in backend: the states it goes
// through, the file emptied on every way out (handed over, dismissed, offered on Android, cancelled, failed, refused, no device), one
// export at a time, and the Unlock Log as the file lists it.
import { describe, expect, it } from "vitest";
import type { UnlockLogEntry } from "../unlock-log/entries.ts";
import type { UnlockLogSnapshot } from "../unlock-log/unlock-log-core.ts";
import { type ExportAsk, ExportCore, type ExportFile, type ExportFiles, type ExportState, type HandOver, logLinesOf } from "./export-core.ts";
import { account, backend, NOW, type StoredRecord, target, unzip } from "./test-export.ts";
import { memorySink } from "./zip.ts";

/** A folder of the app's own, in memory: what is in it, what was handed over, and every time it was emptied. */
function folder(answer: HandOver | (() => Promise<HandOver>) = "shared") {
  const held = new Map<string, ReturnType<typeof memorySink>>();
  const events: string[] = [];
  let handed: Uint8Array | undefined;
  const files: ExportFiles = {
    create: async (name) => {
      const sink = memorySink();
      held.set(name, sink);
      events.push(`create ${name}`);
      const file: ExportFile = { sink, close: async () => void events.push("close") };
      return file;
    },
    handOver: async (file, name, mime) => {
      events.push(`hand ${name} ${mime}`);
      handed = (file.sink as ReturnType<typeof memorySink>).bytes();
      return typeof answer === "function" ? answer() : answer;
    },
    clear: () => {
      held.clear();
      events.push("clear");
    },
    clearLater: () => events.push("clear later"),
  };
  return { files, held, events, handed: () => handed };
}

async function ask(records: (seal: Awaited<ReturnType<typeof account>>["seal"]) => StoredRecord[], options: { failAt?: number; noDevice?: boolean } = {}) {
  const { seal, device } = await account();
  const fake = backend(records(seal), { devices: [] });
  if (options.failAt !== undefined) {
    fake.failAt = options.failAt;
  }
  const asked: ExportAsk = {
    source: { device: async () => (options.noDevice === true ? undefined : device), target: target(fake) },
    madeOn: { platform: "ios", words: "an iPhone" },
  };
  return { asked, fake };
}

const many = (seal: Awaited<ReturnType<typeof account>>["seal"]) =>
  Array.from({ length: 250 }, (_, index) =>
    seal("conversation", "message", `s-${index + 1}`, {
      v: 1,
      store: "s",
      seq: index + 1,
      at: NOW,
      from: "person",
      text: `line ${index + 1}`,
      clientMessageId: "c",
    }),
  );

function watch(core: ExportCore): ExportState[] {
  const seen: ExportState[] = [];
  core.subscribe(() => seen.push(core.getState()));
  return seen;
}

describe("where a download went", () => {
  const seal = (seen: number[]) => async () => {
    const { asked } = await ask((sealOne) => [
      sealOne("conversation", "message", "s-1", { v: 1, store: "s", seq: 1, at: NOW, from: "person", text: "hi", clientMessageId: "c" }),
    ]);
    return { asked, seen };
  };

  it("asks the device where it went, from when the file was handed over, and keeps the answer in the done state", async () => {
    const { files } = folder("downloaded");
    const seen: number[] = [];
    files.saved = async (since) => {
      seen.push(since);
      return { name: "Sylo export 2026-11-10.zip", folder: "Downloads", manager: "Finder" };
    };
    files.reveal = async () => true;
    const { asked } = await seal(seen)();
    const core = new ExportCore(files, () => 1234);
    await core.start(asked);
    expect(seen).toEqual([1234]);
    expect(core.getState()).toMatchObject({ status: "done", how: "downloaded", saved: { folder: "Downloads", manager: "Finder" } });
    expect(await core.reveal()).toBe(true);
  });

  it("says nothing of a place where the device can't tell, or when asking fails, and never for a share", async () => {
    const plain = folder("downloaded");
    const { asked } = await seal([])();
    const core = new ExportCore(plain.files);
    await core.start(asked);
    expect(core.getState()).toMatchObject({ status: "done", how: "downloaded" });
    expect((core.getState() as { saved?: unknown }).saved).toBeUndefined();
    expect(await core.reveal()).toBe(false);

    const failing = folder("downloaded");
    failing.files.saved = async () => {
      throw new Error("nope");
    };
    const second = new ExportCore(failing.files);
    await second.start(asked);
    expect(second.getState()).toMatchObject({ status: "done", how: "downloaded" });

    const shared = folder("shared");
    let asks = 0;
    shared.files.saved = async () => {
      asks += 1;
      return undefined;
    };
    await new ExportCore(shared.files).start(asked);
    expect(asks).toBe(0);
  });
});

describe("an export", () => {
  it("packs, says how far it has got, hands the archive over, and empties the folder", async () => {
    const { files, held, events, handed } = folder("shared");
    const core = new ExportCore(files, () => NOW);
    const seen = watch(core);
    const { asked } = await ask(many);
    await core.start(asked);
    expect(core.getState()).toMatchObject({ status: "done", how: "shared", counts: { messages: 250 } });
    expect(seen.map((state) => state.status)).toContain("packing");
    expect(seen.some((state) => state.status === "packing" && state.progress.records === 100)).toBe(true);
    expect(seen.map((state) => state.status).slice(-2)).toEqual(["handing", "done"]);
    expect(events[0]).toBe("clear");
    expect(events.slice(-3)).toEqual(["close", "hand Sylo export 2026-10-14.zip application/zip", "clear"]);
    expect(held.size).toBe(0);
    expect(unzip(handed() ?? new Uint8Array()).get("conversation/main.md")).toContain("line 250");
    core.settle();
    expect(core.getState()).toEqual({ status: "idle" });
  });

  it("empties the folder when the sheet is dismissed, and a while later when Android can't say", async () => {
    for (const [answer, last] of [
      ["dismissed", "clear"],
      ["downloaded", "clear"],
      ["offered", "clear later"],
    ] as const) {
      const { files, events } = folder(answer);
      const core = new ExportCore(files, () => NOW);
      await core.start((await ask(many)).asked);
      expect(core.getState()).toMatchObject({ status: "done", how: answer });
      expect(events.at(-1)).toBe(last);
    }
  });

  it("stops at a cancel, hands nothing over, and leaves no file", async () => {
    const { files, held, events } = folder();
    const core = new ExportCore(files, () => NOW);
    core.subscribe(() => {
      const state = core.getState();
      if (state.status === "packing" && state.progress.records >= 100) {
        core.cancel();
      }
    });
    await core.start((await ask(many)).asked);
    expect(core.getState()).toEqual({ status: "cancelled" });
    expect(events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(events.at(-1)).toBe("clear");
    expect(held.size).toBe(0);
  });

  it("holds a cancel that comes as the last message is written: nothing is handed over", async () => {
    const { files, held, events } = folder();
    const core = new ExportCore(files, () => NOW);
    core.subscribe(() => {
      const state = core.getState();
      if (state.status === "packing" && state.progress.phase === "writing" && state.progress.written === state.progress.kept && state.progress.kept > 0) {
        core.cancel();
      }
    });
    await core.start((await ask(many)).asked);
    expect(core.getState()).toEqual({ status: "cancelled" });
    expect(events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(held.size).toBe(0);
  });

  it("holds a cancel that comes as the archive's last bytes are written: nothing is handed over", async () => {
    const { files, held, events } = folder();
    let core: ExportCore | undefined;
    const ending: ExportFiles = {
      ...files,
      create: async (name) => {
        const file = await files.create(name);
        const append = file.sink.append;
        // the end of central directory record is the archive's last append: the cancel lands as it is written
        const isEnd = (bytes: Uint8Array) => bytes.length === 22 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x05 && bytes[3] === 0x06;
        const sink = {
          ...file.sink,
          append: async (bytes: Uint8Array) => {
            await append(bytes);
            if (isEnd(bytes)) {
              core?.cancel();
            }
          },
        };
        return { sink, close: file.close };
      },
    };
    core = new ExportCore(ending, () => NOW);
    await core.start((await ask(many)).asked);
    expect(core.getState()).toEqual({ status: "cancelled" });
    expect(events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(held.size).toBe(0);
  });

  it("fails part-way with how far it got, and leaves no file", async () => {
    const { files, held, events } = folder();
    const core = new ExportCore(files, () => NOW);
    await core.start((await ask(many, { failAt: 3 })).asked);
    expect(core.getState()).toMatchObject({ status: "failed", code: "BackendUnreachable", reached: { phase: "reading", records: 100 } });
    expect(events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(events.at(-1)).toBe("clear");
    expect(held.size).toBe(0);
  });

  it("asks the session again before finishing: a side chat erased while it packed fails it, and leaves no file", async () => {
    const { files, held, events } = folder();
    const core = new ExportCore(files, () => NOW);
    const sided = (seal: Awaited<ReturnType<typeof account>>["seal"]) => [
      seal("conversation", "message", "s-1", { v: 1, store: "s", seq: 1, at: NOW, from: "person", text: "side words", clientMessageId: "c", thread: "t" }),
    ];
    const { asked } = await ask(sided);
    let asks = 0;
    const shown = () => {
      asks += 1;
      return { titles: new Map(), reactions: new Map(), erasing: [], erased: asks > 1 ? ["t"] : [], runs: [] };
    };
    await core.start({ ...asked, shown });
    expect(core.getState()).toMatchObject({ status: "failed", code: "ErasedWhilePacking" });
    expect(events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(held.size).toBe(0);
  });

  it("empties the folder when handing over fails", async () => {
    const { files, held, events } = folder(() => Promise.reject(new Error("sheet")));
    const core = new ExportCore(files, () => NOW);
    await core.start((await ask(many)).asked);
    expect(core.getState()).toMatchObject({ status: "failed", code: "Error" });
    expect(events.at(-1)).toBe("clear");
    expect(held.size).toBe(0);
  });

  it("runs while the account's deletion is pending, and after the purge says the account is gone and makes nothing", async () => {
    const pending = folder();
    const live = new ExportCore(pending.files, () => NOW);
    await live.start({ ...(await ask(many)).asked, deleted: () => false });
    expect(live.getState()).toMatchObject({ status: "done", counts: { messages: 250 } });

    const gone = folder();
    const after = new ExportCore(gone.files, () => NOW);
    await after.start({ ...(await ask(many)).asked, deleted: () => true });
    expect(after.getState()).toEqual({ status: "failed", code: "AccountDeleted" });
    expect(gone.events.some((event) => event.startsWith("create"))).toBe(false);

    // purged while it packs: it stops at the next page, and nothing is kept
    const midway = folder();
    const during = new ExportCore(midway.files, () => NOW);
    const { asked, fake } = await ask(many);
    await during.start({ ...asked, deleted: () => fake.asked.filter((path) => path.startsWith("/v1/records/conversation/message")).length >= 2 });
    expect(during.getState()).toMatchObject({ status: "failed", code: "AccountDeleted" });
    expect(midway.events.some((event) => event.startsWith("hand"))).toBe(false);
    expect(midway.held.size).toBe(0);
  });

  it("says the account's sign-in was refused when the backend answers 401, as it does once the purge has begun", async () => {
    const { files } = folder();
    const core = new ExportCore(files, () => NOW);
    const { asked } = await ask(many);
    const refused = { ...asked, source: { ...asked.source, target: { ...asked.source.target, backendToken: async () => "a token the purge ended" } } };
    await core.start(refused);
    expect(core.getState()).toMatchObject({ status: "failed", code: "TokenRefused" });
  });

  it("makes nothing on a device that isn't the session's account's", async () => {
    const { files, events } = folder();
    const core = new ExportCore(files, () => NOW);
    await core.start((await ask(many, { noDevice: true })).asked);
    expect(core.getState()).toEqual({ status: "failed", code: "no_device" });
    expect(events.some((event) => event.startsWith("create"))).toBe(false);
  });

  it("runs one at a time: a second press while one packs does nothing", async () => {
    let release: (how: HandOver) => void = () => undefined;
    const { files, events } = folder(() => new Promise<HandOver>((resolve) => (release = resolve)));
    const core = new ExportCore(files, () => NOW);
    const { asked } = await ask(many);
    const first = core.start(asked);
    await core.start(asked);
    await new Promise((resolve) => setTimeout(resolve, 50));
    while (core.getState().status !== "handing") {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await core.start(asked);
    core.cancel();
    expect(core.getState()).toEqual({ status: "handing" });
    release("shared");
    await first;
    expect(events.filter((event) => event.startsWith("create"))).toHaveLength(1);
    expect(core.getState()).toMatchObject({ status: "done" });
  });
});

describe("the Unlock Log as the file lists it", () => {
  const entry: UnlockLogEntry = {
    seq: 3,
    at: NOW,
    writer: "backend",
    suspect: [],
    kind: "read",
    intent: "x",
    items: [{ scope: "core", kind: "note", id: "n", version: 1 }],
  };
  const ready: UnlockLogSnapshot = { status: "ready", entries: [entry], checks: { chain: { ok: true, seq: 3 }, releases: { state: "unknown", restarts: [] } } };

  it("says each entry in the log's own words, once its checks pass", () => {
    const lines = logLinesOf(ready);
    expect(lines).toMatchObject([{ seq: 3, at: NOW, suspect: [] }]);
    expect(typeof lines !== "string" && lines[0]?.what).toMatch(/^Opened/);
  });

  it("lists nothing when its checks fail, or it can't be read", () => {
    expect(typeof logLinesOf({ ...ready, checks: { ...ready.checks, chain: { ok: false, code: "log_fork" } } })).toBe("string");
    expect(typeof logLinesOf({ ...ready, status: "unavailable", entries: [] })).toBe("string");
    expect(typeof logLinesOf({ ...ready, status: "reading" })).toBe("string");
  });
});
