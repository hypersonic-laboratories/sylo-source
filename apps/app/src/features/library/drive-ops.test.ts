// The Drive's operations in the sample-data build: made, moved and renamed in memory on the sample folders, with the server's rules (no cycle, names unique in a
// folder with " (2)", depth); and in a signed-in build the words a refusal is told in.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildSampleFolders, folderOfSample } from "./sample-folders";
import type { LibraryItem } from "./types";

// the sample data's own modules read the dev flag at load
vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});
vi.mock("@/api", () => ({ MOCK: true }));

/** The sample items the tree places, by their ids (mock.ts builds the real ones from pictures a test cannot load). */
const IDS = ["letter-faucet", "porter-k7q2", "porter-k7q9", "hydro-september", "doc-pic1Sunset0Hills4Lisbo", "photo-pepper", "script-receipts"];
const sampleItems = (): LibraryItem[] =>
  IDS.map((id, n) => {
    const folder = folderOfSample(id);
    return {
      id,
      kind: "document",
      title: `${id}.pdf`,
      by: "you",
      addedAt: n,
      source: { kind: "stored", at: n, line: "Added from a device" },
      file: { name: `${id}.pdf`, mime: "application/pdf", path: "Files", bytes: 10 },
      document: { format: "PDF", pages: 1, excerpt: "", body: "" },
      ...(folder === undefined ? {} : { inFolder: folder }),
    } as LibraryItem;
  });

vi.mock("./store", async () => {
  const { createLibraryStore: create } = await vi.importActual<typeof import("./library-store")>("./library-store");
  const { buildSampleFolders: folders } = await vi.importActual<typeof import("./sample-folders")>("./sample-folders");
  const store = create({
    initial: [],
    initialFolders: folders("default"),
    folders,
    loading: false,
    samples: true,
    source: { files: async () => undefined, documents: async () => undefined, removeFile: async () => "done", removeDocument: async () => "done" },
    build: () => [],
    now: () => 0,
  });
  return { useLibrary: Object.assign(() => undefined, { getState: store.getState, setState: store.setState, subscribe: store.subscribe }) };
});

const { driveAvailable, makeFolder, moveItems, opWords, renameItem } = await import("./drive-ops");
const { useLibrary } = await import("./store");

const reset = () => useLibrary.setState({ items: sampleItems(), folders: buildSampleFolders("default") });
const named = (name: string, parent?: string) => useLibrary.getState().folders.find((f) => f.name === name && f.parent === parent);

beforeEach(reset);

describe("the sample build's Drive", () => {
  it("is always available, with the sample tree", () => {
    expect(driveAvailable()).toBe(true);
    const names = useLibrary.getState().folders.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["Trips", "Montreal 2026", "Lisbon ideas", "Home", "Bills", "Maya’s passport", "Pepper"]));
    const inFolder = (id: string) => useLibrary.getState().items.find((i) => i.id === id)?.inFolder;
    expect(inFolder("porter-k7q2")).toBe(named("Montreal 2026", "d-trips")?.id);
    expect(inFolder("hydro-september")).toBe(named("Bills", "d-home")?.id);
    expect(inFolder("doc-pic1Sunset0Hills4Lisbo")).toBe(named("Lisbon ideas", "d-trips")?.id);
    // a few stay at the top
    expect(inFolder("script-receipts")).toBeUndefined();
    expect(inFolder("photo-pepper")).toBe("d-pepper");
  });

  it("the empty dev set has no folders", () => {
    expect(buildSampleFolders("empty")).toEqual([]);
    expect(buildSampleFolders("pages")).toEqual([]);
  });

  it("makes a folder, and answers the existing one of that name instead of a twin", async () => {
    const made = await makeFolder("Taxes", null);
    expect(made).toMatchObject({ ok: true, name: "Taxes" });
    expect(useLibrary.getState().folders.some((f) => f.name === "Taxes" && f.parent === undefined)).toBe(true);
    const again = await makeFolder("taxes", null);
    expect(again).toMatchObject({ ok: true, id: made.ok ? made.id : "" });
    expect(useLibrary.getState().folders.filter((f) => f.name.toLowerCase() === "taxes")).toHaveLength(1);
    expect(await makeFolder("  ", null)).toEqual({ ok: false, words: "Give it a name" });
  });

  it("moves a folder and a file into a folder", async () => {
    const trips = "d-trips";
    expect(await moveItems(["d-passport", "letter-faucet"], trips)).toEqual({ ok: true });
    expect(useLibrary.getState().folders.find((f) => f.id === "d-passport")?.parent).toBe(trips);
    expect(useLibrary.getState().items.find((i) => i.id === "letter-faucet")?.inFolder).toBe(trips);
    expect(await moveItems(["d-passport"], null)).toEqual({ ok: true });
    expect(useLibrary.getState().folders.find((f) => f.id === "d-passport")?.parent).toBeUndefined();
  });

  it("refuses a folder into itself or under itself, and changes nothing", async () => {
    const before = useLibrary.getState().folders;
    expect(await moveItems(["d-trips"], "d-montreal")).toEqual({ ok: false, words: "A folder can’t go inside itself" });
    expect(await moveItems(["d-trips"], "d-trips")).toMatchObject({ ok: false });
    expect(useLibrary.getState().folders).toBe(before);
  });

  it("gives a name that clashes in the folder it lands in (2), as the server does", async () => {
    await makeFolder("Bills", "d-trips");
    expect(await moveItems(["d-bills"], "d-trips")).toEqual({ ok: true });
    expect(useLibrary.getState().folders.find((f) => f.id === "d-bills")?.name).toBe("Bills (2)");
    // a file keeps its extension: both are in Montreal 2026, so the second takes " (2)" before the dot
    expect(await renameItem("porter-k7q9", "porter-k7q2.pdf")).toEqual({ ok: true, id: "porter-k7q9", name: "porter-k7q2 (2).pdf" });
    expect(useLibrary.getState().items.find((i) => i.id === "porter-k7q9")?.title).toBe("porter-k7q2 (2).pdf");
  });

  it("renames a folder to a unique name and says the name used", async () => {
    expect(await renameItem("d-bills", "Home")).toEqual({ ok: true, id: "d-bills", name: "Home" });
    expect(await renameItem("d-home", "Pepper")).toEqual({ ok: true, id: "d-home", name: "Pepper (2)" });
    expect(await renameItem("nope", "x")).toMatchObject({ ok: false });
    expect(await renameItem("d-home", "")).toEqual({ ok: false, words: "Give it a name" });
  });

  it("renames a file: its title and its file's name", async () => {
    expect(await renameItem("hydro-september", "Hydro.pdf")).toEqual({ ok: true, id: "hydro-september", name: "Hydro.pdf" });
    const item = useLibrary.getState().items.find((i) => i.id === "hydro-september");
    expect(item?.title).toBe("Hydro.pdf");
    expect(item && "file" in item ? item.file?.name : undefined).toBe("Hydro.pdf");
  });
});

describe("a refusal in words", () => {
  it("says it plainly, never as a code", () => {
    expect(opWords("limit_reached", "move")).toBe("A folder can hold 10,000 items. Make a folder inside it.");
    expect(opWords("busy", "make")).toBe("Your Sylo is busy. Try again.");
    expect(opWords("full", "move")).toBe("Your Drive is full.");
    expect(opWords("invalid", "move")).toBe("That can’t go there");
    expect(opWords("invalid", "rename")).toBe("That name can’t be used");
    expect(opWords("unavailable", "make")).toBe("Couldn’t do that. Try again.");
  });
});
