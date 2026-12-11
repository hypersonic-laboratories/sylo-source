import { describe, expect, it } from "vitest";
import { startedLine, threadMenuKeys } from "./menu-items";

describe("threadMenuKeys", () => {
  it("opens the header's menu with Search, then Rename, Pin, Archive, Delete", () => {
    expect(threadMenuKeys({ archived: false, search: true })).toEqual(["search", "rename", "pin", "archive", "delete"]);
  });

  it("leaves Search out of the sidebar's menu, and offers Unarchive on an archived chat", () => {
    expect(threadMenuKeys({ archived: false, search: false })).not.toContain("search");
    expect(threadMenuKeys({ archived: true, search: false })).toEqual(["rename", "pin", "unarchive", "delete"]);
  });
});

describe("startedLine", () => {
  it("dates the line when the chat began", () => {
    expect(startedLine(Date.UTC(2026, 9, 8, 12, 0))).toMatch(/^Oct \d, 2026 at \d{1,2}:\d{2}\s?[AP]M$/);
  });

  it("shows no date row while the time isn't known: 0 is no time, never 1969", () => {
    expect(startedLine(0)).toBeNull();
  });
});
