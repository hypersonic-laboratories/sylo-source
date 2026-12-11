// A side chat's ask belongs to that side chat. Every kind of ask at the conversation's end (./asks/ChatAsks.tsx) draws only the cards the chat on screen owns, by the one rule
// (core/chat/asks-by-chat.ts `homeOf`, through `ownedHere`), and the header's hand and the Chat tab's badge read the same placement. This reads the sources of
// the docks: a dock that draws cards another way fails here.
import { describe, expect, test } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("every dock draws only what the chat on screen owns", () => {
  test("the routine dock filters its cards and receipts through ownedHere", () => {
    const source = read("../routines/RoutineDock.tsx");
    expect(source).toMatch(/ownedHere\([^)]*source\.cards/);
    expect(source).toMatch(/ownedHere\([^)]*source\.receipts/);
  });

  test("the confirm dock keeps an entry only when homeOf names the chat on screen", () => {
    expect(read("./confirm/ConfirmDock.tsx")).toMatch(/homeOf\(entry\.card\.thread, reach\) === reach\.shown/);
  });

  test("the approval dock reads its cards from dockCards alone, and no dock points at another chat's ask", () => {
    const source = read("./approval/ApprovalDock.tsx");
    expect(source).toContain("dockCards");
    expect(source).not.toMatch(/elsewhere/i);
  });

  test("no dock reads the whole of the snapshot's approvals, routine cards or confirm cards without placing them", () => {
    for (const file of ["../routines/RoutineDock.tsx", "./confirm/ConfirmDock.tsx", "./approval/ApprovalDock.tsx"]) {
      expect(read(file), file).toMatch(/useReach|ownedHere|homeOf|dockCards/);
    }
  });

  test("every pretend chat that gives a snapshot's routine cards gives its confirm cards too: what waits where reads both, and a missing one crashed the Chat screen", () => {
    for (const file of ["./dev/saved.ts", "./dev/approvals-chat.ts", "./dev/asks.ts"]) {
      const source = read(file);
      expect(source, file).toMatch(/routineCards/);
      expect(source, file).toMatch(/confirmCards/);
    }
  });
});
