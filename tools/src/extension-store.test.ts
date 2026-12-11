import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as table from "@sylo/protocol/extension-store";
import { describe, expect, it } from "vitest";

// The extension's store item for each environment is written once (packages/protocol/src/extension-store.ts). What keeps that true is held
// here: the one copy that cannot import it says the same, no other source file writes an item id, and the table loads with nothing installed.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MODULE = "packages/protocol/src/extension-store.ts";
const DESKTOP = "apps/desktop/src-tauri/src/hands/browser_manifest.rs";
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

/** A Rust `Option<&str>` constant of the desktop app's, as the table would write it: the id, or undefined for `None`. */
function rustOption(name: string): string | undefined {
  const found = [...read(DESKTOP).matchAll(new RegExp(`^const ${name}: Option<&str> = (?:Some\\("([a-p]{32})"\\)|(None));$`, "gm"))];
  expect(found, name).toHaveLength(1);
  return found[0]?.[1];
}

describe("the desktop app's copy of the store items", () => {
  it("says what the table says for staging and for production", () => {
    expect(rustOption("STAGING_STORE_ID")).toBe(table.EXTENSION_STORE_ITEMS.staging);
    expect(rustOption("PRODUCTION_STORE_ID")).toBe(table.EXTENSION_STORE_ITEMS.production);
  });

  it("gives each release channel its own environment's item, and a developer's build staging's", () => {
    const arms = read(DESKTOP).match(/^fn web_store_id\(channel: Option<&str>\) -> Option<&'static str> \{\n {4}match channel \{\n((?: {8}.*\n)+) {4}\}\n\}$/m);
    const body = arms?.[1] ?? "";
    expect(body.split("\n").filter((line) => line !== "")).toHaveLength(3);
    expect(body).toMatch(/^ {8}None \| Some\("staging"\) => STAGING_STORE_ID,$/m);
    expect(body).toMatch(/^ {8}Some\("production"\) => PRODUCTION_STORE_ID,$/m);
    expect(body).toMatch(/^ {8}Some\(_\) => None,$/m);
  });
});

// Source that writes an item id without being the table or the copy held above, and why it may.
const MENTIONS: Readonly<Record<string, string>> = {
  "apps/desktop/src-tauri/src/opener.rs": "unit tests at the end of the file",
};
const SEARCHED = ["apps", "packages", "tools", "scripts", ".github"];
const NOT_SEARCHED = ["**/*.test.ts", "**/*.test.tsx", "**/*.test.mjs", "**/test/**", "**/tests/**", "**/*.md"];
// The public item, production's, written out: searched for whatever the table says, so a reader that writes it is found too.
const PUBLIC_ITEM = "jlbpfmfleabadilfbkchjbcnpmpmikco";

describe("the rest of the source", () => {
  const ids = [...new Set([...Object.values(table.EXTENSION_STORE_ITEMS).filter((id) => id !== undefined), PUBLIC_ITEM])];
  const search = spawnSync(
    "git",
    ["grep", "--untracked", "-l", "-F", ...ids.flatMap((id) => ["-e", id]), "--", ...SEARCHED, ...NOT_SEARCHED.map((path) => `:(exclude)${path}`)],
    { cwd: ROOT, encoding: "utf8" },
  );
  const naming = search.stdout.split("\n").filter((file) => file !== "");

  // A second place an id is written is a second place for it to name the wrong environment's item: it reads the table instead.
  it("writes an item id only in the table, the desktop app's copy and where this file lists", () => {
    expect(search.status, search.stderr).toBe(0);
    expect(naming.sort()).toEqual([MODULE, DESKTOP, ...Object.keys(MENTIONS)].sort());
  });
});

describe("the table's module", () => {
  // The release tool's plan runs before any install, and the extension's build script under plain Node: both read the source as it is.
  it.each([
    ["the package's name", "@sylo/protocol/extension-store"],
    ["its path", pathToFileURL(join(ROOT, MODULE)).href],
  ])("loads under plain Node by %s", (_, specifier) => {
    const script = `const m = await import(${JSON.stringify(specifier)}); console.log(JSON.stringify([m.extensionStoreId("staging"), m.extensionStoreId("production") ?? null]));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { cwd: join(ROOT, "tools"), encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual(["ibjjkpklpgadghnpbgffdbbhclipigfl", PUBLIC_ITEM]);
  });

  it("imports nothing", () => {
    expect(read(MODULE)).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(/m);
  });

  // The release tool reads the deployment table the same way, for the web app each store build answers: that table imports nothing either.
  it("is read with the deployment table by the release tool under plain Node", () => {
    const tool = pathToFileURL(join(ROOT, "tools/src/extension-release.ts")).href;
    const script = `const m = await import(${JSON.stringify(tool)}); console.log(JSON.stringify([m.storeItemFor("production"), m.tagPrefixFor("production")]));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { cwd: join(ROOT, "tools"), encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual([PUBLIC_ITEM, "extension-production-v"]);
    expect(read("packages/protocol/src/deployments.ts")).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(/m);
  });
});
