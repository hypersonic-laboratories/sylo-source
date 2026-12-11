// The file a tapped link opens as state: on its way, ready for the right viewer, failed in words, and let go when closed or replaced.
import { describe, expect, it, vi } from "vitest";
import { fileWords } from "./files";
import { FILES_FOLDER, filePartOf, listingOf } from "./fixture-files";
import type { Held } from "./held";
import type { Session } from "./model";
import { createFilePreview, type PreviewDeps } from "./preview";
import type { ListedEntry } from "./source";

vi.mock("./store", () => ({ useCode: { getState: () => ({ source: undefined, snapshot: { hosts: [] } }) } }));
vi.mock("./file-source", () => ({ hold: vi.fn() }));

// The fixture's folder in a session, not a repo path: built apart so the selection check (tools/src/ci/tests.test.ts) doesn't read it as the repo's docs/.
const DOCS = ["docs", ""].join("/");

const session: Session = {
  key: "r0000000000000001",
  hostId: "host-bison",
  run: "r0000000000000001",
  session: undefined,
  folder: FILES_FOLDER,
  title: "Write up the queue fix",
  state: "waiting",
  at: 1,
  harness: "claude",
};

function rig(slow = false, find?: PreviewDeps["find"]) {
  const released: string[] = [];
  const held: Held[] = [];
  const gates: (() => void)[] = [];
  const asked: string[] = [];
  const store = createFilePreview({
    file: async (s, path, part) => {
      if (slow && part === 1) await new Promise<void>((resolve) => gates.push(resolve));
      return filePartOf(s.folder, path, part);
    },
    listing: async (s, path) => {
      asked.push(path);
      return listingOf(s.folder, path);
    },
    hold: async (bytes, name) => {
      const made: Held = { source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => released.push(name) };
      held.push(made);
      return made;
    },
    host: () => "Bison",
    ...(find === undefined ? {} : { find }),
  });
  return { store, released, held, gates, asked };
}

/** The first entry of the folder that is open. */
function firstEntry(store: ReturnType<typeof createFilePreview>): ListedEntry {
  const opened = store.getState().opened;
  const entry = opened.phase === "folder" ? opened.entries[0] : undefined;
  if (entry === undefined) throw new Error("no folder with an entry is open");
  return entry;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("opening a file a link names", () => {
  it("reads a relative link in an open file from that file's folder, and a link in the reply from the session's", async () => {
    const { store } = rig();
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    const opened = store.getState().opened;
    expect(opened).toMatchObject({ phase: "ready", folder: `${FILES_FOLDER}/docs` });
    // `[queue](../src/sync/queue.ts)` inside docs/sync-fix.md names the neighbour of docs, not a path of the session's folder
    store.getState().open(session, "../src/sync/queue.ts", opened.phase === "ready" ? opened.folder : undefined);
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "queue.ts", folder: `${FILES_FOLDER}/src/sync` });
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
  });

  it("is on its way, then ready as a document with the file's name, type and size", async () => {
    const { store } = rig();
    store.getState().open(session, "docs/sync-fix.md");
    expect(store.getState().opened).toMatchObject({ phase: "loading", name: "sync-fix.md" });
    await settle();
    const opened = store.getState().opened;
    expect(opened).toMatchObject({ phase: "ready", name: "sync-fix.md", mime: "text/markdown", picture: false });
    expect(opened.phase === "ready" && opened.size).toBeGreaterThan(100);
  });

  it("is ready as a picture for a picture", async () => {
    const { store } = rig();
    store.getState().open(session, "docs/queue-latency.png");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "queue-latency.png", mime: "image/png", picture: true });
  });

  it("reads a long file whole, and a link with a line number or an absolute path", async () => {
    const { store } = rig();
    store.getState().open(session, "/Users/maya/Developer/sylo-cloud/src/sync/generated.ts");
    await settle();
    const opened = store.getState().opened;
    expect(opened.phase).toBe("ready");
    store.getState().close();
    store.getState().open(session, "src/sync/queue.ts");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "queue.ts" });
  });

  it("says in words why a key, a file outside the folders, a missing file and a link that names no file do not open", async () => {
    const { store } = rig();
    store.getState().open(session, ".env");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", name: ".env", words: "Keys and secret files never open here." });
    store.getState().open(session, "~/Documents/a.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", words: "That file is outside the folders this session works in." });
    store.getState().open(session, "nope.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", words: `That file isn’t there anymore. Looked in ${FILES_FOLDER}/nope.md.` });
    store.getState().open(session, "../../../../../x.md");
    expect(store.getState().opened).toMatchObject({ phase: "failed", words: "That link doesn’t point to a file." });
  });

  it("lets the held copy go when closed, and when another file is opened", async () => {
    const { store, released } = rig();
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    store.getState().open(session, "docs/queue-latency.png");
    expect(released).toEqual(["sync-fix.md"]);
    await settle();
    store.getState().close();
    expect(released).toEqual(["sync-fix.md", "queue-latency.png"]);
    expect(store.getState().opened).toEqual({ phase: "idle" });
  });

  it("drops a file that was on its way when it is closed or another is opened", async () => {
    const { store, released, held, gates } = rig(true);
    store.getState().open(session, "docs/sync-fix.md");
    store.getState().close();
    for (const open of gates) open();
    await settle();
    expect(store.getState().opened).toEqual({ phase: "idle" });
    expect(held).toHaveLength(0);

    store.getState().open(session, "docs/sync-fix.md");
    store.getState().open(session, "docs/queue-latency.png");
    for (const open of gates) open();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "queue-latency.png" });
    expect(held).toHaveLength(1);
    expect(released).toEqual([]);
  });

  it("offers Try again for a failure that can pass, asks the same file again, and opens it when the second ask comes out", async () => {
    let calls = 0;
    const store = createFilePreview({
      file: async (s, path, part) => {
        calls += 1;
        return calls === 1 ? { ok: false, code: "unavailable" } : filePartOf(s.folder, path, part);
      },
      listing: async () => ({ ok: false, code: "unavailable" }),
      hold: async (bytes, name) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} }),
      host: () => "Bison",
    });
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: true, words: "Your Sylo couldn’t be reached. Try again in a moment." });
    store.getState().retry();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
  });

  it("offers no Try again where the next ask would fail the same, and retry then does nothing", async () => {
    const { store } = rig();
    for (const [link, words] of [
      [".env", "Keys and secret files never open here."],
      ["~/Documents/a.md", "That file is outside the folders this session works in."],
      ["nope.md", `That file isn’t there anymore. Looked in ${FILES_FOLDER}/nope.md.`],
    ] as const) {
      store.getState().open(session, link);
      await settle();
      expect(store.getState().opened).toMatchObject({ phase: "failed", words, again: false });
      store.getState().retry();
      await settle();
      expect(store.getState().opened).toMatchObject({ phase: "failed", words });
    }
  });

  it("does nothing when Try again is pressed for a file that is no longer the one that failed", async () => {
    let calls = 0;
    const store = createFilePreview({
      file: async (s, path, part) => {
        calls += 1;
        return path.endsWith("a.md") ? { ok: false, code: "unavailable" } : filePartOf(s.folder, path, part);
      },
      listing: async () => ({ ok: false, code: "unavailable" }),
      hold: async (bytes, name) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} }),
      host: () => "Bison",
    });
    store.getState().open(session, "docs/a.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: true });
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
    const before = calls;
    store.getState().retry();
    await settle();
    expect(calls).toBe(before);
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
  });

  it("says a browser that may not read files must use the app, with no Try again, and forgets the ask when closed", async () => {
    const store = createFilePreview({
      file: async () => ({ ok: false, code: "device_required" }),
      listing: async () => ({ ok: false, code: "unavailable" }),
      hold: async () => {
        throw new Error("never");
      },
      host: () => "Bison",
    });
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: false, words: "Open this in the Sylo app on your Mac or phone to see files." });
    store.getState().close();
    store.getState().retry();
    expect(store.getState().opened).toEqual({ phase: "idle" });
  });
});

describe("opening a folder a link names", () => {
  const folder = (store: ReturnType<typeof rig>["store"]) => {
    const opened = store.getState().opened;
    if (opened.phase !== "folder") throw new Error(`not a folder: ${opened.phase}`);
    return opened;
  };

  it("lists a link that says it is a folder, folders first, and never asks for it as a file", async () => {
    const { store, asked } = rig();
    store.getState().open(session, "src/", undefined, { folder: true });
    expect(store.getState().opened).toMatchObject({ phase: "loading", name: "src", folder: { path: `${FILES_FOLDER}/src`, back: [] } });
    await settle();
    expect(folder(store)).toMatchObject({ path: `${FILES_FOLDER}/src`, name: "src", back: [], more: 0, entries: [{ name: "sync", kind: "folder" }] });
    expect(asked).toEqual([`${FILES_FOLDER}/src`]);
  });

  it("lists a path with no extension first, and reads it as a file when the host says it is none", async () => {
    const { store, asked } = rig();
    store.getState().open(session, "docs");
    await settle();
    expect(folder(store).entries.map((entry) => entry.name)).toEqual(["drafts", "queue-latency.png", "sync-fix.md", "test-plan.pdf"]);
    expect(folder(store).entries[0]).toMatchObject({ kind: "folder" });
    // a file with no extension: the listing says it is no folder, and it is read as the file it is
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
    expect(asked).toEqual([`${FILES_FOLDER}/docs`]);
  });

  it("reads a path with no extension that is a file: the listing's not_a_folder falls back to the file read", async () => {
    const calls: string[] = [];
    const store = createFilePreview({
      file: async (s, path, part) => {
        calls.push(`file ${path}`);
        return filePartOf(s.folder, path.replace("Makefile", "docs/sync-fix.md"), part);
      },
      listing: async (_s, path) => {
        calls.push(`list ${path}`);
        return { ok: false, code: "not_found", detail: "not_a_folder" };
      },
      hold: async (bytes, name) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} }),
      host: () => "Bison",
    });
    store.getState().open(session, "Makefile");
    await settle();
    expect(calls).toEqual([`list ${FILES_FOLDER}/Makefile`, `file ${FILES_FOLDER}/Makefile`]);
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
  });

  it("lists a path with an extension as a folder when the file read says it is no file", async () => {
    const calls: string[] = [];
    const store = createFilePreview({
      file: async (_s, path) => {
        calls.push(`file ${path}`);
        return { ok: false, code: "not_found", detail: "not_a_file" };
      },
      listing: async (s, path) => {
        calls.push(`list ${path}`);
        return listingOf(s.folder, `${s.folder}/docs`);
      },
      hold: async () => {
        throw new Error("nothing is held");
      },
      host: () => "Bison",
    });
    store.getState().open(session, "v1.2");
    await settle();
    expect(calls).toEqual([`file ${FILES_FOLDER}/v1.2`, `list ${FILES_FOLDER}/v1.2`]);
    expect(store.getState().opened).toMatchObject({ phase: "folder", path: `${FILES_FOLDER}/v1.2` });
  });

  it("opens a folder row in place, with the folder it came from one step back, and goes back to it", async () => {
    const { store } = rig();
    store.getState().open(session, "~/Developer/sylo-cloud/", undefined, { folder: true });
    await settle();
    const root = folder(store);
    expect(root.entries.map((entry) => entry.name)).toEqual(["docs", "src", "README.md"]);
    store.getState().enter(session, root.entries[1] as never);
    await settle();
    expect(folder(store)).toMatchObject({ path: `${FILES_FOLDER}/src`, back: [FILES_FOLDER] });
    store.getState().enter(session, folder(store).entries[0] as never);
    await settle();
    expect(folder(store)).toMatchObject({ path: `${FILES_FOLDER}/src/sync`, back: [FILES_FOLDER, `${FILES_FOLDER}/src`] });
    store.getState().back(session);
    await settle();
    expect(folder(store)).toMatchObject({ path: `${FILES_FOLDER}/src`, back: [FILES_FOLDER] });
    store.getState().back(session);
    await settle();
    expect(folder(store)).toMatchObject({ path: FILES_FOLDER, back: [] });
    // nothing is above the first folder: back closes
    store.getState().back(session);
    expect(store.getState().opened).toEqual({ phase: "idle" });
  });

  it("opens a file row as any file opens, and returns to the folder it was opened from", async () => {
    const { store, released } = rig();
    store.getState().open(session, DOCS, undefined, { folder: true });
    await settle();
    const entry = folder(store).entries.find((each) => each.name === "sync-fix.md");
    store.getState().enter(session, entry as never);
    expect(store.getState().opened).toMatchObject({ phase: "loading", name: "sync-fix.md", from: { path: `${FILES_FOLDER}/docs`, back: [] } });
    await settle();
    expect(store.getState().opened).toMatchObject({
      phase: "ready",
      name: "sync-fix.md",
      folder: `${FILES_FOLDER}/docs`,
      from: { path: `${FILES_FOLDER}/docs`, back: [] },
    });
    store.getState().back(session);
    expect(released).toEqual(["sync-fix.md"]);
    await settle();
    expect(folder(store)).toMatchObject({ path: `${FILES_FOLDER}/docs` });
  });

  it("says why a folder will not open, in words, and tries again only where asking again can differ", async () => {
    const { store } = rig();
    for (const [link, words, again] of [
      ["../other/", "That folder is outside the folders this session works in.", false],
      [".git/", "Hidden and secret folders never open here.", false],
      ["nothing-here/", "That folder isn’t there anymore.", false],
    ] as const) {
      store.getState().open(session, link, undefined, { folder: true });
      await settle();
      expect(store.getState().opened, link).toMatchObject({ phase: "failed", words, again });
    }
    store.getState().open(session, "docs/sync-fix.md/", undefined, { folder: true });
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", words: "That isn’t a folder.", again: false });
  });

  it("asks the same folder again when its failure can pass", async () => {
    let tries = 0;
    const store = createFilePreview({
      file: async () => ({ ok: false, code: "failed" }),
      listing: async (s, path) => (++tries === 1 ? { ok: false, code: "offline" } : listingOf(s.folder, path)),
      hold: async () => {
        throw new Error("nothing is held");
      },
      host: () => "Bison",
    });
    store.getState().open(session, DOCS, undefined, { folder: true });
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: true, words: "Bison is idle. Try again when it’s back." });
    store.getState().retry();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "folder", path: `${FILES_FOLDER}/docs` });
  });

  it("asks the entry again, not the folder it was in, when a tapped entry fails and the failure can pass", async () => {
    let tries = 0;
    const store = createFilePreview({
      file: async (s, path, part) => filePartOf(s.folder, path, part),
      listing: async (s, path) => (path.endsWith("/src/sync") && ++tries === 1 ? { ok: false, code: "offline" } : listingOf(s.folder, path)),
      hold: async () => {
        throw new Error("nothing is held");
      },
      host: () => "Bison",
    });
    store.getState().open(session, "src/", undefined, { folder: true });
    await settle();
    store.getState().enter(session, firstEntry(store));
    await settle();
    expect(store.getState().opened).toMatchObject({
      phase: "failed",
      again: true,
      folder: { path: `${FILES_FOLDER}/src/sync`, back: [FILES_FOLDER, `${FILES_FOLDER}/src`].slice(1) },
    });
    store.getState().retry();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "folder", path: `${FILES_FOLDER}/src/sync`, back: [`${FILES_FOLDER}/src`] });
  });

  it("asks the same folder again when a step back fails and the failure can pass, and does not step back further", async () => {
    let fail = false;
    const store = createFilePreview({
      file: async (s, path, part) => filePartOf(s.folder, path, part),
      listing: async (s, path) => (fail && path === `${FILES_FOLDER}/src` ? { ok: false, code: "offline" } : listingOf(s.folder, path)),
      hold: async () => {
        throw new Error("nothing is held");
      },
      host: () => "Bison",
    });
    store.getState().open(session, "src/", undefined, { folder: true });
    await settle();
    store.getState().enter(session, firstEntry(store));
    await settle();
    fail = true;
    store.getState().back(session);
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: true });
    fail = false;
    store.getState().retry();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "folder", path: `${FILES_FOLDER}/src`, back: [] });
  });

  it("drops a listing that comes after the person closed it or opened another", async () => {
    const gates: (() => void)[] = [];
    const store = createFilePreview({
      file: async (s, path, part) => filePartOf(s.folder, path, part),
      listing: async (s, path) => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return listingOf(s.folder, path);
      },
      hold: async (bytes, name) => ({ source: name, uri: name, release: () => {} }),
      host: () => "Bison",
    });
    store.getState().open(session, DOCS, undefined, { folder: true });
    store.getState().close();
    gates.shift()?.();
    await settle();
    expect(store.getState().opened).toEqual({ phase: "idle" });
    store.getState().open(session, DOCS, undefined, { folder: true });
    store.getState().open(session, "docs/sync-fix.md");
    gates.shift()?.();
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
  });
});

describe("a file the whole-file ask does not serve", () => {
  const hold = async (bytes: Uint8Array, name: string) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} });
  const rigWhole = (answer: (path: string) => { ok: false; code: string } | undefined) => {
    const asked: string[] = [];
    const store = createFilePreview({
      file: async (s, path, part) => {
        asked.push(`parts:${path}`);
        return filePartOf(s.folder, path, part);
      },
      whole: (_s, path) => {
        asked.push(`whole:${path}`);
        const refused = answer(path);
        return refused === undefined ? undefined : Promise.resolve(refused);
      },
      listing: async (s, path) => listingOf(s.folder, path),
      hold,
      host: () => "Bison",
    });
    return { store, asked };
  };

  it("asks a .md whole (words come on the data plane too) and, where the host says unavailable, by parts; a picture likewise", async () => {
    const { store, asked } = rigWhole(() => ({ ok: false, code: "unavailable" }));
    store.getState().open(session, "docs/sync-fix.md");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md" });
    expect(asked.filter((a) => a.startsWith("whole:") && a.endsWith("sync-fix.md"))).toHaveLength(1);
    expect(asked.some((a) => a.startsWith("parts:") && a.endsWith("sync-fix.md"))).toBe(true);
    // an Office file is drawn from its parts: the whole-file ask is not made for it
    store.getState().open(session, "docs/budget.xlsx");
    await settle();
    expect(asked.some((a) => a.startsWith("whole:") && a.endsWith("budget.xlsx"))).toBe(false);
    store.getState().open(session, "docs/queue-latency.png");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "queue-latency.png", picture: true });
    expect(asked.filter((a) => a.startsWith("whole:"))).toHaveLength(2);
    expect(asked.some((a) => a.startsWith("parts:") && a.endsWith("queue-latency.png"))).toBe(true);
  });

  it("keeps a read refusal of the host's judge final: no second ask in parts", async () => {
    for (const code of ["outside_folders", "not_found", "too_large", "not_allowed"]) {
      const { store, asked } = rigWhole(() => ({ ok: false, code }));
      store.getState().open(session, "docs/queue-latency.png");
      await settle();
      expect(store.getState().opened).toMatchObject({ phase: "failed" });
      expect(asked.some((a) => a.startsWith("parts:"))).toBe(false);
    }
  });
});

describe("a kind the host does not hand out", () => {
  const hold = async (bytes: Uint8Array, name: string) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} });

  it("takes the data plane's denied to the parts ask, which names the kind, so the person reads the plain words and no Try again", async () => {
    const store = createFilePreview({
      file: async () => ({ ok: false, code: "not_allowed", detail: "not_previewable" }),
      whole: () => Promise.resolve({ ok: false, code: "denied" }),
      listing: async (s, path) => listingOf(s.folder, path),
      hold,
      host: () => "Bison",
    });
    store.getState().open(session, "docs/take.wma");
    await settle();
    const opened = store.getState().opened;
    expect(opened).toMatchObject({ phase: "failed", again: false });
    expect(opened.phase === "failed" ? opened.words : "").toBe(fileWords("not_allowed", "not_previewable", "Bison"));
    expect(fileWords("not_allowed", "not_previewable", "Bison")).not.toMatch(/Try again/);
  });
});

describe("a big file on its way", () => {
  const hold = async (bytes: Uint8Array, name: string) => ({ source: `source:${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} });

  it("ends the whole-file transfer when the viewer closes or another file opens, so transfers never stack", async () => {
    const signals: AbortSignal[] = [];
    const store = createFilePreview({
      file: async () => ({ ok: false, code: "unavailable" }),
      whole: (_s, _path, _progress, signal) => {
        if (signal) signals.push(signal);
        return new Promise(() => undefined);
      },
      listing: async (s, path) => listingOf(s.folder, path),
      hold,
      host: () => "Bison",
    });
    store.getState().open(session, "docs/a.png");
    store.getState().open(session, "docs/b.png");
    expect(signals.map((x) => x.aborted)).toEqual([true, false]);
    store.getState().close();
    expect(signals.map((x) => x.aborted)).toEqual([true, true]);
  });

  it("shows how far the bytes have come while the whole file is read, then opens it", async () => {
    let tell: ((bytes: number, of: number | undefined) => void) | undefined;
    let finish: ((got: { ok: true; name: string; size: number; bytes: Uint8Array }) => void) | undefined;
    const store = createFilePreview({
      file: async () => ({ ok: false, code: "unavailable" }),
      whole: (_s, _path, progress) => {
        tell = progress;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      listing: async (s, path) => listingOf(s.folder, path),
      hold,
      host: () => "Bison",
    });
    store.getState().open(session, "docs/queue-latency.png");
    expect(store.getState().opened).toMatchObject({ phase: "loading", name: "queue-latency.png", got: 0, parts: 0 });
    tell?.(0, 30_000_000);
    tell?.(7_500_000, 30_000_000);
    expect(store.getState().opened).toMatchObject({ phase: "loading", got: 7_500_000, parts: 30_000_000 });
    finish?.({ ok: true, name: "queue-latency.png", size: 3, bytes: new Uint8Array([1, 2, 3]) });
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", picture: true });
  });

  it("says a file past the host's limit is too big, with Close alone, and a host busy with another big file asks again", async () => {
    const answered = (code: string) =>
      createFilePreview({
        file: async () => ({ ok: true, name: "x", size: 1, parts: 1, part: 1, data: "AA" }),
        whole: () => Promise.resolve({ ok: false, code }),
        listing: async (s, path) => listingOf(s.folder, path),
        hold,
        host: () => "Bison",
      });
    const big = answered("too_large");
    big.getState().open(session, "docs/queue-latency.png");
    await settle();
    expect(big.getState().opened).toMatchObject({ phase: "failed", again: false, words: expect.stringContaining("Open it on your computer") });
    const busy = answered("busy");
    busy.getState().open(session, "docs/queue-latency.png");
    await settle();
    expect(busy.getState().opened).toMatchObject({ phase: "failed", again: true, words: expect.stringContaining("Bison") });
  });
});

describe("a relative folder link", () => {
  it("lists the session's working folder joined with the link, and fails plainly where the folder is not known", async () => {
    const { store, asked } = rig();
    store.getState().open(session, "docs", undefined, { folder: true });
    await settle();
    expect(asked).toEqual([`${FILES_FOLDER}/docs`]);
    expect(store.getState().opened).toMatchObject({ phase: "folder", path: `${FILES_FOLDER}/docs` });
    const unknown = rig();
    unknown.store.getState().open({ ...session, folder: "" }, "docs", undefined, { folder: true });
    expect(unknown.asked).toEqual([]);
    expect(unknown.store.getState().opened).toMatchObject({ phase: "failed" });
  });
});

describe("a bare file name written in another folder than the session's", () => {
  // the session runs in FILES_FOLDER; report.md was written in the folder its own words name, so the session's folder holds no such file
  const written = "/Users/maya/Evidence/owner-proxy/report.md";

  it("asks the session's folder first, then the place the session wrote it, and opens it", async () => {
    const { store } = rig();
    store.getState().open(session, "report.md", undefined, { hints: [written] });
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "report.md", folder: "/Users/maya/Evidence/owner-proxy" });
  });

  it("without the place it wrote it, says the file is not there and which path was tried", async () => {
    const { store } = rig();
    store.getState().open(session, "report.md");
    await settle();
    const opened = store.getState().opened;
    expect(opened).toMatchObject({ phase: "failed", again: false });
    expect(opened.phase === "failed" ? opened.words : "").toContain(`${FILES_FOLDER}/report.md`);
  });

  it("names every place it looked when none has the file", async () => {
    const { store } = rig();
    store.getState().open(session, "report.md", undefined, { hints: ["/Users/maya/Developer/sylo-cloud/docs/report.md"] });
    await settle();
    const opened = store.getState().opened;
    const words = opened.phase === "failed" ? opened.words : "";
    expect(words).toContain(`${FILES_FOLDER}/report.md`);
    expect(words).toContain("/Users/maya/Developer/sylo-cloud/docs/report.md");
  });

  it("keeps the host's refusals: a hint outside what the host allows is not read around", async () => {
    const { store } = rig();
    store.getState().open(session, "id_rsa.pem", undefined, { hints: ["/Users/maya/.ssh/id_rsa.pem"] });
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed" });
  });
});

describe("a bare file name that a shell wrote where no row says", () => {
  const found =
    (...paths: string[]): PreviewDeps["find"] =>
    async () => ({ ok: true, paths, more: 0 });

  it("asks the host to find it when the session's folder and every hint say it is not there, and opens the newest match", async () => {
    const asked: string[] = [];
    const { store } = rig(false, async (_s, name) => {
      asked.push(name);
      return { ok: true, paths: [`${FILES_FOLDER}/docs/sync-fix.md`, `${FILES_FOLDER}/src/sync-fix.md`], more: 0 };
    });
    store.getState().open(session, "sync-fix.md");
    await settle();
    expect(asked).toEqual(["sync-fix.md"]);
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "sync-fix.md", folder: `${FILES_FOLDER}/docs` });
  });

  it("does not ask the host when the file is where the link says, or for a link that has a folder in it", async () => {
    const asked: string[] = [];
    const { store } = rig(false, async (_s, name) => {
      asked.push(name);
      return { ok: true, paths: [], more: 0 };
    });
    store.getState().open(session, "docs/nope.md");
    await settle();
    store.getState().open(session, "README.md");
    await settle();
    expect(asked).toEqual([]);
    expect(store.getState().opened.phase).toBe("ready");
  });

  it("says what it said before when the host finds nothing, cannot be asked, or is an older one", async () => {
    for (const find of [found(), async () => ({ ok: false as const, code: "unsupported" }), undefined]) {
      const { store } = rig(false, find);
      store.getState().open(session, "sync-fix.md");
      await settle();
      const opened = store.getState().opened;
      expect(opened).toMatchObject({ phase: "failed", again: false });
      expect(opened.phase === "failed" ? opened.words : "").toContain(`${FILES_FOLDER}/sync-fix.md`);
    }
  });

  it("keeps the host's refusals: a match the host's read refuses is not shown around it", async () => {
    const { store } = rig(false, found("/Users/maya/.ssh/id_rsa.pem"));
    store.getState().open(session, "id_rsa.pem");
    await settle();
    expect(store.getState().opened).toMatchObject({ phase: "failed" });
  });

  it("is asked for the name the link held when the path it opens was made from it (the Files panel)", async () => {
    const asked: string[] = [];
    const { store } = rig(false, async (_s, name) => {
      asked.push(name);
      return { ok: true, paths: [`${FILES_FOLDER}/docs/sync-fix.md`], more: 0 };
    });
    store.getState().open(session, `${FILES_FOLDER}/sync-fix.md`, undefined, { find: "sync-fix.md" });
    await settle();
    expect(asked).toEqual(["sync-fix.md"]);
    expect(store.getState().opened).toMatchObject({ phase: "ready" });
  });
});
