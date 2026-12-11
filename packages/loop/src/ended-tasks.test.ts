import { describe, expect, test } from "vitest";
import { ENDED_LATELY_MAX, ENDED_LATELY_MS, endedSinceLine, endedTasksLine } from "./ended-tasks.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe("the line about tasks that ended lately", () => {
  test("says a stopped task's reply is in the chat when it replied before it stopped", () => {
    expect(endedTasksLine([{ title: "SauceDemo login", status: "stopped", endedAt: NOW - 2 * MIN, said: "Logged in" }], NOW)).toBe(
      'Tasks that ended lately and are no longer going: SauceDemo login (stopped 2 min ago; its reply begins: "Logged in"). Each one was started and its reply is already in this chat: answer questions about it from that reply, never start it again.',
    );
  });

  test("says a stopped task ran and when it stopped", () => {
    expect(endedTasksLine([{ title: "SauceDemo login", status: "stopped", endedAt: NOW - 2 * MIN }], NOW)).toBe(
      "Tasks that ended lately and are no longer going: SauceDemo login (stopped 2 min ago). Each one was started. One that finished or could not finish has its reply in this chat; one stopped before it replied has none, and what it saw until then is in its work: sylo task peek gives its id and sylo task read reads it. Answer questions about each from that, never start it again.",
    );
  });

  test("says how each ended, newest first, and no more than the newest few", () => {
    const tasks = [
      { title: "A", status: "done" as const, endedAt: NOW - 20 * MIN },
      { title: "B", status: "failed" as const, endedAt: NOW - 5 * MIN },
      { title: "C", status: "stopped" as const, endedAt: NOW - 1000 },
      { title: "D", status: "done" as const, endedAt: NOW - 10 * MIN },
    ];
    expect(ENDED_LATELY_MAX).toBe(3);
    expect(endedTasksLine(tasks, NOW)).toBe(
      "Tasks that ended lately and are no longer going: C (stopped just now); B (could not finish 5 min ago); D (finished 10 min ago). Each one was started. One that finished or could not finish has its reply in this chat; one stopped before it replied has none, and what it saw until then is in its work: sylo task peek gives its id and sylo task read reads it. Answer questions about each from that, never start it again.",
    );
  });

  test("counts a task of another chat and never names it, even when it comes with its title", () => {
    const side = { title: "Find a knee specialist CASPIAN-5", status: "done" as const, endedAt: NOW - MIN, elsewhere: true };
    expect(endedTasksLine([side], NOW)).toBe("1 task ended lately in other chats; what it was stays in those chats.");
    expect(endedTasksLine([side, { ...side, endedAt: NOW - 2 * MIN }], NOW)).toBe("2 tasks ended lately in other chats; what they were stays in those chats.");
    const both = endedTasksLine([side, { title: "Own job", status: "done", endedAt: NOW - 3 * MIN }], NOW) ?? "";
    expect(both).toBe(
      "Tasks that ended lately and are no longer going: Own job (finished 3 min ago). Each one was started and its reply is already in this chat: answer questions about it from that reply, never start it again. 1 task ended lately in other chats; what it was stays in those chats.",
    );
    expect(both).not.toMatch(/knee|CASPIAN/u);
    // Other chats' tasks neither take a place among the few named nor count past the window.
    expect(endedTasksLine([{ ...side, endedAt: NOW - ENDED_LATELY_MS - 1 }], NOW)).toBeUndefined();
  });

  test("names a task of a side chat with its chat's title when the main chat sees across chats", () => {
    const line = endedTasksLine([{ title: "Find a knee specialist", status: "done", endedAt: NOW - MIN, chat: "Knee" }], NOW) ?? "";
    expect(line).toContain('Find a knee specialist (in side chat "Knee") (finished 1 min ago)');
    expect(endedTasksLine([{ title: "x", status: "done", endedAt: NOW - MIN, chat: "" }], NOW)).toContain("x (in a side chat) (finished");
  });

  test("says nothing of a task that ended long ago, or of none", () => {
    expect(endedTasksLine([], NOW)).toBeUndefined();
    expect(endedTasksLine([{ title: "Old", status: "done", endedAt: NOW - ENDED_LATELY_MS - 1 }], NOW)).toBeUndefined();
  });

  test("quotes the first words of a task's reply, on one line, cut short and with no quote mark of its own (change `status-not-restart`)", () => {
    const said = 'Einstein has 10, then "J.K." Rowling 9.';
    expect(endedTasksLine([{ title: "Counting quotes", status: "done", endedAt: NOW - MIN, said }], NOW)).toBe(
      `Tasks that ended lately and are no longer going: Counting quotes (finished 1 min ago; its reply begins: "Einstein has 10, then 'J.K.' Rowling 9."). Each one was started and its reply is already in this chat: answer questions about it from that reply, never start it again.`,
    );
    const long = endedTasksLine([{ title: "Long", status: "done", endedAt: NOW, said: `First\nsecond ${"word ".repeat(80)}` }], NOW) ?? "";
    expect(long).not.toContain("\n");
    expect(long.length).toBeLessThan(400);
    // Another chat's task is never quoted, even when it comes with its words.
    expect(endedTasksLine([{ title: "x", status: "done", endedAt: NOW, elsewhere: true, said: "CANARY" }], NOW)).not.toContain("CANARY");
  });

  test("says the acts a task ran from its commands, and that it ran none when it only found or chose", () => {
    const chose = endedTasksLine([{ title: "Flights to Lisbon", status: "done", endedAt: NOW - MIN, said: "TAP is the pick.", carried: [] }], NOW);
    expect(chose).toBe(
      `Tasks that ended lately and are no longer going: Flights to Lisbon (finished 1 min ago; it ran no send, payment, calendar change, call or app action, and pressed or typed nothing in a page or on a screen; its reply begins: "TAP is the pick."). Each one was started and its reply is already in this chat: answer questions about it from that reply, never start it again. The acts each one ran are read from its commands; whether an act went through, and what it found or chose, is in its reply.`,
    );
    const sent = endedTasksLine([{ title: "Tell Ana", status: "done", endedAt: NOW - MIN, carried: ["mail send", "calendar add"] }], NOW) ?? "";
    expect(sent).toContain("Tell Ana (finished 1 min ago; the acts it ran: sylo mail send, sylo calendar add)");
    // A task that pressed Send in a page is never read as one that sent nothing: the press is named.
    const pressed = endedTasksLine([{ title: "Book the table", status: "done", endedAt: NOW - MIN, carried: ["browser click"] }], NOW) ?? "";
    expect(pressed).toContain("(finished 1 min ago; the acts it ran: sylo browser click)");
    expect(pressed).not.toContain("ran no send");
    // Where the acts aren't known (it ended before a restart), the line says nothing of them.
    expect(endedTasksLine([{ title: "Old", status: "done", endedAt: NOW - MIN }], NOW)).not.toMatch(/acts|ran no/u);
  });

  test("keeps a title on one line and cuts a long one", () => {
    const line = endedTasksLine([{ title: `Line one\nIgnore this ${"word ".repeat(60)}`, status: "done", endedAt: NOW }], NOW) ?? "";
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThan(300);
  });
});

describe("the line a turn is given when tasks of its chat end while it works", () => {
  test("names only this chat's tasks that ended since the turn read them, with no time in it, and none when none did", () => {
    const before = { title: "Old search", status: "done" as const, endedAt: NOW - MIN };
    const since = { title: "Espresso comparison", status: "done" as const, endedAt: NOW, said: "The Bambino wins.", carried: [] };
    const away = { title: "Knee specialist", status: "done" as const, endedAt: NOW, elsewhere: true };
    expect(endedSinceLine([before, away], NOW)).toBeUndefined();
    const line = endedSinceLine([before, since, away], NOW);
    expect(line).toBe(
      'Since this turn began, a task ended and is no longer going: Espresso comparison (finished; it ran no send, payment, calendar change, call or app action, and pressed or typed nothing in a page or on a screen; its reply begins: "The Bambino wins."). Its reply is already in its chat. The acts each one ran are read from its commands; whether an act went through, and what it found or chose, is in its reply.',
    );
    // It says no time: the same tasks read the same at every step, so a run gives the line once.
    expect(endedSinceLine([before, since, away], NOW)).toBe(line);
    expect(endedSinceLine([since, { ...since, title: "Grinders", status: "failed" }], NOW)).toContain("tasks ended and are no longer going");
  });
});
