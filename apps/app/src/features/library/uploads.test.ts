// Uploads from this device: three at a time, the rest wait; Cancel drops one and lets the next go; a failure is said in plain words and Try again queues it
// again; a finished one leaves the strip by itself after 4 s; the sample build shows progress and then adds the file to the Drive.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DriveAnswer } from "@/core/files/files";

import { buildSampleFolders } from "./sample-folders";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});
const flags = vi.hoisted(() => ({ mock: false }));
vi.mock("@/api", () => ({
  get MOCK() {
    return flags.mock;
  },
}));

type Upload = {
  name: string;
  resolve: (answer: DriveAnswer) => void;
  signal: AbortSignal | undefined;
  progress: (sent: number, total: number) => void;
  folder: string | null;
};
const live: Upload[] = [];
vi.mock("@/core/files/files", () => ({
  fileUpload: (
    _chat: unknown,
    file: { name: string },
    options: { folder: string | null; signal?: AbortSignal; onProgress: (sent: number, total: number) => void },
  ) =>
    new Promise<DriveAnswer>((resolve) => {
      live.push({ name: file.name, resolve, signal: options.signal, progress: options.onProgress, folder: options.folder });
      options.signal?.addEventListener("abort", () => resolve({ ok: false, code: "unavailable" }));
    }),
}));
const link = vi.hoisted(() => ({ chat: {} as object | null, listeners: new Set<() => void>() }));
vi.mock("@/features/chat/live-chat", () => ({
  liveChat: () => (link.chat ? { chat: link.chat } : null),
  subscribeLive: (listener: () => void) => {
    link.listeners.add(listener);
    return () => link.listeners.delete(listener);
  },
}));
// The thumbnail service reads the device (react-native, the file system): an upload test asks only that it is told, and makes none.
vi.mock("./thumb/thumbs", () => ({ uploadThumbs: { afterUpload: () => Promise.resolve() } }));
vi.mock("./store", async () => {
  const { createLibraryStore: create } = await vi.importActual<typeof import("./library-store")>("./library-store");
  const store = create({
    initial: [],
    loading: false,
    samples: true,
    source: { files: async () => undefined, documents: async () => undefined, removeFile: async () => "done", removeDocument: async () => "done" },
    build: () => [],
    now: () => 0,
  });
  return { useLibrary: Object.assign(() => undefined, { getState: store.getState, setState: store.setState, subscribe: store.subscribe }) };
});

const { cancelUpload, dismissUpload, DONE_LINGER_MS, MAX_AT_ONCE, retryUpload, SAMPLE_UPLOAD_MS, startUploads, uploadWords, useUploads } = await import(
  "./uploads"
);
const { useLibrary } = await import("./store");

const picked = (name: string, size = 1000) => ({ name, size, read: async () => new Uint8Array(size) });
const jobs = () => useUploads.getState().jobs;
const states = () => jobs().map((j) => `${j.name}:${j.state}`);
/** Lets the promises that are ready run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  flags.mock = false;
  live.length = 0;
  link.chat = {};
  link.listeners.clear();
  useUploads.setState({ jobs: [] });
  useLibrary.setState({ items: [], folders: [] });
});
afterEach(() => {
  for (const job of jobs()) cancelUpload(job.id);
  vi.useRealTimers();
});

describe("a cold start", () => {
  it("waits for the connection a fresh install has not made yet, and does not fail", async () => {
    link.chat = null;
    startUploads([picked("a")], null);
    await settle();
    expect(states()).toEqual(["a:sending"]);
    expect(live).toHaveLength(0);
    link.chat = {};
    for (const listener of [...link.listeners]) listener();
    await settle();
    expect(live.map((u) => u.name)).toEqual(["a"]);
  });

  it("says it could not only after the wait for a connection runs out", async () => {
    link.chat = null;
    startUploads([picked("a")], null);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(states()).toEqual(["a:failed"]);
  });

  it("sends once more an upload that came back unavailable before it got going, and not a second time", async () => {
    startUploads([picked("a")], null);
    await settle();
    live[0].resolve({ ok: false, code: "unavailable" });
    await settle();
    expect(states()).toEqual(["a:sending"]);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(live).toHaveLength(2);
    live[1].resolve({ ok: false, code: "unavailable" });
    await settle();
    expect(states()).toEqual(["a:failed"]);
    expect(live).toHaveLength(2);
  });

  it("does not send again one that was refused for its own reason", async () => {
    startUploads([picked("a")], null);
    await settle();
    live[0].resolve({ ok: false, code: "full" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(states()).toEqual(["a:failed"]);
    expect(live).toHaveLength(1);
  });
});

describe("the queue", () => {
  it("sends three at a time and starts the next when one is done", async () => {
    startUploads(
      ["a", "b", "c", "d", "e"].map((n) => picked(n)),
      "d-trips",
    );
    await settle();
    expect(MAX_AT_ONCE).toBe(3);
    expect(states()).toEqual(["a:sending", "b:sending", "c:sending", "d:waiting", "e:waiting"]);
    expect(live.map((u) => u.folder)).toEqual(["d-trips", "d-trips", "d-trips"]);
    live[1].resolve({ ok: true, id: "f1", name: "b" });
    await settle();
    expect(states()).toEqual(["a:sending", "b:done", "c:sending", "d:sending", "e:waiting"]);
    expect(live.map((u) => u.name)).toEqual(["a", "b", "c", "d"]);
  });

  it("shows the bytes sent as the parts go", async () => {
    startUploads([picked("a", 5000)], null);
    await settle();
    live[0].progress(2000, 5000);
    expect(jobs()[0]).toMatchObject({ sent: 2000, size: 5000, state: "sending" });
  });

  it("a finished upload leaves the strip after 4 s", async () => {
    startUploads([picked("a")], null);
    await settle();
    live[0].resolve({ ok: true });
    await settle();
    expect(states()).toEqual(["a:done"]);
    vi.advanceTimersByTime(DONE_LINGER_MS - 1);
    expect(jobs()).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(jobs()).toHaveLength(0);
  });

  it("Cancel aborts what is sending, drops it, and lets a waiting one go", async () => {
    startUploads(
      ["a", "b", "c", "d"].map((n) => picked(n)),
      null,
    );
    await settle();
    const first = jobs()[0];
    cancelUpload(first.id);
    await settle();
    expect(live[0].signal?.aborted).toBe(true);
    expect(states()).toEqual(["b:sending", "c:sending", "d:sending"]);
    // cancelling one that waits just takes it off
    startUploads([picked("e")], null);
    cancelUpload(jobs()[3].id);
    expect(states()).toEqual(["b:sending", "c:sending", "d:sending"]);
  });

  it("says a failure in plain words, and Try again sends it once more", async () => {
    startUploads([picked("a"), picked("b")], null);
    await settle();
    live[0].resolve({ ok: false, code: "full" });
    live[1].resolve({ ok: false, code: "busy" });
    await settle();
    expect(jobs().map((j) => j.words)).toEqual(["Your Drive is full.", "Couldn’t upload. Try again."]);
    retryUpload(jobs()[0].id);
    await settle();
    expect(jobs()[0]).toMatchObject({ state: "sending", sent: 0 });
    expect(jobs()[0].words).toBeUndefined();
    expect(live).toHaveLength(3);
    // a failed one stays until dismissed
    dismissUpload(jobs()[1].id);
    expect(states()).toEqual(["a:sending"]);
  });

  it("has words for each refusal", () => {
    expect(uploadWords("full")).toBe("Your Drive is full.");
    expect(uploadWords("too_large")).toBe("That file is too big to keep (10 MB at most).");
    expect(uploadWords("unsupported")).toBe("Couldn’t upload. Try again.");
    expect(uploadWords("unavailable")).toBe("Couldn’t upload. Try again.");
  });
});

describe("the sample build", () => {
  it("shows progress for about a second and then adds the file to the folder, named uniquely", async () => {
    flags.mock = true;
    useLibrary.setState({ folders: buildSampleFolders("default") });
    startUploads([picked("Scan.pdf", 6000)], "d-home");
    await settle();
    vi.advanceTimersByTime(SAMPLE_UPLOAD_MS / 2);
    expect(jobs()[0].state).toBe("sending");
    expect(jobs()[0].sent).toBeGreaterThan(0);
    expect(jobs()[0].sent).toBeLessThan(6000);
    vi.advanceTimersByTime(SAMPLE_UPLOAD_MS);
    expect(states()).toEqual(["Scan.pdf:done"]);
    const added = useLibrary.getState().items;
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ title: "Scan.pdf", inFolder: "d-home", source: { line: "Added from a device" } });
    startUploads([picked("Scan.pdf", 10)], "d-home");
    vi.advanceTimersByTime(SAMPLE_UPLOAD_MS * 2);
    expect(
      useLibrary
        .getState()
        .items.map((i) => i.title)
        .sort(),
    ).toEqual(["Scan (2).pdf", "Scan.pdf"]);
  });

  it("Cancel stops the pretend upload: nothing is added", async () => {
    flags.mock = true;
    startUploads([picked("Scan.pdf")], null);
    await settle();
    cancelUpload(jobs()[0].id);
    vi.advanceTimersByTime(SAMPLE_UPLOAD_MS * 2);
    expect(useLibrary.getState().items).toEqual([]);
  });
});
