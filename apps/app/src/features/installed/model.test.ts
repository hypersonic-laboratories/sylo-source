import { describe, expect, it } from "vitest";
import type { AppDef } from "@/apps/registry";
import { ALL_TABS } from "@/nav/tab-table";
import { filePathOf } from "../../../test-support/file-path";
import {
  ADD_WAIT_MS,
  addableHere,
  addedLine,
  addRefusalWords,
  addRows,
  afterAdd,
  builtinAppAbout,
  hiddenWhileJustAdded,
  isOwnSoul,
  kindOf,
  OWN_SOUL,
  placeWord,
  segmentOf,
  stillWaiting,
} from "./model";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

describe("the words for what comes with Sylo", () => {
  it("has a page's words for every app the build ships, and none for an id it does not", () => {
    for (const tab of ALL_TABS) expect(builtinAppAbout(tab.id), tab.id).toBeDefined();
    expect(builtinAppAbout("remote")?.about).toBeTruthy();
    expect(builtinAppAbout("a-habits")).toBeUndefined();
  });

  it("reads the segment of the page from the address, apps when it names none", () => {
    expect(kindOf("skills")).toBe("skill");
    expect(kindOf("souls")).toBe("soul");
    expect(kindOf("apps")).toBe("app");
    expect(kindOf(undefined)).toBe("app");
    expect(kindOf("constructor")).toBe("app");
    expect(segmentOf("soul")).toBe("souls");
  });

  it("names an app's place in Manage apps' words", () => {
    expect(placeWord("tabbar")).toBe("Tab bar");
    expect(placeWord("hidden")).toBe("Not shown");
    expect(placeWord(null)).toBeUndefined();
  });
});

describe("your Sylo's own soul", () => {
  it("is the one built-in soul under its id, and never an installed soul that carries the same id", () => {
    expect(isOwnSoul({ kind: "soul", id: OWN_SOUL, origin: "builtin" })).toBe(true);
    expect(isOwnSoul({ kind: "soul", id: OWN_SOUL, origin: "pod" })).toBe(false);
    expect(isOwnSoul({ kind: "skill", id: OWN_SOUL, origin: "builtin" })).toBe(false);
  });
});

describe("apps to add from the apps page", () => {
  const app = (id: string, kind: AppDef["kind"], needs?: "code-host"): AppDef => ({
    id,
    name: id,
    kind,
    place: "tab",
    ...(needs === undefined ? {} : { needs }),
  });
  const all = [app("chat", "built-in"), app("music", "addable"), app("remote", "addable", "code-host")];

  it("lists the addable app with nothing it waits on, until it is added", () => {
    expect(addableHere(all, () => false).map((each) => each.id)).toEqual(["music"]);
    expect(addableHere(all, (id) => id === "music")).toEqual([]);
  });
});

describe("an app just added", () => {
  const app = (id: string): AppDef => ({ id, name: id, kind: "addable", place: "tab" });
  const all = [app("music"), app("notes")];

  it("stays in its group, as added, until the screen is next opened", () => {
    expect(addRows(all, () => false, []).map((row) => [row.app.id, row.added])).toEqual([
      ["music", false],
      ["notes", false],
    ]);
    expect(addRows(all, (id) => id === "music", ["music"]).map((row) => [row.app.id, row.added])).toEqual([
      ["music", true],
      ["notes", false],
    ]);
    expect(addRows(all, (id) => id === "music", [])).toEqual([{ app: all[1], added: false }]);
  });

  it("says where it went: the bar when there was room, the apps list on a full bar", () => {
    expect(addedLine("tabbar")).toBe("On your bottom bar");
    expect(addedLine("sidebar")).toBe("In your apps list");
    expect(addedLine(null)).toBe("In your apps list");
  });
});

describe("a press on Add", () => {
  it("keeps a taken add as just added", () => {
    expect(afterAdd(true, "music", [], undefined)).toEqual({ justAdded: ["music"], refusal: undefined });
  });

  it("says why a refused add was refused: the connection's bar, or that nothing was sent", () => {
    expect(afterAdd(false, "remote", [], "device_required")).toEqual({ justAdded: [], refusal: "device_required" });
    expect(afterAdd(false, "music", [], undefined)).toEqual({ justAdded: [], refusal: "not_ready" });
  });
});

describe("the words of a refused add", () => {
  it("are a different sentence for each reason, and the connection sentence only for not_ready", () => {
    const words = (["device_required", "not_ready", "not_answered"] as const).map(addRefusalWords);
    expect(new Set(words).size).toBe(3);
    expect(addRefusalWords("device_required")).toBe("Add this from Sylo on your phone or computer.");
    expect(words.filter((line) => /connection/i.test(line))).toEqual([addRefusalWords("not_ready")]);
  });

  it("are the screen's only words for a failed add: it holds none of its own", () => {
    const source = fs.readFileSync(filePathOf(new URL("./InstalledScreen.tsx", import.meta.url)), "utf8");
    expect(source).not.toMatch(/Check your connection|Couldn.t add|hasn.t added|from Sylo on your phone/);
  });
});

describe("an Add the record has not brought back", () => {
  it("is waiting only while the record lacks the app, and is given up after a bound", () => {
    expect(stillWaiting(["music"], () => false)).toEqual(["music"]);
    expect(stillWaiting(["music"], (id) => id === "music")).toEqual([]);
    expect(ADD_WAIT_MS).toBeGreaterThan(0);
    expect(ADD_WAIT_MS).toBeLessThanOrEqual(15_000);
  });

  it("leaves an app just added out of the list above, so it is on the screen once", () => {
    const rows = [
      { id: "music", kind: "app" },
      { id: "remote", kind: "app" },
      { id: "music", kind: "skill" },
    ];
    expect(hiddenWhileJustAdded(rows, ["music"])).toEqual([
      { id: "remote", kind: "app" },
      { id: "music", kind: "skill" },
    ]);
    expect(hiddenWhileJustAdded(rows, [])).toEqual(rows);
  });
});
