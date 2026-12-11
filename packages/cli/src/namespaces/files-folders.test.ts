// `sylo files folders`, `folder --make` and the folder moves: the lab catalogue's, where the host keeps the person's own folders.
import { describe, expect, test } from "vitest";
import { CommandLine } from "../command-line.ts";
import type { Files, FolderListing, SyloContext } from "../context.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { executeTool } from "../tool.ts";
import { syloNamespaces } from "./catalog.ts";
import { entry, FILE_ID, fakeFiles, OTHER_ID } from "./files.fixture.ts";
import { NOW } from "./session.fixture.ts";

const LAB = CommandLine.build(syloNamespaces({ testActions: true, folders: true }));
const DEFAULT = CommandLine.build(syloNamespaces({ testActions: true }));

interface Folded extends Files {
  readonly asked: { listed: unknown[]; made: string[]; moved: unknown[] };
}

function folded(listing: FolderListing | null = { lines: [{ path: "Taxes", items: 3 }], more: 0 }): Folded {
  const asked: Folded["asked"] = { listed: [], made: [], moved: [] };
  return {
    ...fakeFiles({ reachesAll: true }),
    asked,
    folders: async (query) => {
      asked.listed.push(query);
      return listing ?? undefined;
    },
    makeFolder: async (path) => {
      asked.made.push(path);
      return { path, made: path.split("/").length };
    },
    moveItems: async (change) => {
      asked.moved.push(change);
      return { files: change.files.map((id) => entry({ id })), ...(change.folder === undefined ? {} : { folder: change.folder }) };
    },
  };
}

async function run(line: CommandLine<SyloContext>, files: Files, command: string): Promise<string> {
  const fake = fakeContext({ now: NOW });
  const ctx: SyloContext = { ...fake.ctx, files };
  return (await executeTool(line, { command }, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal, onInternalError: () => undefined }))
    .text;
}

describe("sylo files folders", () => {
  test("shows one quoted path a line with its item count, and asks for the tree under a path", async () => {
    const files = folded({
      lines: [
        { path: "Taxes", items: 3 },
        { path: "Taxes/2025", items: 1 },
      ],
      more: 4,
    });
    const text = await run(LAB, files, "sylo files folders --path Taxes --depth 3");
    expect(text).toContain('"Taxes", 3 items');
    expect(text).toContain('"Taxes/2025", 1 item\n');
    expect(text).toContain("and 4 more folders.");
    expect(files.asked.listed).toEqual([{ path: "Taxes", depth: 3, limit: 200 }]);
  });

  test("says so when there are none, and refuses a path no folder has", async () => {
    expect(await run(LAB, folded({ lines: [], more: 0 }), "sylo files folders")).toContain("No folders yet.");
    expect(await run(LAB, folded(null), "sylo files folders --path Nope")).toContain("No folder or file has that path or id.");
  });

  test("is refused where the host keeps no folders of its own", async () => {
    expect(await run(LAB, fakeFiles({ reachesAll: true }), "sylo files folders")).toContain("not kept here");
  });

  test("is not in the default catalogue at all", async () => {
    expect(await run(DEFAULT, folded(), "sylo files folders")).not.toContain("Taxes");
    expect(DEFAULT.catalog.actions.some((action) => action.namespace === "files" && action.action === "folders")).toBe(false);
    expect(LAB.catalog.actions.some((action) => action.namespace === "files" && action.action === "folders")).toBe(true);
  });
});

describe("sylo files folder --make", () => {
  test("makes every missing level and says how many were new", async () => {
    const files = folded();
    expect(await run(LAB, files, "sylo files folder --make Wedding/Venues/Shortlist")).toContain('Made "Wedding/Venues/Shortlist", 3 new levels.');
    expect(files.asked.made).toEqual(["Wedding/Venues/Shortlist"]);
  });

  test("takes a path past 255 characters, up to 4,096, and refuses a bad one", async () => {
    const deep = Array.from({ length: 40 }, (_, index) => `level-number-${index}-with-a-long-name`).join("/");
    expect(deep.length).toBeGreaterThan(255);
    expect(await run(LAB, folded(), `sylo files folder --make ${deep}`)).toContain("Made");
    expect(await run(LAB, folded(), "sylo files folder --make a/../b")).toContain("--path is folder names joined by a slash");
  });
});

describe("sylo files move with several files or a folder", () => {
  test("files up to 50 files at once into a folder", async () => {
    const files = folded();
    const text = await run(LAB, files, `sylo files move --file ${FILE_ID} --file ${OTHER_ID} --path Wedding/Shortlist`);
    expect(text.split("\n").filter((each) => each.startsWith("Changed #"))).toHaveLength(2);
    expect(files.asked.moved).toEqual([{ files: [FILE_ID, OTHER_ID], path: "Wedding/Shortlist" }]);
  });

  test("moves and renames a folder by its path", async () => {
    const files = folded();
    expect(await run(LAB, files, "sylo files move --folder Wedding/Shortlist --name Final")).toContain('Changed folder "Wedding/Shortlist"');
    expect(await run(LAB, files, "sylo files move --folder Wedding/Final --path Archive")).toContain("Changed folder");
    expect(files.asked.moved).toEqual([
      { files: [], folder: "Wedding/Shortlist", name: "Final" },
      { files: [], folder: "Wedding/Final", path: "Archive" },
    ]);
  });

  test("refuses a name for several items and a move that says nothing", async () => {
    const files = folded();
    expect(await run(LAB, files, `sylo files move --file ${FILE_ID} --file ${OTHER_ID} --name x`)).toContain("renames one item");
    expect(await run(LAB, files, `sylo files move --file ${FILE_ID}`)).toContain("Give --name, --path or --no-folder.");
    expect(await run(LAB, files, "sylo files move --path A")).toContain("Give --file or --folder.");
    expect(files.asked.moved).toEqual([]);
  });

  test("keeps the one-file move of the default catalogue as it was", async () => {
    const files = fakeFiles({ reachesAll: true });
    expect(await run(DEFAULT, files, `sylo files move --file ${FILE_ID} --path Taxes/2026`)).toContain("Changed #");
    expect(files.moved).toEqual([{ id: FILE_ID, change: { path: "Taxes/2026" } }]);
  });
});
