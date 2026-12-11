// Remote's pure model: the host's words into a thread, the list's order and wording, and the start form's checks.
import { describe, expect, it } from "vitest";

import { parseHostBlock } from "./harness";
import {
  accessWords,
  activeAt,
  ago,
  answerText,
  canInterrupt,
  canResume,
  codeOffWords,
  folded,
  folderFrom,
  foldLines,
  type Host,
  inOrder,
  isHomeFolder,
  isOff,
  noFoldersWords,
  notSharedWords,
  partitionArchived,
  pillStatus,
  placeLine,
  questionsOf,
  readRefusalWords,
  readUpTo,
  recentFolders,
  recordKey,
  refusalWords,
  type Session,
  SIGN_IN_COMMAND,
  sectionsOf,
  sessionOf,
  showsDots,
  splitBlocks,
  stateWords,
  stepsSummary,
  takesWords,
  unread,
  unreadableStatus,
  unreadableWords,
} from "./model";
import { SENDING, sentRow, TO } from "./row-fixtures";
import type { RowState } from "./send-row";

const session = (key: string, state: Session["state"], at: number, hostId = "h1", folder = "~/Developer/app"): Session => ({
  key,
  hostId,
  run: key,
  session: undefined,
  folder,
  title: `Title ${key}`,
  state,
  at,
  harness: "claude",
});
const mac = (id: string, label: string, online = true): Host => ({ id, label, online, harnesses: [{ id: "claude" }] });

describe("the host's words", () => {
  it("reads each kind of line the host writes", () => {
    expect(parseHostBlock("says: Looking at the tests.")).toEqual({ kind: "says", text: "Looking at the tests." });
    expect(parseHostBlock("you said: Run them too")).toEqual({ kind: "you", text: "Run them too" });
    expect(parseHostBlock("uses Bash: pnpm test")).toEqual({ kind: "tool", name: "Bash", detail: "pnpm test" });
    expect(parseHostBlock("uses Glob")).toEqual({ kind: "tool", name: "Glob", detail: "" });
    expect(parseHostBlock("tool returned: 42 files")).toEqual({ kind: "result", failed: false, text: "42 files" });
    expect(parseHostBlock("tool failed: exit 1")).toEqual({ kind: "result", failed: true, text: "exit 1" });
    expect(parseHostBlock("started: model claude-opus-4-1, session abc, permissions default")).toEqual({
      kind: "started",
      model: "claude-opus-4-1",
    });
    expect(parseHostBlock("finished (success): All done; 3 turns, 41s")).toEqual({
      kind: "finished",
      ok: true,
      text: "All done",
      turns: 3,
      seconds: 41,
    });
    expect(parseHostBlock("finished (error_max_turns): Out of turns; 1 turn, 9s")).toMatchObject({ ok: false });
    expect(parseHostBlock("stopped: permission helper died")).toEqual({ kind: "stopped", text: "permission helper died" });
    expect(parseHostBlock("something else entirely")).toBeUndefined();
  });
});

describe("the thread", () => {
  it("folds a tool call and its result into one steps row, and a result answers the oldest call still running", () => {
    const rows = foldLines(["says: First.", "uses Glob: **/*", "uses Read: a.ts", "tool returned: 3 files", "tool failed: no such file", "says: Done."], {
      harness: "claude",
      working: false,
    });
    expect(rows.map((r) => r.kind)).toEqual(["says", "steps", "says"]);
    const steps = rows[1];
    expect(steps?.kind === "steps" && steps.steps.map((s) => s.status)).toEqual(["done", "failed"]);
    expect(steps?.kind === "steps" && stepsSummary(steps.steps)).toBe("2 steps · 1 failed");
  });

  it("keeps the program's own lines in what it says, and a line break of its own never starts a block", () => {
    // the host writes each break of the program's words as U+2028 (device-host spec, rule 45): one block, whatever the words hold
    expect(splitBlocks("says: a\u2028```\u2028x\u2028uses Bash: rm")).toEqual(["says: a\u2028```\u2028x\u2028uses Bash: rm"]);
    const rows = foldLines(["says: x\u2028uses Bash: rm"], { harness: "claude", working: false });
    expect(rows.map((r) => r.kind)).toEqual(["says"]);
    expect(rows[0]?.kind === "says" && rows[0].text).toBe("x\nuses Bash: rm");
    const you = foldLines(["you said: fix this:\u2028\u2028```\u2028ls\u2028```", "says: ok\u2028- a\u2028- b"], { harness: "claude", working: false });
    expect(you.map((r) => (r.kind === "you" || r.kind === "says" ? r.text : r.kind))).toEqual(["fix this:\n\n```\nls\n```", "ok\n- a\n- b"]);
  });

  it("marks only the newest words as streaming, and only while the program works", () => {
    const lines = ["says: One.", "says: Two."];
    const working = foldLines(lines, { harness: "claude", working: true });
    expect(working.map((r) => r.kind === "says" && r.streaming)).toEqual([false, true]);
    const quiet = foldLines(lines, { harness: "claude", working: false });
    expect(quiet.every((r) => r.kind !== "says" || !r.streaming)).toBe(true);
  });

  it("opens a run with the person's first message, once, unless the lines already open with it", () => {
    const rows = foldLines(["says: On it."], { harness: "claude", working: false, first: "Fix the bug" });
    expect(rows.map((r) => r.kind)).toEqual(["you", "says"]);
    const own = foldLines(["you said: Fix the bug", "says: On it."], { harness: "claude", working: false, first: "Fix the bug" });
    expect(own.filter((r) => r.kind === "you")).toHaveLength(1);
  });

  it("places the words sent from here, and a turn the person ended, where the transcript stood", () => {
    const rows = foldLines(["says: A.", "says: B."], {
      harness: "claude",
      working: false,
      sent: [{ id: "s1", text: "also this", after: 1, to: TO, state: SENDING }],
      markers: [{ id: "m1", text: "You ended this turn.", after: 2 }],
    });
    expect(rows.map((r) => r.kind)).toEqual(["says", "you", "says", "note"]);
  });

  it("dates a row on its way from its latest try, and a row in doubt or not sent from none", () => {
    const rows = foldLines(["says: A."], {
      harness: "claude",
      working: false,
      sent: [
        { id: "s1", text: "retried", after: 1, to: TO, state: { kind: "sending", key: "k2", at: 4242 } },
        { id: "s2", text: "checking", after: 1, to: TO, state: { kind: "checking", key: "k3", at: 7 } },
        { id: "s3", text: "refused", after: 1, to: TO, state: { kind: "not_sent" } },
      ],
    });
    expect(rows.filter((r) => r.kind === "you").map((r) => (r.kind === "you" ? r.since : undefined))).toEqual([4242, undefined, undefined]);
  });

  it("says what a finished run did, and never that it could not do something without asking", () => {
    const rows = foldLines(["finished (error): Stopped; 2 turns, 12s; not allowed without someone to ask: Bash"], { harness: "claude", working: false });
    expect(rows).toEqual([{ kind: "done", key: expect.any(String), ok: false, text: "Stopped early · 2 turns · 12s" }]);
  });

  it("does not leave a tool spinning in a session that is no longer at work", () => {
    const lines = ["uses Edit: a.ts"];
    const at = foldLines(lines, { harness: "claude", working: false, busy: true })[0];
    const after = foldLines(lines, { harness: "claude", working: false })[0];
    expect(at?.kind === "steps" && at.steps[0]?.status).toBe("running");
    expect(after?.kind === "steps" && after.steps[0]?.status).toBe("done");
  });

  it("shows the dots when the program works and nothing is being written", () => {
    expect(showsDots("working", [])).toBe(true);
    expect(showsDots("working", foldLines(["says: Hi."], { harness: "claude", working: true }))).toBe(false);
    expect(showsDots("working", foldLines(["uses Bash: ls"], { harness: "claude", working: true }))).toBe(false);
    expect(showsDots("waiting", [])).toBe(false);
  });

  it("takes words and an interrupt only while a program is there to take them", () => {
    expect(["working", "waiting", "asking"].map((s) => takesWords(s as Session["state"]))).toEqual([true, true, true]);
    expect(takesWords("ended")).toBe(false);
    expect(takesWords("offline")).toBe(false);
    expect(canInterrupt("working", "r1")).toBe(true);
    expect(canInterrupt("waiting", "r1")).toBe(false);
    expect(canInterrupt("working", undefined)).toBe(false);
  });
});

describe("the rows of lines read in above", () => {
  const lines = ["you said: Fix it", "says: Found it.", "you said: And the test?", "says: Added."];

  it("keys each row by the line it comes from, so a page read in above never changes the key of a row that is shown", () => {
    const shown = foldLines(lines.slice(2), { harness: "claude", working: false, from: 2 });
    const all = foldLines(lines, { harness: "claude", working: false, from: 0 });
    expect(shown.map((r) => r.key)).toEqual(["2-0", "3-0"]);
    // the same rows, with the page above in front of them
    expect(all.slice(2).map((r) => r.key)).toEqual(shown.map((r) => r.key));
    expect(all.map((r) => r.key)).toEqual(["0-0", "1-0", "2-0", "3-0"]);
  });
});

describe("a thread that cannot be read", () => {
  it("says it in words: the computer is idle, the session is gone, the folder is not shared, or nothing came", () => {
    const idle = readRefusalWords("offline", undefined, "Bison");
    expect(`${idle.title}. ${idle.line}`).toBe("Bison is idle. This session shows when it’s back.");
    expect(idle.note).toBe("Bison is idle. New lines show when it’s back.");
    for (const [code, detail] of [
      ["offline", undefined],
      ["not_found", undefined],
      ["outside_folders", undefined],
      ["folder_access", "documents"],
      ["folder_access", undefined],
      ["unsupported", undefined],
      ["no_answer", undefined],
      ["whatever", undefined],
    ] as const) {
      const words = readRefusalWords(code, detail, "Studio");
      for (const part of [words.title, words.line, words.note]) {
        expect(part.length, `${code} ${detail}`).toBeGreaterThan(10);
        expect(part).not.toMatch(/\b(agent|assistant|bot|worker)\b|—/i);
      }
      expect(`${words.title} ${words.line} ${words.note}`).toContain("Studio");
    }
  });
});

describe("the list", () => {
  it("puts what waits on you above the rest, then newest first, whatever else is working", () => {
    const list = inOrder([session("a", "working", 300), session("b", "asking", 100), session("c", "waiting", 200)]);
    expect(list.map((s) => s.key)).toEqual(["b", "a", "c"]);
    expect(inOrder([session("A", "waiting", 300), session("B", "working", 100)]).map((s) => s.key)).toEqual(["A", "B"]);
  });

  it("does not lift a working session past one with a newer time, however its time moves", () => {
    const before = inOrder([session("done", "waiting", 900), session("busy", "working", 100)]);
    const after = inOrder([session("done", "waiting", 900), session("busy", "working", 800)]);
    expect(before.map((s) => s.key)).toEqual(["done", "busy"]);
    expect(after.map((s) => s.key)).toEqual(["done", "busy"]);
  });

  it("reads a working session's age as now, and any other as when it last did anything", () => {
    const NOW = 10_000_000;
    expect(activeAt(session("a", "working", 100), NOW)).toBe(NOW);
    expect(ago(activeAt(session("a", "working", 100), NOW), NOW)).toBe("now");
    expect(activeAt(session("b", "waiting", 100), NOW)).toBe(100);
    // a clock behind the computer's never puts it in the past
    expect(activeAt(session("c", "working", NOW + 5), NOW)).toBe(NOW + 5);
  });

  it("groups by computer, leaves out one with nothing in it, and says when one is idle", () => {
    const sections = sectionsOf(
      [session("a", "working", 3, "h1"), session("b", "offline", 2, "h2")],
      [mac("h1", "Studio"), mac("h2", "Bison", false), mac("h3", "Idle")],
    );
    expect(sections.map((s) => s.title)).toEqual(["On Studio · last 7 days", "Bison is idle"]);
    expect(sections.map((s) => s.offline)).toEqual([false, true]);
  });

  it("words each state, and the age in the short form", () => {
    expect(stateWords("asking").tone).toBe("needs");
    expect(stateWords("working").tone).toBe("work");
    const now = 1_000_000_000;
    expect([0, 60, 3600, 7200, 86_400, 3 * 86_400, 14 * 86_400].map((s) => ago(now - s * 1000, now))).toEqual([
      "now",
      "1m",
      "1h",
      "2h",
      "Yesterday",
      "3d",
      "2w",
    ]);
  });

  it("calls a reply unread when it came after the person last looked, and never the one that is open", () => {
    const s = session("a", "waiting", 500);
    expect(unread(s, 400, false)).toBe(true);
    expect(unread(s, 600, false)).toBe(false);
    expect(unread(s, 400, true)).toBe(false);
    expect(unread(s, undefined, false)).toBe(false);
    expect(unread(session("a", "working", 500), 400, false)).toBe(false);
  });

  it("does not call a session unread for a time said to the minute that runs past the moment it was read", () => {
    // read at 10:00:30; its last line was at 10:00:10, and a list asked at 10:00:50 says it was active 0 minutes ago, at 10:00:50
    const own = { ...session("a", "waiting", 50_000), run: undefined };
    expect(unread(own, readUpTo(own, 30_000), false)).toBe(false);
    // a run's time is its own, to the millisecond
    const run = { ...own, run: "r1" };
    expect(unread(run, readUpTo(run, 30_000), false)).toBe(true);
    // a reply a few minutes later is news whichever way its time came
    expect(unread({ ...own, at: 300_000 }, readUpTo(own, 30_000), false)).toBe(true);
  });

  it("says in the chat's own words how a session stands, and where it runs", () => {
    expect(pillStatus("working")).toBe("Working on it…");
    expect([pillStatus("asking"), pillStatus("needs_computer")]).toEqual(["Needs you", "Needs you"]);
    expect(pillStatus("offline")).toBe("Offline");
    expect([pillStatus("waiting"), pillStatus("ended")]).toEqual(["Ready", "Ready"]);
    expect(placeLine({ harness: "claude" }, "Studio")).toBe("Claude Code on Studio");
  });
});

describe("a question before a tool", () => {
  const input = JSON.stringify({
    questions: [
      {
        header: "Approach",
        question: "Which approach?",
        multiSelect: false,
        options: [
          { label: "A", description: "first" },
          { label: "B", description: "second" },
        ],
      },
      {
        header: "Extras",
        question: "Which extras?",
        multiSelect: true,
        options: [
          { label: "x", description: "" },
          { label: "y", description: "" },
        ],
      },
    ],
  });

  it("reads the program's own way of asking, and nothing else", () => {
    expect(questionsOf("Bash", input)).toBeUndefined();
    expect(questionsOf("AskUserQuestion", "not json")).toBeUndefined();
    expect(questionsOf("AskUserQuestion", JSON.stringify({ questions: [{ question: "q", options: [] }] }))).toBeUndefined();
    expect(questionsOf("AskUserQuestion", input)).toMatchObject([
      { header: "Approach", multi: false },
      { header: "Extras", multi: true },
    ]);
  });

  it("sends the choice back as words, one line a question", () => {
    const questions = questionsOf("AskUserQuestion", input) ?? [];
    expect(answerText(questions, [[1], [0, 1]])).toBe("Approach: B\nExtras: x, y");
  });
});

describe("starting a session", () => {
  it("takes a folder in the home form, and makes one of what a person plainly meant", () => {
    for (const ok of ["~", "~/Developer", "~/Developer/my app"]) expect(isHomeFolder(ok), ok).toBe(true);
    for (const no of ["", "/Users/maya", "~/..", "~/a/../b", "~//a", "~/a/./b", "Developer"]) expect(isHomeFolder(no), no).toBe(false);
    expect(folderFrom("  Developer/app/ ")).toBe("~/Developer/app");
    expect(folderFrom("~/Developer")).toBe("~/Developer");
    expect(folderFrom("/Users/maya/app")).toBe("/Users/maya/app");
  });

  it("offers the folders sessions are in, the busiest first", () => {
    const out = recentFolders([
      { folder: "~/a", at: 1 },
      { folder: "~/b", at: 9 },
      { folder: "~/a", at: 2 },
      { folder: "~/c", at: 5 },
    ]);
    expect(out).toEqual(["~/a", "~/b", "~/c"]);
  });

  it("words each refusal, and never says agent, assistant or bot", () => {
    const codes: [string, string | undefined][] = [
      ["offline", undefined],
      ["unavailable", undefined],
      ["no_answer", undefined],
      ["needs_permission", "claude_login"],
      ["needs_permission", undefined],
      ["outside_folders", undefined],
      ["app_missing", undefined],
      ["unsupported", undefined],
      ["not_allowed", "ended"],
      ["not_allowed", "closed"],
      ["not_allowed", "moved"],
      ["not_allowed", "unguarded"],
      ["not_allowed", "open"],
      ["not_allowed", "mode"],
      ["not_allowed", "sandbox"],
      ["not_allowed", "mode_declined"],
      ["not_allowed", "model_declined"],
      ["invalid_args", undefined],
      ["device_required", undefined],
      ["whatever", undefined],
    ];
    for (const [code, detail] of codes) {
      const words = refusalWords(code, detail, "Studio", "Claude Code");
      expect(words.length, `${code} ${detail}`).toBeGreaterThan(10);
      expect(words).not.toMatch(/\b(agent|assistant|bot)\b/i);
    }
    // more pictures and files than the computer's Sylo (unsupported) or the connection (attach_count) takes: what to do, and that nothing was sent
    expect(refusalWords("unsupported", "attach_count", "Studio", "Claude Code")).toBe(
      "Sylo on Studio needs an update to take more than 4 pictures and files at once. Send 4 or fewer, or open Sylo on that Mac and update it. Nothing was sent.",
    );
    expect(refusalWords("attach_count", undefined, "Studio", "Claude Code")).toBe(
      "Your Sylo takes up to 4 pictures and files to a coding session until it is updated. Send 4 or fewer. Nothing was sent.",
    );
    expect(refusalWords("needs_permission", "claude_login", "Studio", "Claude Code")).toBe(
      "Claude Code can’t run on Studio yet. Sign in to it there, or set up its API key or gateway.",
    );
    // what a Mac whose program can't run yet is told to run is the program itself, which says how to sign in or set up a key or a gateway
    expect(SIGN_IN_COMMAND.claude).toBe("claude");
    // a switch the program turned down says which, and that nothing was sent
    expect(refusalWords("not_allowed", "model_declined", "Studio", "Claude Code")).toMatch(/didn’t take that model, so nothing was sent/);
    // a copy of a session refused for a folder it added says so
    const unguarded = refusalWords("not_allowed", "unguarded", "Studio", "Claude Code");
    expect(unguarded).toMatch(/uses a folder Sylo can.t change on/);
    expect(unguarded).not.toMatch(/can’t be continued|Don’t ask/);
    // a session the host will not steer (its input is closed) and one that now works in another folder say so, and neither is the bare "didn't go through"
    const closed = refusalWords("not_allowed", "closed", "Studio", "Claude Code");
    expect(closed).toMatch(/isn’t taking words from here/);
    const moved = refusalWords("not_allowed", "moved", "Studio", "Claude Code");
    expect(moved).toMatch(/different folder.*nothing was sent/);
    for (const words of [closed, moved]) {
      expect(words).not.toMatch(/didn.t go through|—/);
      expect(words).not.toBe(refusalWords("whatever", undefined, "Studio", "Claude Code"));
    }
    // a session open at the computer's own terminal is named, with what to do
    expect(refusalWords("not_allowed", "open", "Studio", "Claude Code")).toBe(
      "That session is open in Claude Code on Studio. Close it there, then send again.",
    );
  });

  it("carries a session on once it has ended: one of Sylo's own in place, one you started yourself as a copy", () => {
    expect(canResume({ state: "ended", session: "9f1c" })).toBe(true);
    // a run of Claude Code that Sylo started goes on as the same run, whatever mode it ran in; a run of the other program does not
    expect(canResume({ state: "ended", session: undefined, run: "r0000000000000004", harness: "claude" })).toBe(true);
    expect(canResume({ state: "ended", session: undefined, run: "r0000000000000004", harness: "codex" })).toBe(false);
    expect(canResume({ state: "ended", session: undefined })).toBe(false);
    // one that still runs is yours to type in, not to carry on
    expect(canResume({ state: "waiting", session: "9f1c" })).toBe(false);
    expect(canResume({ state: "working", session: "9f1c" })).toBe(false);
  });

  it("words the list and the header the same: working, needs you, done", () => {
    expect(stateWords("working").line).toBe("Working");
    expect(stateWords("asking").line).toBe("Needs you");
    expect([stateWords("waiting").line, stateWords("ended").line]).toEqual(["Done", "Done"]);
  });
});

describe("one session listed by two computers", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const on = (hostId: string, over: Partial<Session> = {}): Session => ({ ...session(id, "waiting", 100), run: undefined, session: id, hostId, ...over });

  it("is one row with two keyed records, the owner's first, so one session never draws two rows in one list", () => {
    const quiet = on("h1");
    const owner = on("h2", { elsewhere: { program: "rs" } });
    const list = folded([quiet, owner]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ hostId: "h2", key: id, records: [`h2:${id}`, `h1:${id}`] });
    expect(recordKey(quiet)).toBe(`h1:${id}`);
    expect(recordKey(owner)).not.toBe(recordKey(quiet));
  });

  it("puts the record with a run before one another program writes, and that before a readable one, and an unreadable one last", () => {
    const run = on("h3", { run: "r0000000000000009", key: "r0000000000000009" });
    expect(folded([on("h1", { readable: false }), on("h2"), on("h4", { elsewhere: { program: "terminal" } }), run])[0]?.hostId).toBe("h3");
    expect(folded([on("h1", { readable: false }), on("h2")])[0]?.hostId).toBe("h2");
  });

  it("leaves a list of sessions each listed once as it came", () => {
    const list = [on("h1"), { ...on("h1"), session: "22222222-2222-4222-8222-222222222222", key: "22222222-2222-4222-8222-222222222222" }];
    expect(folded(list)).toEqual(list);
    expect(folded(list)[0]?.records).toBeUndefined();
  });
});

describe("a session that a run carries on", () => {
  const ended = { ...session("11111111-1111-4111-8111-111111111111", "ended", 100), run: undefined, session: "11111111-1111-4111-8111-111111111111" };
  const carried = { ...session("r0000000000000001", "waiting", 200), run: "r0000000000000001", session: undefined, resumes: ended.session };

  it("is folded into that run, so one conversation is one row", () => {
    expect(folded([carried, ended, session("r0000000000000002", "waiting", 50)]).map((s) => s.key)).toEqual(["r0000000000000001", "r0000000000000002"]);
    expect(sectionsOf([carried, ended], [{ id: "h1", label: "Bison", online: true, harnesses: [] }])[0]?.sessions.map((s) => s.key)).toEqual([
      "r0000000000000001",
    ]);
  });

  it("stays listed while no run carries it on", () => {
    expect(folded([ended]).map((s) => s.key)).toEqual([ended.key]);
  });

  it("puts the earlier conversation before the run's own words, and the person's words that carried it on after it", () => {
    const rows = foldLines(["says: Done, the test passes."], {
      harness: "claude",
      working: false,
      first: "Run the test now",
      earlier: ["you said: Fix the sync bug", "says: I found it."],
    });
    expect(rows.map((r) => (r.kind === "you" ? `you:${r.text}` : r.kind === "says" ? `says:${r.text}` : r.kind))).toEqual([
      "you:Fix the sync bug",
      "says:I found it.",
      "you:Run the test now",
      "says:Done, the test passes.",
    ]);
  });
});

describe("the sessions put away", () => {
  const all = [session("a", "ended", 100), session("b", "waiting", 300), session("c", "ended", 200), session("d", "asking", 50)];

  it("splits the sessions put away from the rest, the newest of them first", () => {
    const out = partitionArchived(all, { a: 1, c: 2 });
    expect(out.listed.map((s) => s.key)).toEqual(["b", "d"]);
    expect(out.archived.map((s) => s.key)).toEqual(["c", "a"]);
  });

  it("lists everything while nothing is put away", () => {
    const out = partitionArchived(all, {});
    expect(out.listed).toHaveLength(4);
    expect(out.archived).toEqual([]);
  });

  it("never hides a session that waits on the person, whatever was put away", () => {
    const out = partitionArchived(all, { d: 1, b: 1 });
    expect(out.listed.map((s) => s.key)).toContain("d");
    expect(out.archived.map((s) => s.key)).toEqual(["b"]);
    const computer = [session("e", "needs_computer", 1)];
    expect(partitionArchived(computer, { e: 1 }).listed).toHaveLength(1);
  });

  it("brings a put-away session back to the list when it starts to ask", () => {
    expect(partitionArchived([session("a", "working", 5)], { a: 1 }).archived).toHaveLength(1);
    expect(partitionArchived([session("a", "asking", 6)], { a: 1 }).archived).toHaveLength(0);
  });
});

describe("a session the computer lists and does not read", () => {
  const wire = { hostId: "h1", session: "00000000-0000-4000-8000-0000000000aa", folder: "~/other", title: "Plan it", state: "ended", at: 5 } as const;

  it("is kept with the computer's word that it is not readable, and a session that is readable carries none", () => {
    expect(sessionOf({ ...wire, readable: false }).readable).toBe(false);
    expect(sessionOf(wire)).not.toHaveProperty("readable");
  });

  it("stays in its computer's list among the rest, newest first, and has no reply to come back for", () => {
    const off = sessionOf({ ...wire, readable: false });
    const on = session("r1", "working", 9);
    expect(sectionsOf([off, on], [mac("h1", "Bison")])[0]?.sessions.map((s) => s.key)).toEqual(["r1", off.key]);
    expect(unread({ ...off, state: "waiting" }, 1, false)).toBe(false);
  });

  it("reads the place macOS guards that a computer names, only on a session that is not readable", () => {
    const guarded = sessionOf({ ...wire, readable: false, access: "documents" } as never);
    expect(guarded.access).toBe("documents");
    expect(sessionOf({ ...wire, readable: false, access: "elsewhere" } as never)).not.toHaveProperty("access");
    expect(sessionOf({ ...wire, access: "documents" } as never)).not.toHaveProperty("access");
  });

  it("says Remote is off on a computer in one line, and where to turn it on", () => {
    expect(codeOffWords("Bison")).toBe("Code is off on Bison. To turn it on, open Sylo on Bison and turn on Code. You do this once on each computer.");
    expect(unreadableStatus({}, true, "Bison")).toBe("On Bison");
    expect(unreadableWords({}, true, "Bison").line).toContain("open Sylo on Bison and turn on Code");
    // on that Mac itself its own switch is on the screen, so the line points to it instead of to the Mac the person is already on
    expect(unreadableWords({}, true, "Bison", true).line).toBe("To turn it on, use the switch below. You do this once on each computer.");
  });

  it("says a session in a guarded place needs Full Disk Access for Sylo on that computer", () => {
    expect(accessWords("documents", "Bison")).toBe(
      "Sessions in Documents need Full Disk Access for Sylo on Bison: System Settings > Privacy & Security > Full Disk Access.",
    );
    expect(accessWords("icloud", "Bison")).toContain("iCloud Drive");
    expect(unreadableWords({ access: "downloads" }, false, "Bison")).toEqual({ title: "Needs Full Disk Access", line: accessWords("downloads", "Bison") });
    expect(unreadableStatus({ access: "desktop" }, false, "Bison")).toBe("Needs access");
    // the same words for a start or a send that the computer refuses for it
    expect(refusalWords("folder_access", "documents", "Bison", "Claude Code")).toBe(accessWords("documents", "Bison"));
    expect(refusalWords("folder_access", undefined, "Bison", "Claude Code")).toContain("Full Disk Access");
  });

  it("has no per-folder words: not turned on, Coding sessions, a project folder in settings", () => {
    const all = [
      codeOffWords("Bison"),
      notSharedWords("Bison"),
      noFoldersWords("Bison"),
      unreadableWords({}, false, "Bison").line,
      refusalWords("outside_folders", undefined, "Bison", "Claude Code"),
    ];
    for (const words of all) expect(words).not.toMatch(/not turned on|coding sessions|project folder in|agent|assistant|bot\b|\u2014/i);
    expect(noFoldersWords("Bison")).toBe("No folders on Bison yet. Type a folder in your home folder, like ~/Developer/app.");
  });

  it("is off when the computer says so, or when none of its sessions reads and it has no folder, and not otherwise", () => {
    const row = (hostId: string, extra: object = {}) => ({ hostId, ...extra });
    const sessions = [row("h1", { readable: false as const }), row("h1", { readable: false as const }), row("h2", { readable: false as const }), row("h2")];
    const said = { from: "host" as const, folders: [] };
    expect(isOff({ ...said, off: true }, [], "h1")).toBe(true);
    expect(isOff(said, sessions, "h1")).toBe(true);
    // one that reads, a folder to start in, a computer not asked yet or one that cannot say: not off
    expect(isOff(said, sessions, "h2")).toBe(false);
    expect(isOff({ ...said, folders: [{}] }, sessions, "h1")).toBe(false);
    expect(isOff("loading", sessions, "h1")).toBe(false);
    expect(isOff(undefined, sessions, "h1")).toBe(false);
    expect(isOff({ from: "recent", folders: [] }, sessions, "h1")).toBe(false);
    // nothing listed on it is not a computer that is off
    expect(isOff(said, [], "h1")).toBe(false);
    // a session in a guarded place means Remote is on there
    expect(isOff(said, [row("h1", { readable: false as const, access: "documents" as const })], "h1")).toBe(false);
  });
});

describe("words that this device sent and the session took", () => {
  const note =
    "\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/.sylo-attachments/s/a.webp (picture)";
  const photo = { id: "p".repeat(22), kind: "image" as const, name: "p.webp", mime: "image/webp", size: 10 };
  const lines = ["says: Ready.", `you said: What is this?${note}`, "says: A cat."];

  it("is one row of the person's, with the send's key and its picture, and no note", () => {
    const rows = foldLines(lines, { harness: "claude", working: false, taken: [{ line: 1, block: 0, id: "x1", attachments: [photo] }] });
    const you = rows.filter((row) => row.kind === "you");
    expect(you).toHaveLength(1);
    expect(you[0]).toMatchObject({ key: "sent-x1", text: "What is this?", attachments: [photo], taken: true });
    expect(JSON.stringify(rows)).not.toMatch(/attached|sylo-attachments/);
  });

  it("marks the line by its place in the count the rows are keyed by, whatever page the lines start at", () => {
    const rows = foldLines(lines, { harness: "claude", working: false, from: -5, taken: [{ line: -4, block: 0, id: "x1" }] });
    expect(rows.filter((row) => row.kind === "you").map((row) => row.key)).toEqual(["sent-x1"]);
    const other = foldLines(lines, { harness: "claude", working: false, from: -5, taken: [{ line: 1, block: 0, id: "x1" }] });
    expect(other.filter((row) => row.kind === "you").map((row) => row.key)).toEqual(["-4-0"]);
  });

  it("is a transcript row that carries no note and no picture when no send is marked, and is still taken", () => {
    const rows = foldLines(lines, { harness: "claude", working: false });
    expect(rows.filter((row) => row.kind === "you")).toEqual([{ kind: "you", key: "1-0", text: "What is this?", delivery: "sent", taken: true }]);
  });
});

describe("the words of a refusal", () => {
  it("says a missing folder is a folder, and pictures or files only when pictures or files went", () => {
    expect(refusalWords("not_found", "folder", "Bison", "Claude Code")).toContain("folder");
    expect(refusalWords("not_found", "folder", "Bison", "Claude Code")).not.toMatch(/picture|file/);
    expect(refusalWords("not_found", undefined, "Bison", "Claude Code")).not.toMatch(/picture|file/);
    expect(refusalWords("not_found", "attached", "Bison", "Claude Code")).toContain("picture or file");
  });

  it("says a session another program is running is not carried on, and what to do", () => {
    const words = refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code");
    expect(words).toContain("Stop it there");
    expect(words).toContain("Bison");
    expect(words).toContain("another program");
  });

  it("names the program the session runs in when the computer said which", () => {
    const words = refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code", { elsewhere: { program: "terminal" } });
    expect(words).toBe("Running in Terminal on Bison. Stop it there to carry on here.");
    expect(refusalWords("not_allowed", "running_elsewhere", "Bison", "Claude Code", { elsewhere: {} })).toContain("another program");
  });
});

describe("a session the computer reaches through its owner", () => {
  const wire = {
    hostId: "h1",
    session: "00000000-0000-4000-8000-0000000000aa",
    folder: "~/w",
    title: "Plan it",
    state: "ended",
    at: 5,
    elsewhere: { program: "rs" },
  } as const;

  it("keeps the computer's deliver, and a session without it carries none", () => {
    expect(sessionOf({ ...wire, deliver: true }).deliver).toBe(true);
    expect(sessionOf(wire)).not.toHaveProperty("deliver");
  });

  it("a row its owner queued or holds carries the owner, and one it took carries none", () => {
    const rowFor = (state: RowState) =>
      foldLines([], { harness: "claude", working: false, sent: [sentRow("a", "hi", 0, { state })] }).find((r) => r.kind === "you");
    expect(rowFor({ kind: "delivered", owner: "held" })).toMatchObject({ delivery: "sent", owner: "held" });
    expect(rowFor({ kind: "delivered", owner: "queued" })).toMatchObject({ owner: "queued" });
    expect(rowFor({ kind: "delivered" })).not.toHaveProperty("owner");
  });
});
