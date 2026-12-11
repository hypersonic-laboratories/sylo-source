import type { AppEntry } from "@sylo/protocol/client/apps";
import { describe, expect, it } from "vitest";

import { BAR_DOCK } from "@/nav/dock-room";

import { addApp, entriesOf, hasRoomIn, keepApp, pinApp, placeApp } from "./places";

const rail = (room: number) => ({ room, draws: Number.POSITIVE_INFINITY });
const tabs = (entries: readonly AppEntry[]) => entries.filter((entry) => entry.place === "tab").map((entry) => entry.app);

describe("pinning into a dock", () => {
  const base = entriesOf(undefined);

  it("a phone's full bar gives the last app it draws up, and the record then holds five", () => {
    const pinned = pinApp(base, "mepedia", BAR_DOCK);
    expect(pinned.moved).toBe("library");
    expect(tabs(pinned.entries)).toEqual(["chat", "ideas", "feed", "tasks", "mepedia"]);
  });

  it("a rail with room takes a sixth app and gives none up", () => {
    const pinned = pinApp(base, "mepedia", rail(11));
    expect(pinned.moved).toBeUndefined();
    expect(tabs(pinned.entries)).toEqual(["chat", "ideas", "feed", "tasks", "library", "mepedia"]);
  });

  it("a full rail gives its last docked app up, and only then", () => {
    const six = pinApp(base, "mepedia", rail(11)).entries;
    expect(hasRoomIn(six, "tab", rail(6))).toBe(false);
    const full = pinApp(placeApp(six, "feed", "hidden"), "feed", rail(5));
    expect(full.moved).toBe("mepedia");
    expect(tabs(full.entries)).toEqual(["chat", "ideas", "tasks", "library", "feed"]);
  });

  it("a phone never gives up an app it does not draw: a desktop's sixth and seventh stay docked beside the bar's five", () => {
    const tab = (app: string): AppEntry => ({ app, place: "tab" });
    const record: AppEntry[] = [
      tab("chat"),
      tab("tasks"),
      tab("feed"),
      tab("ideas"),
      tab("mepedia"),
      tab("library"),
      tab("remote"),
      { app: "extra", place: "sidebar" },
    ];
    const pinned = pinApp(record, "extra", BAR_DOCK);
    // Mepedia is the bar's last app; Library and Remote are past it, and are not the bar's to give
    expect(pinned.moved).toBe("mepedia");
    expect(tabs(pinned.entries)).toEqual(["chat", "tasks", "feed", "ideas", "extra", "library", "remote"]);
    // a rail that holds all of them has room only while it is not full
    expect(pinApp(record, "extra", rail(9)).moved).toBeUndefined();
    expect(pinApp(record, "extra", rail(7)).moved).toBe("remote");
    // a window shorter than the record's docked apps still draws them all, so the last one drawn is the one that gives way
    expect(pinApp(record, "extra", rail(3)).moved).toBe("remote");
  });

  it("keeps and adds work to the window's room", () => {
    expect(tabs(keepApp(base, "mepedia", rail(11)).entries)).toContain("mepedia");
    expect(addApp(base, "mepedia", rail(11))).toEqual(base);
  });
});
