import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The designed approval card draws an ask and nothing else, and nothing in the app's tests draws it. These hold, in its source, what the
// tests of the ask can't see: that an ask this device gives no yes to (one it can't read, one that changed while it waited) is drawn with
// the no alone, and that the only ways to a yes on the card are the two that take the ask's own `onApprove`.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

describe("the approval card", () => {
  const card = source("features/chat/approval/ActionApprovalCard.tsx");

  it("draws an ask without answers with the no alone: one Not now, and nothing that approves", () => {
    expect(card).toMatch(
      /\{!answers \? \(\s*ask\.notNow \? \(\s*\/\/[^\n]*\n\s*<View style=\{styles\.actions\}>\s*<Button variant="secondary" size="card" label={t`Not now`} onPress=\{ask\.notNow\.onDecline\} haptic=\{null\} accessibilityHint=\{ask\.notNow\.keeps\} \/>\s*<\/View>\s*\) : null\s*\) : answers\.hold/,
    );
  });

  it("reaches a yes only through the ask's own answers: the hold and the tap, never the lone Not now", () => {
    expect(card.match(/onApprove/g)).toHaveLength(2);
    expect(card).toContain("onConfirm={answers.onApprove}");
    expect(card).toContain("onPress: answers.onApprove");
    expect(card.match(/ask\.notNow/g)).toHaveLength(3);
  });

  it("lets a held yes go when the dock's cards change, for a card no longer open and for one that no longer reads as pressed", () => {
    expect(source("features/chat/approval/ApprovalDock.tsx")).toMatch(
      /useEffect\(\(\) => \{\s*keepOnlyOpen\(new Set\(approvals\.map\(\(approval\) => approval\.cardId\)\)\);\s*if \(port\) keepOnlyAsPressed\(port\);\s*\}, \[approvals, port\]\);/,
    );
  });

  it("hands a card its yes and its no only through the dock's rest, which a reading first shown and every shift of the cards start", () => {
    const dock = source("features/chat/approval/ApprovalDock.tsx");
    expect(dock).toMatch(
      /\.\.\.restedAnswers\(rest, card\.view, Date\.now, \{\s*onApprove: \(\) => holdYes\(port, card\.cardId, undoWindowMs\(\), card\.view\),\s*onDecline: \(\) => declineNow\(port, card\.cardId\),\s*\}\),/,
    );
    // no other way to a yes or a no from the dock
    expect(dock.match(/holdYes\(/g)).toHaveLength(1);
    expect(dock.match(/declineNow\(/g)).toHaveLength(1);
    expect(dock).toMatch(/const waiting = drawnApprovals\(here\);\s*const reads = [^\n]*\n\s*useEffect\(\(\) => \{\s*rest\.drew\(waiting, Date\.now\(\)\);/);
    expect(dock).toContain("}, [rest, reads]);");
    // the column the cards stand in at the conversation's end hands every change of its size to the cards' rest
    expect(source("features/chat/asks/AskColumn.tsx")).toMatch(/if \(Math\.abs\(h - tallest\.current\) > 0\.5\) onSize\?\.\(\);/);
    expect(dock).toMatch(/onSize=\{\(\) => \{\s*rest\.moved\(Date\.now\(\)\);\s*\}\}/);
    expect(source("features/chat/approval/live.ts")).toMatch(
      /if \(drawn === undefined \|\| !rest\.takes\(drawn, clock\(\)\)\) \{\s*return "ignored";\s*\}\s*answer\(\);/,
    );
  });

  it("makes the hold anew when what the yes is for changes, so one begun for one action completes nothing for another", () => {
    expect(card).toMatch(/<HoldToConfirm\s*key=\{answers\.reading\}/);
    expect(source("features/chat/approval/live.ts")).toContain("...(view.reading === undefined ? {} : { reading: view.reading }),");
  });

  it("gives an ask that names no action its no from the dock's own decline", () => {
    const live = source("features/chat/approval/live.ts");
    expect(live.match(/notNow: \{ keeps: nothingDone\(\), onDecline: input\.onDecline \}/g)).toHaveLength(2);
    expect(source("features/chat/approval/ApprovalDock.tsx")).toContain("onDecline: () => declineNow(port, card.cardId),");
  });
});
