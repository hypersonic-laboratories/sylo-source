// Locked in the lab's `sylo files`: one line says it is there, a path in it is not found while it is closed, filing into it is a card the person's device answers, and
// `open-locked` asks for one request and prints what the person let it see.
import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import { CommandLine } from "../command-line.ts";
import type { Files, LockedFiles, SyloContext } from "../context.ts";
import { ManualsRead } from "../run.ts";
import { fakeContext } from "../testing.ts";
import { executeTool } from "../tool.ts";
import { syloNamespaces } from "./catalog.ts";
import { entry, FILE_ID, fakeFiles } from "./files.fixture.ts";
import { LOCKED_LINE } from "./files.ts";
import { NOW } from "./session.fixture.ts";

const LAB = CommandLine.build(syloNamespaces({ testActions: true, folders: true }));
const DEFAULT = CommandLine.build(syloNamespaces({ testActions: true }));

interface Calls {
  opened: number;
  moved: { files: readonly string[]; folder?: string }[];
  listed: unknown[];
}

function lockedFiles(
  options: { open?: "opened" | "declined" | "none" | "limit" | "refuse"; isOpen?: boolean; exists?: boolean } = {},
): Files & { readonly calls: Calls } {
  const calls: Calls = { opened: 0, moved: [], listed: [] };
  const locked: LockedFiles = {
    exists: () => options.exists ?? true,
    isOpen: () => options.isOpen ?? false,
    open: async () => {
      calls.opened += 1;
      if (options.open === "refuse") {
        throw new CommandError({ code: "not_allowed", message: "Locked opens or takes files only when the person's own words in this chat ask for it." });
      }
      return options.open ?? "opened";
    },
    moveIn: async (change) => {
      calls.moved.push({ ...change });
      return change.files.length + (change.folder === undefined ? 0 : 1);
    },
  };
  const base = fakeFiles({ reachesAll: true });
  return {
    ...base,
    calls,
    locked,
    folders: async (query) => {
      calls.listed.push(query);
      return { lines: [], more: 0 };
    },
    makeFolder: async (path) => ({ path, made: 1 }),
    moveItems: async (change) => ({ files: change.files.map((id) => entry({ id })) }),
    list: async (query) => {
      calls.listed.push(query);
      return options.isOpen === true ? [entry({ name: "passport.pdf", path: "Locked" })] : [];
    },
  };
}

async function run(line: CommandLine<SyloContext>, files: Files, command: string): Promise<string> {
  const fake = fakeContext({ now: NOW });
  const ctx: SyloContext = { ...fake.ctx, files };
  return (await executeTool(line, { command }, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal, onInternalError: () => undefined }))
    .text;
}

describe("Locked in sylo files", () => {
  test("the whole list and the tree say once that Locked is there, and say nothing of what is in it; a search or a folder does not", async () => {
    const files = lockedFiles();
    expect(await run(LAB, files, "sylo files list")).toContain(LOCKED_LINE);
    expect(await run(LAB, files, "sylo files folders")).toContain(LOCKED_LINE);
    expect(await run(LAB, files, "sylo files list --query tax")).not.toContain("Locked");
    expect(await run(LAB, lockedFiles({ exists: false }), "sylo files list")).not.toContain("Locked");
  });

  test("a path in Locked is not found while it is closed, from every command that reads a path; open for this request, a list reads it", async () => {
    const files = lockedFiles();
    for (const command of [
      "sylo files list --path Locked",
      "sylo files list --path locked/Trips",
      "sylo files folders --path Locked/Trips",
      "sylo files folder --make Locked/Trips",
      `sylo files move --file ${FILE_ID} --path Locked/Trips`,
      "sylo files move --folder Locked/Trips --path Archive",
    ]) {
      const text = await run(LAB, files, command);
      expect(text, command).toContain("not_found");
      expect(text, command).toContain("you can't see inside it");
    }
    expect(files.calls.listed).toEqual([]);
    const open = lockedFiles({ isOpen: true });
    expect(await run(LAB, open, "sylo files list --path Locked/Trips")).toContain("passport.pdf");
    // open for a look is not open to write in: a folder made or a file moved under Locked/ is still not found
    expect(await run(LAB, open, "sylo files folder --make Locked/Trips")).toContain("not_found");
    expect(await run(LAB, open, `sylo files move --file ${FILE_ID} --path Locked/Trips`)).toContain("not_found");
  });

  test("moving into Locked moves nothing: it asks their device and says so, for a file, a folder and a document's copy", async () => {
    const files = lockedFiles();
    const text = await run(LAB, files, `sylo files move --file ${FILE_ID} --path Locked`);
    expect(text).toBe("Asked them to confirm on their phone. Once they do, it moves into Locked and you can't see it there.");
    expect(files.calls.moved).toEqual([{ files: [FILE_ID] }]);
    await run(LAB, files, "sylo files move --folder Taxes --path locked");
    expect(files.calls.moved.at(-1)).toEqual({ files: [], folder: "Taxes" });
  });

  test("open-locked asks once, prints a refusal as one, and a no as one line with nothing else", async () => {
    expect(await run(LAB, lockedFiles({ open: "declined" }), "sylo files open-locked")).toBe("They didn't open it.");
    expect(await run(LAB, lockedFiles({ open: "none" }), "sylo files open-locked")).toBe("They didn't open it.");
    expect(await run(LAB, lockedFiles({ open: "limit" }), "sylo files open-locked")).toContain("limit_reached");
    expect(await run(LAB, lockedFiles({ open: "refuse" }), "sylo files open-locked")).toContain("not_allowed");
    const opened = lockedFiles({ open: "opened", isOpen: true });
    expect(await run(LAB, opened, "sylo files open-locked")).toContain("passport.pdf");
    expect(opened.calls.opened).toBe(1);
  });

  test("the default catalogue has no open-locked", async () => {
    expect(await run(DEFAULT, lockedFiles(), "sylo files open-locked")).not.toContain("passport");
  });
});
