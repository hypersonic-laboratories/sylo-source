import { describe, expect, it } from "vitest";
import { closeFilesPanel, type FolderListing, openFilesPanel, revealFolder, TREE, treeRows, treeWidth, useFilesPanel } from "./files-panel";
import type { Session } from "./model";
import type { CodeSource, Listing } from "./source";
import { useCode } from "./store";

const ready = (...names: [string, "folder" | "file"][]): FolderListing => ({ phase: "ready", entries: names.map(([name, kind]) => ({ name, kind })), more: 0 });

const listings: Record<string, FolderListing> = {
  "~/app": ready(["docs", "folder"], ["src", "folder"], ["README.md", "file"]),
  "~/app/src": ready(["main.ts", "file"], ["util", "folder"]),
  "~/app/src/util": ready(["dates.ts", "file"]),
};

describe("the Files panel's tree", () => {
  it("lists the session's folder, and a folder's own entries under it once it is open, one level deeper", () => {
    const closed = treeRows("~/app/", listings, new Set(), "");
    expect(closed.map((r) => r.name)).toEqual(["docs", "src", "README.md"]);
    const open = treeRows("~/app", listings, new Set(["~/app/src"]), "");
    expect(open.map((r) => `${r.depth}:${r.name}`)).toEqual(["0:docs", "0:src", "1:main.ts", "1:util", "0:README.md"]);
    expect(open.find((r) => r.name === "src")?.open).toBe(true);
  });

  it("filters by name, keeping the folders above a match, among what has been listed only", () => {
    const rows = treeRows("~/app", listings, new Set(), "DATES");
    expect(rows.map((r) => r.path)).toEqual(["~/app/src", "~/app/src/util", "~/app/src/util/dates.ts"]);
    // docs was never listed: nothing in it can match, and it is not asked for
    expect(treeRows("~/app", listings, new Set(), "nothing-here")).toEqual([]);
  });

  it("draws nothing before the folder is listed", () => {
    expect(treeRows("~/other", listings, new Set(), "")).toEqual([]);
  });
});

describe("the line between the file and the tree", () => {
  it("starts at the first width, keeps the person's, never narrower than the least, and always leaves the file its own", () => {
    expect(treeWidth(1000, null)).toBe(TREE.initial);
    expect(treeWidth(1000, 400)).toBe(400);
    expect(treeWidth(1000, 20)).toBe(TREE.min);
    expect(treeWidth(600, 500)).toBe(600 - TREE.fileMin);
    // a panel too narrow for both keeps the tree at its least
    expect(treeWidth(300, 500)).toBe(TREE.min);
  });
});

describe("a folder link to a folder made after the tree listed its parent", () => {
  const session = { key: "s-1", hostId: "host-1", run: undefined, session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", folder: "/work/app" } as unknown as Session;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("lists the folders above it again, keeps what the tree showed until the new listing is there, and shows the new folder", async () => {
    const disk: Record<string, readonly { name: string; kind: "folder" | "file" }[]> = { "/work/app": [{ name: "src", kind: "folder" }] };
    const asked: string[] = [];
    const listing = async (_session: Session, path: string): Promise<Listing> => {
      asked.push(path);
      const entries = disk[path];
      return entries === undefined ? { ok: false, code: "not_found" } : { ok: true, name: path.split("/").pop() ?? path, entries, more: 0, truncated: false };
    };
    useCode.setState({ source: { listing } as unknown as CodeSource });
    openFilesPanel(session);
    await settle();
    expect(treeRows("/work/app", useFilesPanel.getState().listings, new Set(), "").map((row) => row.name)).toEqual(["src"]);
    // the person (or a program) makes notes/deep after the root was listed
    disk["/work/app"] = [
      { name: "notes", kind: "folder" },
      { name: "src", kind: "folder" },
    ];
    disk["/work/app/notes"] = [{ name: "deep", kind: "folder" }];
    disk["/work/app/notes/deep"] = [{ name: "plan.md", kind: "file" }];
    asked.length = 0;
    revealFolder(session, "/work/app/notes/deep");
    // while the new listing is on its way the tree still shows the old one, not a blank
    expect(useFilesPanel.getState().listings["/work/app"]?.phase).toBe("ready");
    await settle();
    const rows = treeRows("/work/app", useFilesPanel.getState().listings, useFilesPanel.getState().expanded, "");
    expect(rows.map((row) => `${row.depth}:${row.name}`)).toEqual(["0:notes", "1:deep", "2:plan.md", "0:src"]);
    expect(asked).toContain("/work/app");
    closeFilesPanel();
  });

  it("does not list a folder above again when its listing already holds the next name on the way", async () => {
    const disk: Record<string, readonly { name: string; kind: "folder" | "file" }[]> = {
      "/work/app": [{ name: "src", kind: "folder" }],
      "/work/app/src": [{ name: "a.ts", kind: "file" }],
    };
    const asked: string[] = [];
    const listing = async (_session: Session, path: string): Promise<Listing> => {
      asked.push(path);
      return { ok: true, name: "x", entries: disk[path] ?? [], more: 0, truncated: false };
    };
    useCode.setState({ source: { listing } as unknown as CodeSource });
    openFilesPanel({ ...session, key: "s-2" });
    await settle();
    asked.length = 0;
    revealFolder({ ...session, key: "s-2" }, "/work/app/src");
    await settle();
    expect(asked).toEqual(["/work/app/src"]);
    closeFilesPanel();
  });
});
