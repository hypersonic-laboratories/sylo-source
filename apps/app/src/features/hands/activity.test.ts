// The activity panel reads this Mac's log as the host keeps it: each row names its app as the Mac does, carries the host's verdict as a chip,
// falls under the day it happened, and the filters keep what was asked or what was blocked. The live row says what runs now.
import { classify, deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";

import type { ActivityEntry } from "@/core/desktop/hands-commands";

import {
  ACTIVITY_WIDTH,
  activityPlace,
  activityRows,
  byDay,
  emptyLine,
  FILL_PAGES,
  FILL_ROWS,
  filtered,
  liveRow,
  merged,
  olderThan,
  quietRead,
  wantsOlder,
} from "./activity";
import { readsLog } from "./activity-fixture";

const NOW = new Date(2026, 9, 25, 15, 30).getTime();
const hoursAgo = (h: number) => NOW - h * 3_600_000;

function entry(seq: number, at: number, outcome: string, target = "com.apple.mail", label = "Searched Mail"): ActivityEntry {
  return { seq, at, target, op: "mail_search", outcome, code: undefined, ms: 40, label };
}

describe("a row of the log", () => {
  it("names its app by its bundle id's last word, with no icon", () => {
    const [row] = activityRows([entry(1, hoursAgo(1), "allowed")]);
    expect(row).toMatchObject({ seq: 1, app: "Mail", icon: undefined, folder: false, label: "Searched Mail", chip: { word: "Allowed", tone: "muted" } });
  });

  it("keeps a folder as written", () => {
    const [gone, folder] = activityRows([entry(2, hoursAgo(1), "allowed", "com.apple.Notes"), entry(1, hoursAgo(2), "allowed", "~/Sylo")]);
    expect(gone).toMatchObject({ app: "Notes", icon: undefined, folder: false });
    expect(folder).toMatchObject({ app: "~/Sylo", icon: undefined, folder: true });
  });

  it("says each of the host's verdicts in the panel's words", () => {
    const words = activityRows(
      ["allowed", "you_allowed", "you_said_no", "no_answer", "not_allowed", "stopped", "failed", "held"].map((outcome, i) => entry(i, hoursAgo(1), outcome)),
    ).map((row) => row.chip?.word);
    expect(words).toEqual(["Allowed", "You allowed", "You said no", "Didn’t answer", "Not allowed", "Stopped", "Failed", "Waiting for you"]);
  });

  it("shows no chip for an outcome a later host adds, rather than a wrong one", () => {
    expect(activityRows([entry(1, hoursAgo(1), "deferred")])[0]?.chip).toBeUndefined();
    expect(activityRows([entry(1, hoursAgo(1), "toString")])[0]?.chip).toBeUndefined();
  });
});

describe("the filters", () => {
  const rows = activityRows([
    entry(6, hoursAgo(1), "allowed"),
    entry(5, hoursAgo(2), "you_allowed"),
    entry(4, hoursAgo(3), "you_said_no"),
    entry(3, hoursAgo(4), "no_answer"),
    entry(2, hoursAgo(5), "not_allowed"),
    entry(1, hoursAgo(6), "failed"),
  ]);

  it("All keeps every row", () => {
    expect(filtered(rows, "all").map((row) => row.seq)).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("Asked keeps what you were asked about, whatever you answered", () => {
    expect(filtered(rows, "asked").map((row) => row.seq)).toEqual([5, 4, 3]);
  });

  it("Blocked keeps what was refused before anything ran", () => {
    expect(filtered(rows, "blocked").map((row) => row.seq)).toEqual([2]);
  });

  it("each says its own empty state", () => {
    expect(emptyLine("all", "Dex")).toBe("Nothing yet. What Dex does on this Mac shows here.");
    expect(emptyLine("asked", "Dex")).toBe("Nothing asked yet.");
    expect(emptyLine("blocked", "Dex")).toBe("Nothing blocked.");
  });
});

describe("grouped by day", () => {
  it("puts Today first, then Yesterday, then each older day by its date, newest first within each", () => {
    const yesterday = new Date(2026, 9, 24, 9, 5).getTime();
    const older = new Date(2026, 9, 21, 18, 0).getTime();
    const rows = activityRows([entry(1, older, "allowed"), entry(3, hoursAgo(5), "allowed"), entry(2, yesterday, "allowed"), entry(4, hoursAgo(1), "allowed")]);
    const days = byDay(rows, NOW);
    expect(days.map((day) => day.title)).toEqual(["Today", "Yesterday", "Wed, Oct 21"]);
    expect(days.map((day) => day.rows.map((row) => row.seq))).toEqual([[4, 3], [2], [1]]);
    expect(days[1]?.rows[0]?.time).toBe("9:05\u00A0AM");
  });

  it("has no days with no rows", () => {
    expect(byDay([], NOW)).toEqual([]);
  });
});

describe("paging the log", () => {
  it("merges a newer read with what is held, newest first, none twice", () => {
    const held = [entry(3, hoursAgo(1), "allowed"), entry(2, hoursAgo(2), "allowed")];
    const read = [entry(5, NOW, "allowed"), entry(4, NOW, "allowed"), entry(3, hoursAgo(1), "allowed")];
    expect(merged(held, read).map((one) => one.seq)).toEqual([5, 4, 3, 2]);
  });

  it("asks for the page before the oldest held, and for none with nothing held", () => {
    expect(olderThan([entry(9, NOW, "allowed"), entry(4, NOW, "allowed")])).toBe(4);
    expect(olderThan([])).toBeUndefined();
  });
});

describe("the live row", () => {
  const ready = { paused: false, acting: undefined, asking: false };

  it("is nothing while nothing runs, and before the Mac has answered", () => {
    expect(liveRow(ready, "Dex")).toEqual({ kind: "none" });
    expect(liveRow(undefined, "Dex")).toEqual({ kind: "none" });
    expect(liveRow(null, "Dex")).toEqual({ kind: "none" });
  });

  it("names the app being worked in", () => {
    expect(liveRow({ ...ready, acting: "com.apple.mail" }, "Dex")).toEqual({ kind: "working", title: "Working in Mail" });
    expect(liveRow({ ...ready, acting: "com.apple.Notes" }, "Dex")).toEqual({ kind: "working", title: "Working in Notes" });
  });

  it("waits for you while the Mac's own panel asks, which is answered there", () => {
    expect(liveRow({ ...ready, acting: "com.apple.mail", asking: true }, "Dex")).toMatchObject({ kind: "asking", title: "Waiting for you" });
  });

  it("says Paused before anything else", () => {
    expect(liveRow({ ...ready, paused: true, acting: "com.apple.mail", asking: true }, "Dex")).toMatchObject({ kind: "paused", title: "Paused" });
  });
});

describe("where the panel sits", () => {
  it("is beside the page while the page keeps 600 past the sidebar, which makes room for it", () => {
    expect(activityPlace(280 + ACTIVITY_WIDTH + 600, 280)).toBe("beside");
    expect(activityPlace(1440, 0)).toBe("beside");
  });

  it("lies over the page's edge in a narrower window, and in one laid out as a phone's", () => {
    expect(activityPlace(280 + ACTIVITY_WIDTH + 599, 280)).toBe("over");
    expect(activityPlace(1100, 280)).toBe("over");
    expect(activityPlace(2000, null)).toBe("over");
  });
});

describe("quiet reads", () => {
  const log = readsLog(NOW);
  const rows = activityRows(log);

  it("keeps twenty allowed reads out of All, and keeps the sends, the starts you were asked about and the refusal", () => {
    expect(log.filter((one) => one.outcome === "allowed" && quietRead(one.op)).length).toBeGreaterThanOrEqual(20);
    const all = filtered(rows, "all");
    expect(all.map((row) => row.op)).toEqual(["code_run", "code_session_fork", "code_session_attach", "code_exec", "code_start", "code_session_send"]);
    expect(all.filter((row) => row.quiet)).toEqual([]);
  });

  it("never hides what was asked or refused: Asked and Blocked are as they were", () => {
    expect(filtered(rows, "asked").map((row) => row.op)).toEqual(["code_run", "code_session_fork", "code_start"]);
    expect(filtered(rows, "blocked").map((row) => row.op)).toEqual(["code_exec"]);
  });

  it("shows a read that was refused, stopped, failed or asked about, whichever op it is", () => {
    const some = ["not_allowed", "you_allowed", "you_said_no", "no_answer", "stopped", "failed", "held"].map((outcome, i) => ({
      ...(log[0] as ActivityEntry),
      op: "code_sessions",
      outcome,
      seq: i + 1,
    }));
    expect(filtered(activityRows(some), "all")).toHaveLength(some.length);
  });

  it("is one rule over the device-host table: only a Claude Code op that merely sees is quiet, and nothing that changes, sends or deletes is", () => {
    const quiet = deviceHostOps.filter(quietRead);
    expect(quiet.length).toBeGreaterThanOrEqual(6);
    for (const op of deviceHostOps) {
      const kind = classify(op)?.class;
      if (kind !== "see") expect(quietRead(op), op).toBe(false);
      if (!op.startsWith("code_")) expect(quietRead(op), op).toBe(false);
    }
    // what a Mac does in your mail, messages or notes stays listed, and an op this host doesn't know, or none, is never quiet
    for (const op of ["mail_read", "messages_read", "notes_search", "look", "files_read", "", "code_future_thing"]) expect(quietRead(op), op).toBe(false);
    for (const op of ["code_sessions", "code_folders", "code_models", "code_session_read", "code_events", "code_session_follow"])
      expect(quietRead(op), op).toBe(true);
    for (const op of ["code_session_send", "code_start", "code_run", "code_interrupt", "code_attach", "code_session_attach", "code_exec", "code_stop"]) {
      expect(quietRead(op), op).toBe(false);
    }
  });

  it("leaves no title with a doubled ellipsis, and none that already ends in one", () => {
    for (const row of rows) expect(row.label, row.label).not.toMatch(/\.{3}|…{2}|…\.|\.…/u);
  });

  it("reads older pages on its own only while few rows show, the log goes on, and a bounded number of times", () => {
    expect(wantsOlder(0, true, 0)).toBe(true);
    expect(wantsOlder(FILL_ROWS - 1, true, 0)).toBe(true);
    expect(wantsOlder(FILL_ROWS, true, 0)).toBe(false);
    expect(wantsOlder(0, false, 0)).toBe(false);
    expect(wantsOlder(0, true, FILL_PAGES)).toBe(false);
  });
});
