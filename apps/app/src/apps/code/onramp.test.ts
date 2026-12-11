import { beforeEach, describe, expect, it } from "vitest";

import { chooseComputer, chooseFromHeader } from "./choices";
import { createFixture } from "./fixture";
import { useFolders } from "./folders";
import { isOff, typedFolder } from "./model";

describe("the folder picker's typed folder", () => {
  it("makes a row to start in for a folder in the home folder, and none for anything else", () => {
    expect(typedFolder("~/Developer/app")).toEqual({ id: "~/Developer/app", label: "Start in ~/Developer/app" });
    expect(typedFolder("  Developer/app/ ")?.id).toBe("~/Developer/app");
    expect(typedFolder("~")).toBeUndefined();
    expect(typedFolder("/Users/maya/app")).toBeUndefined();
    expect(typedFolder("~/../etc")).toBeUndefined();
    expect(typedFolder("")).toBeUndefined();
  });

  it("names the computer it starts on when more than one is on", () => {
    expect(typedFolder("~/Developer/app", "Bison")).toEqual({ id: "~/Developer/app", label: "Start in ~/Developer/app on Bison" });
    expect(typedFolder("~", "Bison")).toBeUndefined();
  });
});

describe("choosing the computer to start on", () => {
  it("sets the computer and leaves another computer's folder behind", () => {
    expect(chooseComputer({ hostId: "a" }, "b")).toEqual({ hostId: "b", folder: undefined });
    expect(chooseComputer({ hostId: "a" }, "a")).toEqual({ hostId: "a" });
    expect(chooseComputer({}, "a")).toEqual({ hostId: "a", folder: undefined });
  });

  it("keeps the folder on screen when the header picks the computer already shown (nothing chosen before, or the saved one is offline)", () => {
    // nothing chosen before: the computer on screen holds the folder, so picking it keeps the folder (it used to be cleared)
    expect(chooseFromHeader({}, "shown", "shown")).toEqual({ hostId: "shown" });
    // another computer than the one that holds the folder leaves it behind
    expect(chooseFromHeader({}, "shown", "other")).toEqual({ hostId: "other", folder: undefined });
    expect(chooseFromHeader({ hostId: "shown" }, "shown", "other")).toEqual({ hostId: "other", folder: undefined });
    // the saved computer is offline and another is on screen: its folder is the saved one's, so picking the one shown does not carry it over
    expect(chooseFromHeader({ hostId: "saved" }, "shown", "shown")).toEqual({ hostId: "shown", folder: undefined });
  });
});

describe("the scripted computers that have Remote off or no folder", () => {
  beforeEach(() => useFolders.getState().clear());

  it("say off when Remote is off there, and the sessions they list are not readable", async () => {
    const host = createFixture("remoteoff", { hold: true });
    await useFolders.getState().load(host, "host-bison", host.snapshot().sessions);
    const known = useFolders.getState().byHost["host-bison"];
    expect(known !== undefined && known !== "loading" ? known.off : undefined).toBe(true);
    expect(host.snapshot().sessions.every((s) => s.readable === false)).toBe(true);
    expect(isOff(known, host.snapshot().sessions, "host-bison")).toBe(true);
  });

  it("are off by their shape alone when a connection cannot carry the word", async () => {
    const host = createFixture("remoteoff", { hold: true });
    const dumb = { ...host, folders: () => Promise.resolve({ folders: [] }) };
    await useFolders.getState().load(dumb, "host-bison", host.snapshot().sessions);
    expect(isOff(useFolders.getState().byHost["host-bison"], host.snapshot().sessions, "host-bison")).toBe(true);
  });

  it("are not off when Remote is on and there is no folder yet", async () => {
    const host = createFixture("nofolders", { hold: true });
    await useFolders.getState().load(host, "host-bison", host.snapshot().sessions);
    const known = useFolders.getState().byHost["host-bison"];
    expect(known !== undefined && known !== "loading" ? known.folders : undefined).toEqual([]);
    expect(isOff(known, host.snapshot().sessions, "host-bison")).toBe(false);
  });

  it("list a session in a guarded place with its place, and the other computer of two stays on", async () => {
    const guarded = createFixture("access", { hold: true })
      .snapshot()
      .sessions.filter((s) => s.readable === false);
    expect(guarded.map((s) => s.access)).toEqual(["documents", "desktop"]);
    const host = createFixture("twooff", { hold: true });
    await useFolders.getState().load(host, "host-bison", host.snapshot().sessions);
    await useFolders.getState().load(host, "host-pro", host.snapshot().sessions);
    const { byHost } = useFolders.getState();
    expect(isOff(byHost["host-bison"], host.snapshot().sessions, "host-bison")).toBe(true);
    expect(isOff(byHost["host-pro"], host.snapshot().sessions, "host-pro")).toBe(false);
  });
});
