import { describe, expect, test } from "vitest";

import { badgeFor, spokenTab } from "./tab-badge";
import { ALL_TABS } from "./tab-table";

describe("a tab's badge", () => {
  test("only Chat and Tasks badge, each from its own store", () => {
    expect(ALL_TABS.filter((t) => t.badge !== null).map((t) => [t.id, t.badge])).toEqual([
      ["chat", "chat"],
      ["things", "tasks"],
    ]);
    expect(badgeFor("chat", { chat: "2", tasks: "5" })).toBe("2");
    expect(badgeFor("tasks", { chat: "2", tasks: "5" })).toBe("5");
    expect(badgeFor(null, { chat: "2", tasks: "5" })).toBeNull();
  });

  test("is spoken as what it counts", () => {
    expect(spokenTab("Chat", "chat", "3")).toBe("Chat, 3 waiting on you");
    expect(spokenTab("Chat", "chat", "")).toBe("Chat, new reply");
    expect(spokenTab("Tasks", "tasks", "2")).toBe("Tasks, 2 in progress");
    expect(spokenTab("Tasks", "tasks", null)).toBe("Tasks");
    expect(spokenTab("Feed", null, null)).toBe("Feed");
  });
});
