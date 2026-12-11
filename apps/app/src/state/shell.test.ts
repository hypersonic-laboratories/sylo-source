// The shell's snapshot as the app makes it (./shell.ts): over the app's storage and the registry, wiped with the cache.
import { describe, expect, test } from "vitest";

import { closeCache } from "@/core/cache/cache";
import { SHELL_KEY } from "@/core/cache/shell-snapshot";

import { APPS } from "../apps/registry";
import { shell } from "./shell";
import { kv } from "./storage";

const OWNER = "AAAAAAAAAAAAAAAAAAAAAA";

function keepOne() {
  shell.adopt(OWNER);
  shell.keepApps([
    { app: "chat", place: "tab" },
    { app: "feed", place: "tab" },
    { app: "a-hub-tool", place: "hidden" },
  ]);
  shell.flush();
}

describe("the snapshot over the app's storage and registry", () => {
  test("it is written under its one key, with the apps this build ships and no others", () => {
    keepOne();
    const written = JSON.parse(kv.getString(SHELL_KEY) ?? "null");
    expect(written.apps.map((a: { id: string }) => a.id)).toEqual(["chat", "feed"]);
    expect(APPS.map((app) => app.id)).toContain("feed");
    expect(JSON.stringify(written)).not.toContain("hub-tool");
  });

  test("a wipe of the cache deletes it, from the disk and from what is drawn", () => {
    keepOne();
    expect(kv.getString(SHELL_KEY)).toBeDefined();
    closeCache({ wipe: true });
    expect(kv.getString(SHELL_KEY)).toBeUndefined();
    expect(shell.entries()).toBeUndefined();
  });

  test("a close that is not a wipe (the app going away) keeps it", () => {
    keepOne();
    closeCache({ wipe: false });
    expect(kv.getString(SHELL_KEY)).toBeDefined();
  });
});
