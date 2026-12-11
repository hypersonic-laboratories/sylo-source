// Obsidian vaults on this Mac: the folders that hold a vault are listed, one macOS guards is kept with a line that Full Disk Access is
// needed, and a phone or a browser is told where to set it up.
import { describe, expect, it } from "vitest";

import type { ChosenFolder } from "@/core/desktop/hands-commands";
import { canAdd, nothingConnected, VAULTS, vaultName, vaultRows } from "./vaults";

const folder = (path: string, vault: boolean | null): ChosenFolder => ({ folder: path, sylo: false, see: "allow", change: "allow", delete: "ask", vault });

describe("vaults", () => {
  it("lists only the folders that hold a vault, named as Obsidian names them", () => {
    const rows = vaultRows({ folders: [folder("~/Sylo", false), folder("~/Documents/Field Notes", true), folder("~/Developer/Journal", true)] });
    expect(rows).toEqual([
      { id: "~/Documents/Field Notes", title: "Field Notes", line: "~/Documents/Field Notes", needsDisk: false },
      { id: "~/Developer/Journal", title: "Journal", line: "~/Developer/Journal", needsDisk: false },
    ]);
    expect(vaultRows({ folders: [] })).toEqual([]);
  });

  it("keeps a folder the Mac can't look into without Full Disk Access, and says so", () => {
    const rows = vaultRows({ folders: [folder("~/Documents/Locked Notes", null), folder("~/Projects", false)] });
    expect(rows).toEqual([
      { id: "~/Documents/Locked Notes", title: "Locked Notes", line: "~/Documents/Locked Notes · Needs Full Disk Access", needsDisk: true },
    ]);
    expect(VAULTS.needsDiskNote).toContain("Full Disk Access");
  });

  it("names a vault by the last part of its folder", () => {
    expect(vaultName("~/Notes")).toBe("Notes");
    expect(vaultName("~")).toBe("~");
    expect(vaultName("/Volumes/Work/Vault")).toBe("Vault");
  });

  it("offers Add a vault only to a linked Mac that is not paused", () => {
    expect(canAdd({ linked: true, paused: false })).toBe(true);
    expect(canAdd({ linked: false, paused: false })).toBe(false);
    expect(canAdd({ linked: true, paused: true })).toBe(false);
  });

  it("promises no asking before a note is added, and says where to set it up elsewhere, without a word for a helper", () => {
    const all = Object.values(VAULTS).join(" ");
    expect(VAULTS.elsewhere).toBe("Set up from the Sylo app on your Mac");
    expect(VAULTS.none).not.toMatch(/ask/i);
    expect(all).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });

  it("counts a vault as a connection, so Connectors stops saying nothing is connected", () => {
    // owner check of 9f70a27c: "Nothing is connected yet." under a linked vault
    expect(nothingConnected(true, { folders: [folder("~/Documents/Field Notes", true)] })).toBe(false);
    expect(nothingConnected(true, { folders: [folder("~/Documents/Locked Notes", null)] })).toBe(false);
    expect(nothingConnected(true, { folders: [folder("~/Projects", false)] })).toBe(true);
    expect(nothingConnected(true, { folders: [] })).toBe(true);
    // a phone, a browser tab or a status not read yet knows no vaults: the line is about the accounts alone
    expect(nothingConnected(true, undefined)).toBe(true);
    expect(nothingConnected(true, null)).toBe(true);
    expect(nothingConnected(false, { folders: [] })).toBe(false);
  });
});
