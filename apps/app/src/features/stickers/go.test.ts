// A locked sticker's buttons: every one has a target, pages are paths under the app's own areas, and Chat gets words to finish.
import { describe, expect, test } from "vitest";

import { GO_WORDS } from "../../core/stickers/words";
import { GO_TARGETS } from "./go";

describe("where a sticker's button goes", () => {
  test("every button has a target", () => {
    expect(Object.keys(GO_TARGETS).sort()).toEqual(Object.keys(GO_WORDS).sort());
  });

  test("a page target is a path in Settings or Mepedia, or a tab of its own", () => {
    for (const [go, target] of Object.entries(GO_TARGETS)) {
      if (target.kind === "chat") continue;
      expect(String(target.href), go).toMatch(/^(\/(settings|mepedia)\/[a-z-]+|\/feed)$/);
    }
  });

  test("the feed's sticker opens the Feed tab, which the sheet lets go of first", () => {
    expect(GO_TARGETS.feed).toEqual({ kind: "leave", href: "/feed" });
  });

  test("Chat gets words to finish, never a sent message", () => {
    expect(GO_TARGETS.routine).toEqual({ kind: "chat", text: "Set up a routine" });
    expect(GO_TARGETS.email).toEqual({ kind: "chat", text: "Write an email for me" });
  });
});
