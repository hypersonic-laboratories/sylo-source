// What the import screen and the page that takes an import out again say, read from their view models: every state's words, where each
// number comes from, the imports listed from the notes themselves, the hold, and the sentences held to what is true.
import { describe, expect, it } from "vitest";

import { IMPORT_LINES } from "./import-lines";
import * as words from "./import-view";
import type { NotedImport, NotedLine, NotedState, NotedStatus, NotedWhy } from "./source";

const NOW = new Date(2026, 9, 13, 9, 41, 0).getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NAME = "Sylo";
const NBSP = String.fromCodePoint(0xa0);

const LINES: readonly NotedLine[] = [
  { id: "9", text: "Lives in Toronto", at: NOW - MINUTE, by: "import", from: "ChatGPT", batch: "b3" },
  { id: "8", text: "Takes coffee with oat milk", at: NOW - MINUTE, by: "you", from: "ChatGPT", batch: "b3", changed: NOW },
  { id: "7", text: "Has a dog named Pepper", at: NOW - MINUTE, by: "import", from: "ChatGPT", batch: "b3" },
  { id: "6", text: "Prefers the aisle seat on long flights", at: NOW - 20 * MINUTE, by: "sylo", topic: "Travel" },
  { id: "5", text: "Works from home on Fridays", at: NOW - 3 * DAY, by: "import", from: "a file", batch: "b2" },
  { id: "4", text: "Shoe size 42", at: NOW - 40 * DAY, by: "import", batch: "b1" },
  { id: "3", text: "Allergic to penicillin", at: NOW - 41 * DAY, by: "you" },
];

/** Everything a view gives, read with plain spaces: the sentences bind a number to its noun with a non-breaking one. */
function spaced<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll(NBSP, " ") as T;
  if (Array.isArray(value)) return value.map(spaced) as T;
  if (value === null || typeof value !== "object" || LINES.includes(value as unknown as NotedLine)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, spaced(each)])) as T;
}
const read =
  <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): R =>
    spaced(fn(...args));
const importPageView = read(words.importPageView);
const importRunView = read(words.importRunView);
const removeImportView = read(words.removeImportView);
const pastImports = read(words.pastImports);

const ready = (lines: readonly NotedLine[] = LINES, more = false): NotedState => ({ status: "ready", lines, more });
const NO_READ = { skipped: 0, split: 0, over: 0 };
const run = (over: Partial<NotedImport> & Pick<NotedImport, "kind">): NotedImport =>
  ({
    batch: "b3",
    from: "chatgpt",
    lines: 3,
    answered: 0,
    came: 0,
    same: 0,
    leftOut: 0,
    read: NO_READ,
    ...(over.kind === "done" ? { rest: 0 } : {}),
    ...over,
  }) as NotedImport;
const runView = (over: Partial<NotedImport> & Pick<NotedImport, "kind">, state: NotedState = ready(), pages = false) =>
  importRunView(run(over), state, NAME, { removes: !pages, pages });

describe("before an import", () => {
  it("says what bringing lines in does, in two sentences, and where the list of who gets facts is", () => {
    expect(importPageView(ready(), NAME)).toEqual({
      can: true,
      print: [
        "Everything in it comes in at once, as facts Sylo can read.",
        "Correct or forget any of them afterwards in Mepedia, or take the whole import out again.",
      ],
      disclosure: { line: "Who gets your facts when Sylo reads them is listed in Settings.", link: "See who gets them" },
    });
  });

  it("takes an import only where your Sylo can be asked to keep facts, and says why where it can't", () => {
    const said = (status: NotedStatus) => importPageView({ status }, NAME);
    for (const status of ["ready", "loadingMore", "checking"] as const) expect(said(status).can, status).toBe(true);
    expect(said("loading")).toMatchObject({ can: false, cant: "Checking Sylo’s facts…" });
    expect(said("offline")).toMatchObject({ can: false, cant: "This device isn’t connected to Sylo, so nothing can be brought in right now." });
    expect(said("locked")).toMatchObject({ can: false, cant: "Sylo is sealed, so nothing can be brought in right now." });
    expect(said("unavailable")).toMatchObject({
      can: false,
      cant: "Sylo is running a version that can’t take facts from here yet, so nothing can be brought in.",
    });
    expect(said("busy")).toMatchObject({ can: false, cant: "Sylo is busy just now, so nothing can be brought in. Try again in a moment.", again: "Try again" });
    expect(said("unreachable")).toMatchObject({
      can: false,
      cant: "Sylo’s facts couldn’t be read just now, so nothing can be brought in.",
      again: "Try again",
    });
    // only a read that can be asked again offers to
    for (const status of ["loading", "offline", "locked", "unavailable"] as const) expect(said(status).again, status).toBeUndefined();
  });

  it("says why what was pasted or chosen brought nothing in", () => {
    expect(words.bringProblemWords("no_paste")).toBe("Nothing to paste was found. Copy the reply first, or paste it into the field here yourself.");
    expect(words.bringProblemWords("nothing")).toBe("Nothing in that reads as a line to keep, so nothing was brought in.");
    expect(words.bringProblemWords("other_data")).toBe("That is another app’s data file, which can’t be read here yet. Nothing was brought in.");
    expect(words.bringProblemWords("file_too_big")).toBe("That file is larger than an import can take (1 MB). Nothing was brought in.");
    expect(words.bringProblemWords("file_not_text")).toBe("That file isn’t plain text, so nothing was brought in.");
    expect(words.bringProblemWords("file_unreadable")).toBe("That file couldn’t be read. Nothing was brought in.");
    expect(words.bringProblemWords("not_sent")).toBe("Couldn’t start that just now. Try again in a moment.");
  });
});

describe("an import on its way", () => {
  it("says how many lines are going, and how far your Sylo has answered", () => {
    expect(runView({ kind: "sending", lines: 180 })).toEqual({
      kind: "sending",
      title: "Bringing in 180 lines…",
      body: ["You can leave this page while it goes. If the app is closed first, what has come in stays and the rest isn’t sent."],
    });
    expect(runView({ kind: "sending", lines: 180, answered: 100, came: 92, same: 8 }).body[0]).toBe("100 of 180 lines done so far.");
    expect(runView({ kind: "sending", lines: 1 }).title).toBe("Bringing in 1 line…");
  });

  it("offers nothing to press while it goes: no review, no confirmation, no way to pick lines", () => {
    const view = runView({ kind: "sending", lines: 180, answered: 50, came: 50 });
    expect(Object.keys(view).sort()).toEqual(["body", "kind", "title"]);
  });

  it("says why a part on its way hasn't landed", () => {
    expect(runView({ kind: "sending", held: "offline" }).body[0]).toBe("Not connected. The part on its way is kept and sent when this device is back.");
    expect(runView({ kind: "sending", held: "locked" }).body[0]).toBe("Sylo is sealed and can’t take this yet. It goes through once it can.");
    expect(runView({ kind: "sending", held: "slow" }).body[0]).toBe("Still waiting for Sylo to answer…");
  });
});

describe("an import that stopped part-way", () => {
  const paused = (why: NotedWhy, over: Partial<NotedImport> = {}) =>
    runView({ kind: "paused", why, lines: 180, answered: 100, came: 92, same: 8, ...over } as never);

  it("says why, how far it got by your Sylo's own count, and offers to send the rest or stop there", () => {
    expect(paused("busy")).toEqual({
      kind: "paused",
      title: "The import stopped part-way",
      body: [
        "Sylo is busy just now, so the rest didn’t come in. Try again in a moment.",
        "100 of 180 lines are done, and 92 facts came in.",
        "8 lines were already kept, so Sylo skipped them.",
      ],
      resume: { label: "Send the rest", disabled: false },
      stop: { label: "Stop here", hint: "Keeps what came in, and lets go of the lines not sent" },
    });
  });

  it("has a sentence for each reason", () => {
    expect(paused("offline").body[0]).toBe("This device isn’t connected, so the rest wasn’t sent.");
    expect(paused("full").body[0]).toBe(
      "Sylo is keeping as many facts as it can, so the rest didn’t come in. Forget some facts in Mepedia to make room, then send the rest.",
    );
    expect(paused("locked").body[0]).toBe("Sylo is sealed, so the rest didn’t come in.");
    expect(paused("unknown").body[0]).toBe("Couldn’t confirm whether the last part sent came in. Send it again to find out: Sylo keeps no line twice.");
    expect(paused("refused").body[0]).toBe("Sylo didn’t take the next part, so the rest didn’t come in.");
    expect(paused("busy", { answered: 50, came: 1, same: 49 }).body[1]).toBe("50 of 180 lines are done, and 1 fact came in.");
  });

  it("says it hasn't gone through, not that it stopped part-way, when nothing was answered at all", () => {
    const none = (why: NotedWhy) => paused(why, { answered: 0, came: 0, same: 0 });
    expect(none("offline")).toMatchObject({
      title: "The import hasn’t gone through",
      body: ["This device isn’t connected, so nothing was sent.", "Nothing has come in yet."],
      resume: { label: "Try again", disabled: false },
      stop: { label: "Stop here" },
    });
    expect(none("busy").body[0]).toBe("Sylo is busy just now, so nothing came in. Try again in a moment.");
    expect(none("full").body[0]).toBe(
      "Sylo is keeping as many facts as it can, so nothing came in. Forget some facts in Mepedia to make room, then try again.",
    );
    expect(none("locked").body[0]).toBe("Sylo is sealed, so nothing came in.");
    expect(none("refused").body[0]).toBe("Sylo didn’t take these lines.");
    // your Sylo can't hold lines to a setting it can't read: said, with the way to mend it
    expect(none("unreadable").body[0]).toBe(
      "Sylo can’t read your setting for what it keeps, so nothing came in. Set it again under “What Sylo keeps”, then try again.",
    );
    expect(paused("unreadable", { answered: 50, came: 50, same: 0 }).body[0]).toBe(
      "Sylo can’t read your setting for what it keeps, so the rest didn’t come in. Set it again under “What Sylo keeps”, then send the rest.",
    );
    expect(none("unknown").body[0]).toBe("Couldn’t confirm whether the last part sent came in. Send it again to find out: Sylo keeps no line twice.");
  });

  it("can't send the rest while your Sylo can't be asked, and says why under the button", () => {
    const view = importRunView(run({ kind: "paused", why: "offline" } as never), { status: "offline", lines: [], more: false }, NAME, { removes: true });
    expect(view.resume).toEqual({ label: "Try again", disabled: true, cant: "Not connected" });
    expect(view.stop).toBeDefined();
  });
});

describe("an import that ended", () => {
  it("says how many facts came in, by your Sylo's count, and leads to them, to taking them out again, and to bringing in more", () => {
    expect(runView({ kind: "done", lines: 3, answered: 3, came: 3 })).toEqual({
      kind: "done",
      title: "3 facts brought in",
      body: ["Correct or forget any of them in Mepedia."],
      see: "See them in Mepedia",
      remove: { label: "Remove these 3", hint: "Opens a page that asks before forgetting them. There is no put-back.", batch: "b3" },
      again: "Import more",
    });
    expect(runView({ kind: "done", lines: 1, answered: 1, came: 1 }, ready(LINES.slice(0, 1)))).toMatchObject({
      title: "1 fact brought in",
      body: ["Correct or forget it in Mepedia."],
      see: "See it in Mepedia",
      remove: { label: "Remove this fact" },
    });
  });

  it("says how many lines were already kept, and how many were held back, only where there are any", () => {
    const view = runView({ kind: "done", lines: 12, answered: 12, came: 3, same: 8, leftOut: 1 });
    expect(view.body).toEqual([
      "8 lines were already kept, so Sylo skipped them.",
      "1 line was held back: it matches a topic you told Sylo to leave out.",
      "Correct or forget any of them in Mepedia.",
    ]);
    expect(runView({ kind: "done", lines: 5, answered: 5, came: 3, same: 1, leftOut: 2 }).body.slice(0, 2)).toEqual([
      "1 line was already kept, so Sylo skipped it.",
      "2 lines were held back: they match a topic you told Sylo to leave out.",
    ]);
    // the count is all it says of them: no topic is named, and no word of a line held back
    const held = JSON.stringify(runView({ kind: "done", lines: 5, answered: 5, came: 3, same: 0, leftOut: 2 }));
    expect(held).toContain("they match a topic you told Sylo to leave out.");
    expect(held).not.toMatch(/“|topic “|about (?:your|my|the)|health/);
    // none held back, none said: the line shows only when your Sylo counted one
    expect(JSON.stringify(runView({ kind: "done", lines: 3, answered: 3, came: 3 }))).not.toMatch(/held back|leave out|already kept/);
  });

  it("says so when nothing new came in, and offers nothing to see or remove", () => {
    const view = runView({ kind: "done", lines: 3, answered: 3, came: 0, same: 3 });
    expect(view).toEqual({ kind: "done", title: "Nothing new came in", body: ["3 lines were already kept, so Sylo skipped them."], again: "Import more" });
  });

  it("accounts for every line this device didn't send as it was: over the most an import takes, cut for length, left out as framing", () => {
    const view = runView({ kind: "done", lines: IMPORT_LINES, answered: IMPORT_LINES, came: IMPORT_LINES, read: { over: 140, split: 2, skipped: 3 } });
    expect(view.body).toEqual([
      "2 lines were longer than a fact can be (2,000 characters), so each was cut into more than one.",
      "Cut that way, the text had 2,140 lines. Mepedia keeps up to 2,000 facts, so the last 140 weren’t brought in.",
      "3 lines were headings, repeats or stray numbers, and were left out on this device.",
      "Correct or forget any of them in Mepedia.",
    ]);
    expect(runView({ kind: "done", lines: IMPORT_LINES, answered: IMPORT_LINES, came: IMPORT_LINES, read: { over: 140, split: 0, skipped: 0 } }).body[0]).toBe(
      "The text had 2,140 lines. Mepedia keeps up to 2,000 facts, so the last 140 weren’t brought in.",
    );
    const one = runView({ kind: "done", lines: IMPORT_LINES, answered: IMPORT_LINES, came: IMPORT_LINES, read: { over: 1, split: 1, skipped: 1 } });
    expect(one.body.slice(0, 3)).toEqual([
      "1 line was longer than a fact can be (2,000 characters), so it was cut into more than one.",
      "Cut that way, the text had 2,001 lines. Mepedia keeps up to 2,000 facts, so the last one wasn’t brought in.",
      "1 line was a heading, a repeat or a stray number, and was left out on this device.",
    ]);
    // and the same is said while it is stopped part-way, since it may be ended there
    expect(runView({ kind: "paused", why: "busy", lines: IMPORT_LINES, read: { over: 140, split: 0, skipped: 0 } } as never).body).toContain(
      "The text had 2,140 lines. Mepedia keeps up to 2,000 facts, so the last 140 weren’t brought in.",
    );
  });

  it("says what was not sent when it was stopped part-way, and never counts those lines as in", () => {
    const base = { kind: "done" as const, lines: 180, answered: 100, came: 92, same: 8, rest: 80 };
    expect(runView({ ...base, why: "stopped" })).toMatchObject({
      title: "92 facts brought in",
      body: ["8 lines were already kept, so Sylo skipped them.", "The last 80 lines weren’t brought in.", "Correct or forget any of them in Mepedia."],
    });
    expect(runView({ ...base, why: "full" }).body[1]).toBe("Sylo is keeping as many facts as it can, so the last 80 lines didn’t come in.");
    expect(runView({ ...base, why: "unknown" }).body[1]).toBe(
      "The last 80 lines aren’t counted here: one part couldn’t be confirmed, and any after it weren’t sent. Mepedia shows what is kept.",
    );
    expect(runView({ ...base, rest: 1, why: "stopped" }).body[1]).toBe("The last line wasn’t brought in.");
    expect(runView({ ...base, rest: 1, why: "full" }).body[1]).toBe("Sylo is keeping as many facts as it can, so the last line didn’t come in.");
    expect(runView({ ...base, rest: 1, why: "unknown" }).body[1]).toBe("Couldn’t confirm whether the last line came in. Mepedia shows what is kept.");
    expect(runView({ kind: "done", lines: 201, answered: 0, came: 0, rest: 201, why: "refused" })).toMatchObject({
      title: "Nothing new came in",
      body: ["These lines couldn’t be sent as they are, so nothing was brought in."],
    });
  });

  it("says none came in, not the last of them, when the import ended before any part was answered", () => {
    const none = { kind: "done" as const, lines: 60, answered: 0, came: 0, rest: 60 };
    // stopped after your Sylo turned the first part down, or with no connection: sent or not, none of it was kept
    expect(runView({ ...none, why: "stopped" })).toMatchObject({ title: "Nothing new came in", body: ["None of the 60 lines was brought in."] });
    expect(runView({ ...none, why: "offline" }).body).toEqual(["None of the 60 lines was brought in."]);
    expect(runView({ ...none, why: "full" }).body).toEqual(["Sylo is keeping as many facts as it can, so none of the 60 lines came in."]);
    expect(runView({ ...none, why: "unknown" }).body).toEqual([
      "None of the 60 lines is counted here: one part couldn’t be confirmed, and any after it weren’t sent. Mepedia shows what is kept.",
    ]);
    const one = { ...none, lines: 1, rest: 1 };
    expect(runView({ ...one, why: "stopped" }).body).toEqual(["The line wasn’t brought in."]);
    expect(runView({ ...one, why: "full" }).body).toEqual(["Sylo is keeping as many facts as it can, so the line didn’t come in."]);
    expect(runView({ ...one, why: "unknown" }).body).toEqual(["Couldn’t confirm whether the line came in. Mepedia shows what is kept."]);
    expect(JSON.stringify([runView({ ...none, why: "stopped" }), runView({ ...none, why: "full" }), runView({ ...none, why: "unknown" })])).not.toMatch(
      /the last/i,
    );
  });

  it("says of a file of exported facts that entries with no words were left out, in its own words", () => {
    const body = (skipped: number) => runView({ kind: "done", lines: 2, answered: 2, came: 2, read: { ...NO_READ, skipped, own: "json" } }).body;
    expect(body(2)[0]).toBe("2 entries of the file held no words, and were left out on this device.");
    expect(body(1)[0]).toBe("1 entry of the file held no words, and was left out on this device.");
    expect(JSON.stringify(body(2))).not.toMatch(/headings/);
  });

  it("says what a file of facts exported from Mepedia does and doesn't bring", () => {
    // its JSON brings who or what each note is about as well; its Markdown, words alone
    expect(runView({ kind: "done", lines: 2, answered: 2, came: 2, read: { ...NO_READ, own: "json" } }).body[0]).toBe(
      "A file of facts exported from Mepedia brings their words, and who or what each is about: topics and dates don’t come with them.",
    );
    expect(runView({ kind: "done", lines: 2, answered: 2, came: 2, read: { ...NO_READ, own: "markdown" } }).body[0]).toBe(
      "A file of facts exported from Mepedia brings their words alone: topics and dates don’t come with them.",
    );
  });

  it("says how many facts of the file named who or what they are about in a way that couldn't be read, so came in about nothing (review)", () => {
    const done = { kind: "done" as const, lines: 3, answered: 3, came: 3 };
    expect(runView({ ...done, read: { ...NO_READ, own: "json", aboutUnread: 1 } }).body).toContain(
      "1 fact of the file said who or what it is about in a way Mepedia can’t read, so it came in about nothing.",
    );
    expect(runView({ ...done, read: { ...NO_READ, own: "json", aboutUnread: 2 } }).body).toContain(
      "2 facts of the file said who or what they are about in a way Mepedia can’t read, so they came in about nothing.",
    );
    expect(JSON.stringify(runView({ ...done, read: { ...NO_READ, own: "json" } }).body)).not.toMatch(/can’t read/);
  });

  it("says how the facts that came in are filed by who or what the file said they are about, and where the ones that weren't are", () => {
    const done = { kind: "done" as const, lines: 3, answered: 3, came: 3, read: { ...NO_READ, own: "json" as const } };
    const body = (about: { count: number; filed: number; failed: number }) => runView({ ...done, about }).body;
    expect(body({ count: 3, filed: 1, failed: 0 })).toContain("Filing 3 facts by who or what the file said they are about… 1 of 3 done so far.");
    expect(body({ count: 1, filed: 0, failed: 0 })).toContain("Filing the fact by who or what the file said it is about…");
    expect(body({ count: 3, filed: 3, failed: 0 })).toContain("3 facts are filed by who or what the file said they are about.");
    expect(body({ count: 3, filed: 2, failed: 1 })).toEqual(
      expect.arrayContaining([
        "2 facts are filed by who or what the file said they are about.",
        "1 fact came in without who or what it is about. Find it under “Not filed” in Mepedia, and file it there.",
      ]),
    );
    expect(body({ count: 2, filed: 0, failed: 2 })).toContain(
      "2 facts came in without who or what they are about. Find them under “Not filed” in Mepedia, and file them there.",
    );
    // an import with none to file says nothing of it
    expect(JSON.stringify(runView(done).body)).not.toMatch(/filed|Not filed/);
  });

  it("counts what can be removed from the facts listed where the whole list is held, and from your Sylo's answer where it isn't", () => {
    const done = { kind: "done" as const, lines: 5, answered: 5, came: 5 };
    // three of that import are listed now: two were forgotten since
    expect(runView(done).remove?.label).toBe("Remove these 3");
    expect(runView(done, ready(LINES, true)).remove?.label).toBe("Remove these 5");
    expect(runView(done, { status: "checking", lines: LINES, more: false }).remove?.label).toBe("Remove these 5");
    // every one of them forgotten since: nothing to remove
    expect(runView(done, ready(LINES.filter((line) => line.batch !== "b3"))).remove).toBeUndefined();
  });

  it("says so when your facts were read again from your Sylo since the import began: its numbers may not be of what is kept now", () => {
    const caveat = "Your facts were read again from Sylo since this began, so these numbers may not match what is kept now. Mepedia shows what is kept.";
    const done = { kind: "done" as const, lines: 120, answered: 120, came: 120, moved: true as const };
    // it is the first thing under the headline, so it is said aloud with it
    expect(runView(done).body[0]).toBe(caveat);
    // what can be removed is counted from the notes listed, and where they aren't all read no number is offered
    expect(runView(done).remove?.label).toBe("Remove these 3");
    expect(runView(done, ready(LINES, true)).remove).toBeUndefined();
    expect(runView({ kind: "paused", why: "busy", lines: 120, answered: 50, came: 50, moved: true } as never).body).toContain(caveat);
    // an import that went under one store says nothing of it
    expect(JSON.stringify(runView({ kind: "done", lines: 120, answered: 120, came: 120 }))).not.toContain("read again");
  });

  it("on the sample pages it leads to the page, and offers no taking out again", () => {
    // the notes are listed, and still no way to take them out is offered: this source can't
    expect(runView({ kind: "done", lines: 3, answered: 3, came: 3 }, ready(), true)).toEqual({
      kind: "done",
      title: "3 facts brought in",
      body: ["Correct or forget any of them on your page."],
      see: "See your page",
      again: "Import more",
    });
  });

  it("is said aloud by its headline, with why it stopped where it did", () => {
    expect(spaced(words.importSays(words.importRunView(run({ kind: "sending", lines: 180 }), ready(), NAME, { removes: true })))).toBe(
      "Bringing in 180 lines…",
    );
    expect(
      spaced(words.importSays(words.importRunView(run({ kind: "done", lines: 3, answered: 3, came: 2, same: 1 }), ready(), NAME, { removes: true }))),
    ).toBe("2 facts brought in. 1 line was already kept, so Sylo skipped it.");
    expect(spaced(words.importSays(words.importRunView(run({ kind: "paused", why: "offline", answered: 2 } as never), ready(), NAME, { removes: true })))).toBe(
      "The import stopped part-way. This device isn’t connected, so the rest wasn’t sent.",
    );
  });

  it("is felt and said once for each state an import comes to, however often its page is opened", () => {
    const told = words.newImportTold();
    expect(told.tells(undefined)).toBe(false);
    expect(told.tells({ batch: "b1", kind: "sending" })).toBe(true);
    expect(told.tells({ batch: "b1", kind: "sending" })).toBe(false);
    // it ends while the page is up: felt then
    expect(told.tells({ batch: "b1", kind: "done" })).toBe(true);
    // the page is drawn again, left, and opened again on the import that has ended: not felt again
    expect(told.tells({ batch: "b1", kind: "done" })).toBe(false);
    expect(told.tells(undefined)).toBe(false);
    expect(told.tells({ batch: "b1", kind: "done" })).toBe(false);
    // another import: stopped, sent again, stopped again and ended are each news, once
    expect(told.tells({ batch: "b2", kind: "paused" })).toBe(true);
    expect(told.tells({ batch: "b2", kind: "paused" })).toBe(false);
    expect(told.tells({ batch: "b2", kind: "sending" })).toBe(true);
    expect(told.tells({ batch: "b2", kind: "paused" })).toBe(true);
    expect(told.tells({ batch: "b2", kind: "done" })).toBe(true);
    expect(told.tells({ batch: "b2", kind: "done" })).toBe(false);
    // one that ended while the page was away is felt the first time it is seen, and only then
    expect(told.tells({ batch: "b3", kind: "done" })).toBe(true);
    expect(told.tells({ batch: "b3", kind: "done" })).toBe(false);
  });

  it("holds each number to its noun", () => {
    const all = JSON.stringify(
      words.importRunView(run({ kind: "done", lines: 12, answered: 12, came: 3, same: 8, leftOut: 2 }), ready(), NAME, { removes: true }),
    );
    expect(all).toContain(`3${NBSP}facts brought in`);
    expect(all).toContain(`8${NBSP}lines were already kept`);
    expect(all).toContain(`2${NBSP}lines were held back`);
  });
});

describe("the imports there are", () => {
  it("are read from the facts: one for each import's id, newest first, with where it came from, when, and how many of its facts are listed", () => {
    expect(pastImports(LINES, NOW)).toEqual([
      { batch: "b3", title: "From ChatGPT", detail: "Tue, Oct 13 · 3 facts", label: "3 facts brought in from ChatGPT on Tue, Oct 13.", count: 3 },
      { batch: "b2", title: "From a file", detail: "Sat, Oct 10 · 1 fact", label: "1 fact brought in from a file on Sat, Oct 10.", count: 1 },
      { batch: "b1", title: "Brought in", detail: "Thu, Sep 3 · 1 fact", label: "1 fact brought in on Thu, Sep 3.", count: 1 },
    ]);
  });

  it("counts a fact corrected since with its import, and no fact that was never brought in", () => {
    expect(pastImports(LINES, NOW)[0]?.count).toBe(3);
    expect(
      pastImports(
        LINES.filter((line) => line.batch === undefined),
        NOW,
      ),
    ).toEqual([]);
  });

  it("says what older facts not being loaded means for the list", () => {
    expect(words.pastImportsNote({ more: true })).toBe("Older facts aren’t loaded yet, so an earlier import may be missing here, or count short.");
    expect(words.pastImportsNote({ more: false })).toBeUndefined();
  });
});

describe("taking an import out again", () => {
  const page = (state: NotedState = ready(), batch = "b3") => removeImportView(state, batch, NAME, NOW);

  it("says how many facts, where and when they came from, what forgetting them does, that there is no put-back, and takes a hold for that number", () => {
    expect(page()).toEqual({
      title: "Remove an import",
      lead: "Sylo will forget the 3 facts brought in from ChatGPT on Tue, Oct 13.",
      body: [
        "Their words leave Sylo at once.",
        "They leave the stored history kept apart from Sylo as soon as Sylo reaches it, and aren’t sent there again.",
        "Backups can hold a copy for a limited time.",
        "1 of them you have corrected since. It goes too.",
        "There’s no put-back for this. Export your facts first if you want a copy.",
      ],
      hold: {
        label: "Hold to remove 3 facts",
        action: "Forget the 3 facts of this import",
        hint: "Hold until it fills. There is no put-back.",
        batch: "b3",
        count: 3,
        newest: LINES[0],
      },
      keep: "Keep them",
      busy: false,
      settled: false,
      offersExport: true,
    });
  });

  it("names the one fact, and an import this app has no name for", () => {
    expect(page(ready(), "b2")).toMatchObject({
      lead: "Sylo will forget the 1 fact brought in from a file on Sat, Oct 10.",
      body: [
        "Its words leave Sylo at once.",
        "They leave the stored history kept apart from Sylo as soon as Sylo reaches it, and aren’t sent there again.",
        "Backups can hold a copy for a limited time.",
        "There’s no put-back for this. Export your facts first if you want a copy.",
      ],
      hold: { label: "Hold to remove 1 fact", action: "Forget the 1 fact of this import", count: 1, newest: LINES[4] },
      keep: "Keep it",
    });
    expect(page(ready(), "b1").lead).toBe("Sylo will forget the 1 fact brought in on Thu, Sep 3.");
    const corrected = LINES.map((line) => (line.batch === "b3" ? { ...line, by: "you" as const } : line));
    expect(page(ready(corrected)).body[3]).toBe("3 of them you have corrected since. They go too.");
    expect(page(ready([{ ...(LINES[4] as NotedLine), by: "you" }]), "b2").body[3]).toBe("You have corrected it since. It goes too.");
  });

  it("the hold names the facts of that import alone, by the newest of them as listed", () => {
    const hold = page().hold;
    expect(hold?.count).toBe(LINES.filter((line) => line.batch === "b3").length);
    expect(hold?.newest.batch).toBe("b3");
    expect(page(ready(), "b2").hold?.newest.id).toBe("5");
  });

  it("offers no hold until every fact is read and the list is current", () => {
    expect(page(ready(LINES, true))).toMatchObject({ lead: "Older facts haven’t been read yet.", busy: false });
    expect(page({ ...ready(LINES, true), readingAll: true, total: 240 })).toMatchObject({
      lead: `Reading every fact first, so this page can say how many there are… ${LINES.length} of 240 so far.`,
      busy: true,
    });
    expect(page({ status: "checking", lines: LINES, more: false })).toMatchObject({ lead: "Checking Sylo’s facts…", busy: true });
    expect(page({ status: "offline", lines: LINES, more: false })).toMatchObject({
      lead: "This device isn’t connected to Sylo, so its facts can’t be read right now. They show here once it is.",
      body: ["Nothing can be removed from here until they can."],
    });
    for (const state of [ready(LINES, true), { ...ready(LINES, true), readingAll: true }, { status: "checking", lines: LINES, more: false }] as NotedState[]) {
      expect(page(state).hold).toBeUndefined();
      expect(page(state).offersExport).toBe(false);
    }
    for (const status of ["loading", "unreachable", "unavailable", "offline", "locked", "busy"] as const) {
      expect(page({ status, lines: LINES, more: false }).hold, status).toBeUndefined();
    }
  });

  it("offers no hold for an import with no fact listed, or one still coming in", () => {
    expect(page(ready(), "nothing-of-this")).toMatchObject({
      lead: "No fact of this import is listed.",
      body: ["There is nothing here to remove."],
      keep: "Back",
    });
    expect(page(ready(), "nothing-of-this").hold).toBeUndefined();
    for (const kind of ["sending", "paused"] as const) {
      const going = page({ ...ready(), importing: run({ kind, why: "busy" } as never) });
      expect(going).toMatchObject({ lead: "This import is still coming in.", body: ["Let it finish, or stop it, before removing it."] });
      expect(going.hold).toBeUndefined();
    }
    // one that has ended can be removed
    expect(page({ ...ready(), importing: run({ kind: "done", came: 3, answered: 3 }) }).hold).toBeDefined();
  });

  it("says removing until your Sylo answers, then the number your Sylo says went", () => {
    expect(page({ ...ready(), removingImport: { batch: "b3", kind: "removing", count: 3 } })).toMatchObject({
      lead: "Removing 3 facts…",
      busy: true,
      settled: false,
    });
    expect(page({ ...ready(), removingImport: { batch: "b3", kind: "removing", count: 1, held: "slow" } }).lead).toBe("Still waiting for Sylo to answer…");
    const gone = ready(LINES.filter((line) => line.batch !== "b3"));
    expect(page({ ...gone, removingImport: { batch: "b3", kind: "done", count: 3 } })).toMatchObject({
      lead: "Sylo forgot 3 facts.",
      body: [],
      keep: "Done",
      settled: true,
    });
    expect(page({ ...gone, removingImport: { batch: "b3", kind: "done", count: 1 } }).lead).toBe("Sylo forgot 1 fact.");
    expect(page({ ...gone, removingImport: { batch: "b3", kind: "done", count: 0 } }).lead).toBe("Sylo had no fact of this import left to forget.");
    // a removal's outcome is said on its own import's page alone
    expect(page({ ...ready(), removingImport: { batch: "b2", kind: "done", count: 1 } }).hold).toBeDefined();
  });

  it("says why nothing was removed, and what is still listed", () => {
    const failed = (why: NotedWhy) => page({ ...ready(), removingImport: { batch: "b3", kind: "failed", why } });
    expect(failed("changed")).toMatchObject({
      lead: "Couldn’t remove this import.",
      body: ["Your facts changed while this was open, so nothing was removed.", "3 facts of it are still listed."],
      settled: true,
    });
    expect(failed("offline").body[0]).toBe("This device isn’t connected, so nothing was removed.");
    expect(failed("busy").body[0]).toBe("Sylo is busy just now, so nothing was removed.");
    expect(failed("locked").body[0]).toBe("Sylo is sealed, so nothing was removed.");
    expect(failed("reread").body[0]).toBe("Your facts were read again from Sylo, so nothing was removed.");
    expect(failed("unknown").body[0]).toBe("Couldn’t confirm it. What is still listed wasn’t removed.");
    expect(failed("refused").body[0]).toBe("Sylo didn’t remove them.");
    expect(failed("changed").hold).toBeUndefined();
  });
});

describe("what the words claim", () => {
  /** Every sentence the import screen and the page that removes an import can show, in every state. */
  function everything(): string {
    const whys = ["offline", "locked", "busy", "changed", "gone", "full", "reread", "unknown", "refused"] as const;
    const statuses = ["loading", "checking", "loadingMore", "ready", "unreachable", "unavailable", "offline", "locked", "busy"] as const;
    const read = { over: 5, split: 2, skipped: 3, own: "markdown" as const };
    const said: unknown[] = [];
    for (const status of statuses) {
      const state: NotedState = { status, lines: LINES, more: false };
      said.push(words.importPageView(state, NAME), words.removeImportView(state, "b3", NAME, NOW), words.pastImportsNote({ more: true }));
      for (const pages of [true, false]) {
        said.push(
          words.importRunView(run({ kind: "sending", held: "offline", answered: 50, lines: 180 }), state, NAME, { removes: true, pages }),
          words.importRunView(run({ kind: "done", lines: 9, answered: 9, came: 4, same: 3, leftOut: 2, read }), state, NAME, { removes: true, pages }),
          words.importRunView(run({ kind: "done", lines: 9, answered: 9, came: 4, moved: true }), state, NAME, { removes: true, pages }),
        );
      }
    }
    for (const why of whys) {
      said.push(
        words.importRunView(run({ kind: "paused", why, read } as never), ready(), NAME, { removes: true }),
        words.importRunView(run({ kind: "done", why, rest: 4, read } as never), ready(), NAME, { removes: true }),
        words.removeImportView({ ...ready(), removingImport: { batch: "b3", kind: "failed", why } }, "b3", NAME, NOW),
      );
    }
    for (const problem of ["no_paste", "nothing", "other_data", "file_too_big", "file_not_text", "file_unreadable", "not_sent"] as const)
      said.push(words.bringProblemWords(problem));
    said.push(
      words.pastImports(LINES, NOW),
      words.removeImportView({ ...ready(), removingImport: { batch: "b3", kind: "done", count: 3 } }, "b3", NAME, NOW),
      words.removeImportView({ ...ready(), removingImport: { batch: "b3", kind: "removing", count: 3 } }, "b3", NAME, NOW),
    );
    return JSON.stringify(said);
  }

  it("says of forgetting an import only what is said of forgetting anything: backups once, on the page that asks, and no more", () => {
    const page = JSON.stringify(words.removeImportView(ready(), "b3", NAME, NOW));
    expect(page.match(/backup/gi)).toHaveLength(1);
    expect(page).toContain("Backups can hold a copy for a limited time.");
    expect(page).toContain("There’s no put-back for this.");
    const all = everything();
    expect(all).not.toMatch(/everywhere/i);
    expect(all).not.toMatch(/from (?:the |your |every |all )?backups?/i);
    expect(all).not.toMatch(/permanent|for good|forever|irreversibl|irrevocabl|erased|wiped|destroyed|deleted/i);
    expect(all).not.toMatch(/can(?:’|')?t (?:come|be brought) back|cannot (?:come|be brought) back|no way back|can(?:’|')?t be (?:undone|recovered|restored)/i);
    expect(all).not.toMatch(/nothing (?:is left|remains|of it)|no trace|every trace|completely|entirely|all copies/i);
    expect(all).not.toMatch(/never (?:saw|had|received|sees|gets)|the model|AI model/i);
    expect(all).not.toMatch(/Unlock Log/i);
    // an import's removal offers no way back, and nothing calls it an undo
    expect(all).not.toMatch(/\bundo\b|put (?:it|them) back|ten minutes/i);
  });

  it("asks for no review and no confirmation of the lines, anywhere", () => {
    const all = everything();
    expect(all).not.toMatch(
      /review|confirm (?:the|these|each)|choose which|pick (?:the|which)|select (?:the|which)|tap a line|leave (?:one|some|any) out|add \d+ to/i,
    );
    expect(all).not.toMatch(/\bAdd \d+/);
  });

  it("says nothing of the other app but what was pasted here: not what it keeps, not where its words came from", () => {
    const all = everything();
    expect(all).not.toMatch(/ChatGPT (?:knows|remembers|keeps|saved|said)|your (?:ChatGPT|Claude|Gemini) (?:account|memory|memories|history)/i);
    expect(all).not.toMatch(/(?:its|their) (?:servers?|memory|saved memories)|was (?:read|taken|fetched|pulled) from/i);
    // and nothing here names a part of this app that isn't built: asking in Chat to change a note
    expect(all).not.toMatch(/in Chat|ask Sylo|tell Sylo/i);
  });

  it("never claims a line came in before your Sylo said so: an import on its way says so, with no count of facts", () => {
    const sending = JSON.stringify(
      words.importRunView(run({ kind: "sending", lines: 180, answered: 100, came: 92, same: 8 }), ready(), NAME, { removes: true }),
    );
    expect(sending).not.toMatch(/brought in|came in\b(?! stays)|notes?\b/i);
    const paused = words.importRunView(run({ kind: "paused", why: "offline", lines: 180 } as never), ready(), NAME, { removes: true });
    expect(paused.body[1]).toBe("Nothing has come in yet.");
  });

  it("uses no word the app keeps out of its copy", () => {
    expect(everything()).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?|tasks?)\b/i);
  });
});
