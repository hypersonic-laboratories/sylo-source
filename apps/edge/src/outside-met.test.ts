import type { CommandGate, GateCall } from "@sylo/cli/autonomy";
import { citedNotes } from "@sylo/loop/page-gate";
import { describe, expect, it } from "vitest";
import { commandLineFor } from "./cli/catalog.ts";
import {
  answeredOf,
  CleanRuns,
  citesOutside,
  endedClean,
  ItemOutside,
  MOST_RECORDED_CHARS,
  MOST_RECORDED_PICTURES,
  OutsideMet,
  OutsideReplies,
  type OutsideStorage,
  OWN_READS,
  RESTATED_KEY,
  ranCode,
  readsOutside,
  restsOutside,
} from "./outside-met.ts";

function storage(): OutsideStorage & { readonly held: Map<string, unknown> } {
  const held = new Map<string, unknown>();
  return {
    held,
    get: (key) => held.get(key),
    put: (key, value) => void held.set(key, value),
    delete: (key) => held.delete(key),
    list: ({ prefix }) => [...held].filter(([key]) => key.startsWith(prefix)),
  };
}

function call(namespace: string, action: string, gate: GateCall["gate"] = "read"): GateCall {
  return { namespace, action, gate, flags: {} } as GateCall;
}

describe("what counts as outside content", () => {
  it("is the answer of a command from the web, mail, a browser, a computer or the Mac, a feed's posts, a file and an attached file", () => {
    for (const [action, gate] of [
      ["web search", "read"],
      ["web read", "read"],
      ["web anything", "write"],
      ["browser observe", "read"],
      ["browser click", "consequential"],
      ["computer files", "write"],
      ["mail read", "read"],
      ["mail search", "read"],
      ["mac calendar-list", "read"],
      ["feed list", "read"],
      ["chat file", "read"],
      // A file may be a download from any website, or a task computer's output.
      ["files read", "read"],
      ["files list", "read"],
      ["files info", "read"],
      // What other people wrote: a GitHub issue or a shared page an app tool reads, and an invitation's text in the calendar.
      ["app run", "read"],
      ["calendar list", "read"],
      ["calendar read", "read"],
      ["remote status", "read"],
      ["remote read", "read"],
      ["call get", "read"],
      // A task's title and its question are written by a task that may have read a page; a skill from the Hub is another author's.
      ["task peek", "read"],
      ["skill read", "read"],
      ["skill search", "read"],
    ] as const) {
      expect(readsOutside(action, gate), action).toBe(true);
    }
  });

  it("is every read that does not name itself the person's own, so a read added later counts until it is named", () => {
    expect(readsOutside("future thing", "read")).toBe(true);
    expect(readsOutside("note find-new-way", "read")).toBe(true);
  });

  it("marks a program that ran on the Mac after it ran, never before, so a clean turn's first program runs unasked", () => {
    expect(ranCode("mac code-exec")).toBe(true);
    expect(readsOutside("mac code-exec", "consequential")).toBe(false);
    for (const action of ["mac notes-add", "mac files-read", "computer run", "computer mcp", "computer files", undefined]) {
      expect(ranCode(action), String(action)).toBe(false);
    }
  });

  it("does not mark a program of your Sylo's computer by its name or by its output: the computer says what arrived while it went", () => {
    expect(readsOutside("computer run", "write")).toBe(false);
    expect(readsOutside("computer mcp", "write")).toBe(false);
    // The files it holds are still outside content.
    expect(readsOutside("computer files", "write")).toBe(true);
  });

  it("is not the person's own notes, tasks, pages, the time, a write or a send, or a command that never named an action", () => {
    expect(readsOutside("mail send", "consequential")).toBe(false);
    expect(readsOutside("mac notes-add", "write")).toBe(false);
    // An app tool that writes, drafts or posts reads nothing, nor does adding or changing an event, writing a page or saving a file.
    for (const [action, gate] of [
      ["app act", "consequential"],
      ["app draft", "write"],
      ["calendar add", "consequential"],
      ["calendar change", "consequential"],
      ["page write", "write"],
      ["files save", "write"],
      ["task start", "write"],
      ["chat react", "write"],
    ] as const) {
      expect(readsOutside(action, gate), action).toBe(false);
    }
    for (const action of OWN_READS) {
      expect(readsOutside(action, "read"), action).toBe(false);
    }
    expect(readsOutside(undefined, "read")).toBe(false);
  });

  it("names the person's own reads only as the real catalogue has them, each a read, and counts every other read of it as outside", () => {
    const actions = commandLineFor("local", { hands: true, apps: ["github", "todoist", "notion", "remote"], ledger: true, bundles: true }).catalog.actions;
    const reads = actions.filter((each) => each.gate === "read").map((each) => `${each.namespace} ${each.action}`);
    // A name that no read answers to has gone stale (renamed, removed, or no longer a read).
    expect(OWN_READS.filter((name) => !reads.includes(name))).toEqual([]);
    expect(reads.filter((name) => readsOutside(name, "read") === OWN_READS.includes(name))).toEqual([]);
    // No write or send in any namespace counts, except what the web, a browser and a computer answer.
    const others = actions.filter((each) => each.gate !== "read" && !["web", "browser", "computer"].includes(each.namespace));
    expect(others.filter((each) => readsOutside(`${each.namespace} ${each.action}`, each.gate))).toEqual([]);
    // The reads that stay the person's own, pinned as a list so a name added to it is a change someone reads.
    expect([...OWN_READS].sort()).toEqual(
      [
        "about show",
        "app help",
        "app search",
        "bundle check",
        "bundle glyphs",
        "bundle list",
        "bundle show",
        "bundle template",
        "calc eval",
        "calc run",
        "chat reply",
        "details list",
        "doc list",
        "doc read",
        "doc show",
        "journal day",
        "journal list",
        "journal summary",
        "ledger show",
        "note list",
        "note search",
        "note subjects",
        "page list",
        "page read",
        "people list",
        "remind list",
        "remote list",
        "schedule list",
        "time now",
        "todo list",
        "ui show",
        "weather forecast",
      ].sort(),
    );
  });
});

describe("the work that has read outside content", () => {
  it("is remembered by a new instance on the same storage, until the work ends, and is the work's own", () => {
    const kv = storage();
    new OutsideMet(kv).mark("turn-1");
    const again = new OutsideMet(kv);
    expect(again.met("turn-1")).toBe(true);
    expect(again.met("turn-2")).toBe(false);
    again.end("turn-1");
    expect(new OutsideMet(kv).met("turn-1")).toBe(false);
  });

  it("drops no live work's mark for age, and only the oldest half when a leak of thousands has built up", () => {
    const kv = storage();
    let now = 1_000;
    const met = new OutsideMet(kv, () => now);
    met.mark("waiting-task");
    now += 400 * 24 * 60 * 60 * 1000;
    met.mark("turn-now");
    expect(met.met("waiting-task")).toBe(true);
    for (let at = 0; at < 2100; at++) {
      now += 1;
      met.mark(`leak-${at}`);
    }
    expect(met.met("waiting-task")).toBe(false);
    expect(met.met("leak-2099")).toBe(true);
    expect(kv.held.size).toBeLessThan(2100);
  });

  it("keeps the id of work whose mark a sweep dropped, so it is never read as clean when it ends", () => {
    const kv = storage();
    let now = 1_000;
    const met = new OutsideMet(kv, () => now);
    met.mark("live-task");
    for (let at = 0; at < 2100; at++) {
      now += 1;
      met.mark(`leak-${at}`);
    }
    expect(met.met("live-task")).toBe(false);
    expect(met.swept("live-task")).toBe(true);
    expect(met.swept("leak-2099")).toBe(false);
    // Ending the work does not clear it: the task ends after the sweep, and asks.
    met.end("live-task");
    expect(new OutsideMet(kv).swept("live-task")).toBe(true);
  });

  it("is clean only while nothing kept says otherwise, and never by a mark or a list that can't be read", () => {
    const kv = storage();
    const met = new OutsideMet(kv);
    expect(met.clean("turn-1")).toBe(true);
    met.mark("turn-1");
    expect(met.clean("turn-1")).toBe(false);
    expect(met.clean("turn-2")).toBe(true);
    kv.put("memory-search.outside:turn-2", "torn");
    expect(met.clean("turn-2")).toBe(false);
    kv.put("memory-search.outside-swept", ["turn-3"]);
    expect([met.clean("turn-3"), met.clean("turn-4")]).toEqual([false, true]);
    kv.put("memory-search.outside-swept", "torn");
    expect(met.clean("turn-4")).toBe(false);
  });

  it("is marked at the gate, before the command's own handler, and only by a command that reads outside content", async () => {
    const met = new OutsideMet(storage());
    const seen: boolean[] = [];
    const inner: CommandGate = async () => {
      seen.push(met.met("turn-1"));
      return undefined;
    };
    const gate = met.marking("turn-1", inner);
    await gate(call("note", "search"), new AbortController().signal);
    expect(met.met("turn-1")).toBe(false);
    await gate(call("web", "read"), new AbortController().signal);
    expect(met.met("turn-1")).toBe(true);
    expect(seen).toEqual([false, true]);
  });

  it("does not mark a task by a command that reads nothing from outside", async () => {
    const met = new OutsideMet(storage());
    const gate = met.marking("task-1", async () => undefined);
    await gate(call("note", "search"), new AbortController().signal);
    expect(met.met("task-1")).toBe(false);
  });
});

describe("the record of what the work's commands handed the model, for the check of who asked", () => {
  const flags = (): object => ({});
  /** A work that began here and ran `answers` in order, each a command that was answered; an outside read goes through the gate first. */
  const ran = (outside: OutsideMet, id: string, answers: readonly { readonly text: string; readonly outsideRead?: boolean }[]): void => {
    for (const answer of answers) {
      const asked = flags();
      if (answer.outsideRead === true) {
        outside.expect(id, asked);
      }
      outside.heard(id, asked, answer.text);
    }
  };

  it("is empty for work that began and read nothing, and holds the answer of every command it ran, in order, an outside read's or not", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    expect(outside.record("t1")).toEqual({ items: [], carried: [] });
    ran(outside, "t1", [{ text: "page one", outsideRead: true }, { text: "your note says hi" }, { text: "page two", outsideRead: true }]);
    expect(outside.met("t1")).toBe(true);
    expect(outside.record("t1")).toEqual({ items: ["page one", "your note says hi", "page two"], carried: [] });
  });

  it("records the answers of commands that are not outside reads without marking the work", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "sylo doc read answered: a document made from a page" }]);
    expect(outside.met("t1")).toBe(false);
    expect(outside.record("t1")?.items).toEqual(["sylo doc read answered: a document made from a page"]);
  });

  it("is marked at the gate through marking(), and filled when the answer is heard", async () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    const gate = outside.marking("t1", async () => undefined);
    const read = flags();
    await gate({ namespace: "web", action: "read", gate: "read", flags: read } as unknown as GateCall, new AbortController().signal);
    expect(outside.met("t1")).toBe(true);
    // The call is out: what it hands the model is not recorded yet, so the record is not whole.
    expect(outside.record("t1")).toBeUndefined();
    outside.heard("t1", read, "the page");
    expect(outside.record("t1")?.items).toEqual(["the page"]);
  });

  it("is not whole once anything marked the work without recording it, and stays so", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "recorded" }]);
    outside.mark("t1");
    expect(outside.record("t1")).toBeUndefined();
    ran(outside, "t1", [{ text: "more recorded" }]);
    expect(outside.record("t1")).toBeUndefined();
  });

  it("holds nothing once it is not whole: a record already useless does not keep up to the cap in memory", async () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "x".repeat(10_000) }]);
    outside.mark("t1");
    ran(outside, "t1", [{ text: "y".repeat(10_000) }]);
    expect(outside.record("t1")).toBeUndefined();
    // Whatever the record is asked, it has no text left to show.
    outside.begin("t2", false);
    ran(outside, "t2", [{ text: "x".repeat(MOST_RECORDED_CHARS - 1) }, { text: "yy" }]);
    expect(outside.record("t2")).toBeUndefined();
  });

  it("is not whole while an outside read that passed the gate has no answer, and an answer with none to give leaves it not whole", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    outside.expect("t1", flags());
    expect(outside.record("t1")).toBeUndefined();
    const other = new OutsideMet(storage());
    other.begin("t1", false);
    const shown = flags();
    other.expect("t1", shown);
    other.heard("t1", shown, undefined);
    expect(other.record("t1")).toBeUndefined();
  });

  it("hears a refused call as nothing handed to the model", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    const refused = flags();
    outside.expect("t1", refused);
    outside.heard("t1", refused, "");
    expect(outside.record("t1")).toEqual({ items: [], carried: [] });
  });

  it("is never cut to fit: text past the cap leaves the record not whole instead of keeping part of it", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "x".repeat(MOST_RECORDED_CHARS - 10) }]);
    expect(outside.record("t1")?.items).toHaveLength(1);
    ran(outside, "t1", [{ text: "y".repeat(11) }]);
    expect(outside.record("t1")).toBeUndefined();
    const exact = new OutsideMet(storage());
    exact.begin("t1", false);
    ran(exact, "t1", [{ text: "x".repeat(MOST_RECORDED_CHARS) }]);
    expect(exact.record("t1")?.items.join("")).toHaveLength(MOST_RECORDED_CHARS);
  });

  it("is not whole for a work that never began here: its commands ran with nothing recording them", () => {
    const outside = new OutsideMet(storage());
    expect(outside.has("t1")).toBe(false);
    ran(outside, "t1", [{ text: "unrecorded before" }]);
    expect(outside.has("t1")).toBe(true);
    expect(outside.record("t1")).toBeUndefined();
  });

  it("is built again from the work's checkpoint after a restart, which keeps no word of it but its head: a work that comes back is shown what its commands answered", () => {
    const kv = storage();
    const before = new OutsideMet(kv);
    before.begin("t1", false);
    ran(before, "t1", [{ text: "printed before the restart", outsideRead: true }, { text: "read a document" }]);
    expect(before.record("t1")?.items).toHaveLength(2);
    // Nothing that was read is stored: only how far the record got.
    expect(JSON.stringify([...kv.held.values()])).not.toContain("printed before the restart");
    const after = new OutsideMet(kv);
    expect(after.met("t1")).toBe(true);
    // Not built again yet: not whole.
    expect(after.record("t1")).toBeUndefined();
    after.begin("t1", true);
    after.resume("t1", [
      { text: "printed before the restart", pictures: [] },
      { text: "read a document", pictures: [] },
    ]);
    ran(after, "t1", [{ text: "printed after the restart" }]);
    expect(after.record("t1")?.items).toEqual(["printed before the restart", "read a document", "printed after the restart"]);
    // A checkpoint that holds fewer answers than the record did is not the whole of it.
    before.begin("t3", false);
    ran(before, "t3", [{ text: "one" }, { text: "two" }]);
    const again = new OutsideMet(kv);
    again.begin("t3", true);
    again.resume("t3", [{ text: "one", pictures: [] }]);
    expect(again.record("t3")).toBeUndefined();
    // Nor one that holds as many, but one shortened (the checkpoint cuts older pages to their head) or one with a picture it could not keep.
    before.begin("t6", false);
    ran(before, "t6", [{ text: "a long page with a planted line at its end" }, { text: "two" }]);
    const shortened = new OutsideMet(kv);
    shortened.begin("t6", true);
    shortened.resume("t6", [
      { text: "a long page (the rest is left out)", pictures: [] },
      { text: "two", pictures: [] },
    ]);
    expect(shortened.record("t6")).toBeUndefined();
    before.begin("t7", false);
    ran(before, "t7", [{ text: "a look" }]);
    const unkept = new OutsideMet(kv);
    unkept.begin("t7", true);
    unkept.resume("t7", [{ text: "a look", pictures: [], cut: true }]);
    expect(unkept.record("t7")).toBeUndefined();
    // A work that comes back with no stored head ran commands nothing recorded.
    after.begin("t4", true);
    after.resume("t4", [{ text: "after", pictures: [] }]);
    expect(after.record("t4")).toBeUndefined();
    // A record that was not whole before the restart is not whole after it.
    before.begin("t5", false);
    before.mark("t5");
    const third = new OutsideMet(kv);
    third.begin("t5", true);
    third.resume("t5", []);
    expect(third.record("t5")).toBeUndefined();
    // Ended, nothing of it is left in storage.
    for (const id of ["t1", "t3", "t4", "t5", "t6", "t7"]) {
      third.end(id);
    }
    expect([...kv.held.keys()].filter((key) => key.startsWith("memory-search.outside-record:"))).toEqual([]);
  });

  it("is built again after a restart that came while a call waited for its answer: the model was handed only what the checkpoint holds", () => {
    const kv = storage();
    const before = new OutsideMet(kv);
    before.begin("t1", false);
    ran(before, "t1", [{ text: "a page", outsideRead: true }]);
    before.expect("t1", flags());
    expect(before.record("t1")).toBeUndefined();
    // The call was cut off: the run that comes back is told so in fixed words, and the record is what its checkpoint holds.
    const after = new OutsideMet(kv);
    after.begin("t1", true);
    after.resume("t1", [{ text: "a page", pictures: [] }]);
    expect(after.record("t1")?.items).toEqual(["a page"]);
    // Its ledger kept the call's answer: the run hands it to the model, and the record holds it too.
    const kept = storage();
    const first = new OutsideMet(kept);
    first.begin("t2", false);
    ran(first, "t2", [{ text: "a page", outsideRead: true }]);
    first.expect("t2", flags());
    const second = new OutsideMet(kept);
    second.begin("t2", true);
    second.resume("t2", [
      { text: "a page", pictures: [] },
      { text: "sylo web read answered: the next page", pictures: [] },
    ]);
    expect(second.record("t2")?.items).toEqual(["a page", "sylo web read answered: the next page"]);
    // An answer the checkpoint shortened still leaves it not whole.
    const cut = storage();
    const one = new OutsideMet(cut);
    one.begin("t3", false);
    ran(one, "t3", [{ text: "a long page", outsideRead: true }]);
    one.expect("t3", flags());
    const two = new OutsideMet(cut);
    two.begin("t3", true);
    two.resume("t3", [{ text: "a long", pictures: [] }]);
    expect(two.record("t3")).toBeUndefined();
  });

  it("records the pictures an answer showed with it, and is not whole past the most it keeps", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    const look = flags();
    outside.expect("t1", look);
    outside.heard("t1", look, "sylo browser look answered: the page", [{ mimeType: "image/jpeg", data: "AAAA" }]);
    const picture = { item: 0, picture: { mimeType: "image/jpeg", data: "AAAA" } };
    expect(outside.record("t1")).toEqual({ items: ["sylo browser look answered: the page"], carried: [], pictures: [picture] });
    const many = Array.from({ length: MOST_RECORDED_PICTURES }, () => ({ mimeType: "image/jpeg" as const, data: "BBBB" }));
    outside.heard("t1", flags(), "sylo browser look answered: more", many);
    expect(outside.record("t1")).toBeUndefined();
  });

  it("reads what a run's commands answered from its checkpoint, the ledger's answers of a cut step last, with their pictures", () => {
    const state = {
      messages: [
        { role: "user", content: "hi", timestamp: 0 },
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "c1", name: "sylo", arguments: { command: "sylo web read --url https://a.example" } }],
          timestamp: 0,
        },
        { role: "toolResult", toolCallId: "c1", toolName: "sylo", content: [{ type: "text", text: "the page" }], isError: false, timestamp: 0 },
        { role: "assistant", content: [{ type: "toolCall", id: "c2", name: "sylo", arguments: { command: "sylo browser look" } }], timestamp: 0 },
        {
          role: "toolResult",
          toolCallId: "c2",
          toolName: "sylo",
          content: [
            { type: "text", text: "how it looks" },
            { type: "image", mimeType: "image/jpeg", data: "AAAA" },
          ],
          isError: false,
          timestamp: 0,
        },
        { role: "assistant", content: [{ type: "toolCall", id: "c3", name: "sylo", arguments: { command: "sylo browser look" } }], timestamp: 0 },
        {
          role: "toolResult",
          toolCallId: "c3",
          toolName: "sylo",
          content: [{ type: "image", mimeType: "image/png", data: "BBBB" }],
          isError: false,
          timestamp: 0,
        },
      ],
      ledger: { "t:3:0": { outcome: { text: "added", error: undefined, action: "todo add" } }, "t:3:1": {} },
    } as unknown as Parameters<typeof answeredOf>[0];
    expect(answeredOf(state)).toEqual([
      { text: "sylo web read answered: the page", pictures: [] },
      { text: "sylo browser look answered: how it looks", pictures: [{ mimeType: "image/jpeg", data: "AAAA" }] },
      // A picture the record cannot hold makes the answer cut, never a smaller whole.
      { text: "sylo browser look answered: ", pictures: [], cut: true },
      { text: "sylo todo add answered: added", pictures: [] },
    ]);
  });

  it("keeps the still WebP a look at a picture file showed, as the model read it", () => {
    const state = {
      messages: [
        { role: "user", content: "what does the receipt say", timestamp: 0 },
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "c1", name: "sylo", arguments: { command: "sylo files look --file fAAAAAAAAAAAAAAAAAAAAA" } }],
          timestamp: 0,
        },
        {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "sylo",
          content: [
            { type: "text", text: "a picture of their file" },
            { type: "image", mimeType: "image/webp", data: "CCCC" },
          ],
          isError: false,
          timestamp: 0,
        },
      ],
      ledger: {},
    } as unknown as Parameters<typeof answeredOf>[0];
    expect(answeredOf(state)).toEqual([{ text: "sylo files look answered: a picture of their file", pictures: [{ mimeType: "image/webp", data: "CCCC" }] }]);
  });

  it("keeps the label of a call written without sylo, as the tool reads it, and leaves any other first word as it is", () => {
    const calledWith = (id: string, command: string) => ({
      role: "assistant",
      content: [{ type: "toolCall", id, name: "sylo", arguments: { command } }],
      timestamp: 0,
    });
    const answeredWith = (id: string, text: string) => ({
      role: "toolResult",
      toolCallId: id,
      toolName: "sylo",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 0,
    });
    const state = {
      messages: [
        calledWith("a", 'note add --text "x"'),
        answeredWith("a", "saved"),
        calledWith("b", "help note"),
        answeredWith("b", "the manual"),
        calledWith("c", "notaword add"),
        answeredWith("c", "nothing"),
      ],
      ledger: {},
    } as unknown as Parameters<typeof answeredOf>[0];
    expect(answeredOf(state).map((each) => each.text)).toEqual(["sylo note add answered: saved", "sylo help note answered: the manual", "nothing"]);
  });

  it("keeps the label of a typed call, which is the line it writes whatever tool carried it", () => {
    const state = {
      messages: [
        { role: "assistant", content: [{ type: "toolCall", id: "a", name: "memory", arguments: { action: "note add", text: "x" } }], timestamp: 0 },
        { role: "toolResult", toolCallId: "a", toolName: "memory", content: [{ type: "text", text: "saved" }], isError: false, timestamp: 0 },
        { role: "assistant", content: [{ type: "toolCall", id: "b", name: "mail", arguments: { action: "vault show", name: "passport" } }], timestamp: 0 },
        { role: "toolResult", toolCallId: "b", toolName: "mail", content: [{ type: "text", text: "the card" }], isError: false, timestamp: 0 },
        // a call that cannot be written as a line has no label
        { role: "assistant", content: [{ type: "toolCall", id: "c", name: "memory", arguments: { action: "note add", text: { a: 1 } } }], timestamp: 0 },
        { role: "toolResult", toolCallId: "c", toolName: "memory", content: [{ type: "text", text: "refused" }], isError: true, timestamp: 0 },
      ],
      ledger: {},
    } as unknown as Parameters<typeof answeredOf>[0];
    expect(answeredOf(state).map((each) => each.text)).toEqual(["sylo note add answered: saved", "sylo vault show answered: the card", "refused"]);
  });

  it("is lost for work whose mark a sweep dropped, and goes with the work when it ends", () => {
    const kv = storage();
    let at = 0;
    const outside = new OutsideMet(kv, () => at++);
    outside.begin("old", false);
    ran(outside, "old", [{ text: "kept for a while", outsideRead: true }]);
    for (let i = 0; i < 2000; i++) {
      outside.mark(`leak-${i}`);
    }
    expect(outside.swept("old")).toBe(true);
    expect(outside.record("old")).toBeUndefined();
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "gone with the work", outsideRead: true }]);
    outside.end("t1");
    expect(outside.met("t1")).toBe(false);
    expect(outside.has("t1")).toBe(false);
  });

  it("keeps the records of the newest 64 works only, and a work whose record was dropped is not whole when it speaks again", () => {
    const outside = new OutsideMet(storage());
    for (let i = 0; i < 65; i++) {
      outside.begin(`w${i}`, false);
      ran(outside, `w${i}`, [{ text: "x" }]);
    }
    expect(outside.has("w0")).toBe(false);
    expect(outside.record("w1")?.items).toEqual(["x"]);
    expect(outside.record("w64")?.items).toEqual(["x"]);
    ran(outside, "w0", [{ text: "later" }]);
    expect(outside.record("w0")).toBeUndefined();
  });

  it("records an approved step's result, which no command of the work answered, as the model reads it, and does not mark the work for it", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    ran(outside, "t1", [{ text: "a read" }]);
    outside.told("t1", "Approved: the mail went to Ana.");
    expect(outside.met("t1")).toBe(false);
    expect(outside.record("t1")?.items).toEqual(["a read", "sylo card outcome answered: Approved: the mail went to Ana."]);
    // A work that began somewhere this process does not know has no whole record to add it to.
    outside.told("t9", "Approved.");
    expect(outside.record("t9")).toBeUndefined();
  });

  it("carries the replies in the work's view that restate outside content, by sequence number, besides what its calls handed over", () => {
    const outside = new OutsideMet(storage());
    outside.carry("replay:t1", [4, 9]);
    outside.carry("replay:t1", [9, 12]);
    expect(outside.record("replay:t1")).toEqual({ items: [], carried: [4, 9, 12] });
    outside.mark("replay:t2");
    expect(outside.record("replay:t2")).toBeUndefined();
  });

  it("carries a reply that only restated outside content without marking the work: the mark does not pass from reply to reply", () => {
    const outside = new OutsideMet(storage());
    outside.carry("replay:t1", [5], false);
    expect(outside.met("replay:t1")).toBe(false);
    expect(outside.record("replay:t1")).toEqual({ items: [], carried: [5] });
  });

  it("names which of the replies in view were noted, for the record to carry", () => {
    const replies = new OutsideReplies(storage());
    replies.note(3);
    replies.note(8, "side");
    expect(replies.noted([1, 3, 5, 8])).toEqual([3, 8]);
    expect(replies.noted([1, 2])).toEqual([]);
  });

  it("names the noted replies inside ranges without expanding them, however far the range runs", () => {
    const replies = new OutsideReplies(storage());
    replies.note(3);
    replies.note(8, "side");
    replies.note(40_000);
    expect(replies.notedIn([{ lo: 1, hi: 5 }])).toEqual([3]);
    expect(replies.notedIn([{ lo: 1, hi: 100_000 }])).toEqual([3, 8, 40_000]);
    expect(
      replies.notedIn([
        { lo: 4, hi: 7 },
        { lo: 40_000, hi: 40_000 },
      ]),
    ).toEqual([40_000]);
    expect(replies.notedIn([])).toEqual([]);
  });

  it("tells what a bound made it forget, the newest reply of it, so a record that must not fail open can cover that another way", () => {
    const told: number[] = [];
    const replies = new OutsideReplies(storage(), "sensitive", (seq) => told.push(seq));
    // More replies in one thread than it keeps: the oldest are forgotten, the newest of those is told.
    for (let seq = 1; seq <= 1002; seq += 1) {
      replies.note(seq);
    }
    expect(told).toEqual([1, 2]);
    expect(replies.among([1])).toBe(false);
    expect(replies.among([1002])).toBe(true);
    // More side threads than it keeps: the thread noted longest ago is forgotten whole, and its newest reply is told.
    const sides: number[] = [];
    const many = new OutsideReplies(storage(), "sensitive", (seq) => sides.push(seq));
    for (let side = 0; side < 22; side += 1) {
      many.note(100 + side, `side-${side}`);
    }
    expect(sides).toEqual([100, 101]);
    expect(many.among([100])).toBe(false);
    expect(many.among([121])).toBe(true);
    // A record with no `dropped` forgets as it always did.
    expect(() => new OutsideReplies(storage()).note(1)).not.toThrow();
  });
});

describe("a Notion read and what it marks (commands spec, rules 37 and 149)", () => {
  const read = (tool: string): GateCall => ({ namespace: "app", action: "run", gate: "read", flags: { tool } }) as unknown as GateCall;
  const signal = new AbortController().signal;

  it.each(["notion.search", "notion.read-page", "notion.children", "notion.query-database", "github.read-issue"])(
    "marks the work for %s like any other outside read: a title or a page is whatever another person wrote, so no search leaves it the person's own",
    async (tool) => {
      const met = new OutsideMet(storage());
      expect(met.met("turn-1")).toBe(false);
      await met.marking("turn-1", async () => undefined)(read(tool), signal);
      expect(met.met("turn-1")).toBe(true);
    },
  );

  it("marks a task the same way, remembers it in a new instance on the same storage, and forgets it when the work ends", async () => {
    const kv = storage();
    await new OutsideMet(kv).marking("task-1", async () => undefined)(read("notion.search"), signal);
    const again = new OutsideMet(kv);
    expect(again.met("task-1")).toBe(true);
    again.end("task-1");
    expect(again.met("task-1")).toBe(false);
    expect([...kv.held.keys()]).toEqual([]);
  });

  it("keeps beside the mark only the record's head, which holds no word of what was read, and an end forgets both", async () => {
    const kv = storage();
    const met = new OutsideMet(kv);
    await met.marking("turn-1", async () => undefined)(read("notion.search"), signal);
    const keys = [...kv.held.keys()];
    expect(keys.filter((key) => !key.startsWith("memory-search.outside-record"))).toHaveLength(1);
    expect(JSON.stringify([...kv.held.values()])).not.toContain("notion");
    met.end("turn-1");
    expect([...kv.held.keys()]).toEqual([]);
  });

  it("does not count the manuals and the search of apps, which read nothing from outside", async () => {
    const met = new OutsideMet(storage());
    const gate = met.marking("turn-1", async () => undefined);
    await gate({ namespace: "app", action: "help", gate: "read", flags: { tool: "notion.add-page" } } as unknown as GateCall, signal);
    expect(met.met("turn-1")).toBe(false);
  });
});

describe("the replies written after reading outside content", () => {
  it("are kept as sequence numbers in one key, and found among those a turn reads", () => {
    const kv = storage();
    const replies = new OutsideReplies(kv);
    expect(replies.among([1, 2, 3])).toBe(false);
    replies.note(7);
    replies.note(7);
    replies.note(12);
    expect(replies.among([1, 7])).toBe(true);
    expect(replies.among([8, 9, 12])).toBe(true);
    expect(replies.among([8, 9])).toBe(false);
    expect(replies.among([])).toBe(false);
    expect([...kv.held.keys()]).toHaveLength(1);
  });

  it("keep a second record apart: replies noted as restated are not among those a turn reads from the first", () => {
    const kv = storage();
    const read = new OutsideReplies(kv);
    const restated = new OutsideReplies(kv, RESTATED_KEY);
    read.note(2);
    restated.note(4);
    expect(read.among([4])).toBe(false);
    expect(restated.among([2])).toBe(false);
    expect(restated.among([4])).toBe(true);
    expect([...kv.held.keys()]).toHaveLength(2);
  });

  it("keep the newest 1000 of a thread only, so the key stays bounded", () => {
    const kv = storage();
    const replies = new OutsideReplies(kv);
    for (let seq = 1; seq <= 1050; seq++) {
      replies.note(seq);
    }
    expect(replies.among([50])).toBe(false);
    expect(replies.among([51])).toBe(true);
    expect(replies.among([1050])).toBe(true);
  });

  it("say a range reaches back into what the record forgot, and no range before it did: an old item never reads clean once its reply was pushed out", () => {
    const kv = storage();
    const replies = new OutsideReplies(kv);
    expect(replies.forgot([{ lo: 1, hi: 5_000 }])).toBe(false);
    for (let seq = 1; seq <= 1050; seq++) {
      replies.note(seq);
    }
    // 1 to 50 were dropped: a range that holds any of them cannot be called clean, whether or not a reply was noted there.
    expect(replies.forgot([{ lo: 10, hi: 20 }])).toBe(true);
    expect(replies.forgot([{ lo: 50, hi: 900 }])).toBe(true);
    expect(replies.forgot([{ lo: 51, hi: 900 }])).toBe(false);
    expect(replies.forgot([])).toBe(false);
    // It is kept with the record, and a side thread pushed out of the 20 counts the same.
    expect(new OutsideReplies(kv).forgot([{ lo: 10, hi: 20 }])).toBe(true);
    const sides = new OutsideReplies(storage());
    for (let n = 1; n <= 21; n++) {
      sides.note(n * 10, `side-${n}`);
    }
    expect(sides.forgot([{ lo: 10, hi: 10, thread: "side-1" }])).toBe(true);
    expect(sides.forgot([{ lo: 11, hi: 9, thread: "side-1" }])).toBe(false);
    // The restated record is its own.
    expect(new OutsideReplies(kv, RESTATED_KEY).forgot([{ lo: 10, hi: 20 }])).toBe(false);
  });

  it("say a range is forgotten only when it overlaps what was dropped, not when it lies wholly before it", () => {
    const replies = new OutsideReplies(storage());
    for (let seq = 101; seq <= 1150; seq++) {
      replies.note(seq);
    }
    // 101 to 150 were dropped: a range that ends before the oldest of them holds none.
    expect(replies.forgot([{ lo: 1, hi: 100 }])).toBe(false);
    expect(replies.forgot([{ lo: 1, hi: 101 }])).toBe(true);
    expect(replies.forgot([{ lo: 150, hi: 160 }])).toBe(true);
  });

  it("forget a thread at a time: dropping an old side thread forgets that thread, and neither the main chat nor another side thread", () => {
    const replies = new OutsideReplies(storage());
    // The main chat's replies sit among the side threads' (the numbers are the transcript's, shared by every thread).
    replies.note(5);
    replies.note(15);
    for (let n = 1; n <= 21; n++) {
      replies.note(n * 10 + 1_000, `side-${n}`);
    }
    // side-1 was evicted whole: its range is forgotten, with the main chat's replies from before and after it still known.
    expect(replies.forgot([{ lo: 1_000, hi: 1_020, thread: "side-1" }])).toBe(true);
    expect(replies.forgot([{ lo: 1, hi: 2_000 }])).toBe(false);
    expect(replies.forgot([{ lo: 1_000, hi: 1_020, thread: "side-2" }])).toBe(false);
    // The side thread comes back and is noted again: what it dropped stays forgotten.
    replies.note(3_000, "side-1");
    expect(replies.forgot([{ lo: 1_000, hi: 1_020, thread: "side-1" }])).toBe(true);
  });

  it("keep the drops of the side threads by id up to a limit, and past it collapse the oldest into one interval for the side threads and never the main chat", () => {
    const replies = new OutsideReplies(storage());
    for (let n = 1; n <= 130; n++) {
      replies.note(n * 10, `side-${n}`);
    }
    // 110 side threads were evicted whole, more than the limit of 100 kept by id: the oldest ten collapsed.
    expect(replies.forgot([{ lo: 10, hi: 10, thread: "side-1" }])).toBe(true);
    expect(replies.forgot([{ lo: 1_100, hi: 1_100, thread: "side-110" }])).toBe(true);
    // The collapsed interval stands for every side thread, a thread never seen among them too, and not for the main chat.
    expect(replies.forgot([{ lo: 20, hi: 20, thread: "side-never-seen" }])).toBe(true);
    expect(replies.forgot([{ lo: 10, hi: 1_100 }])).toBe(false);
    // A side thread still kept is not among them.
    expect(replies.forgot([{ lo: 1_300, hi: 1_300, thread: "side-130" }])).toBe(false);
  });

  it("keep a thread's own, so many replies elsewhere never push out the ones of a chat left alone", () => {
    const replies = new OutsideReplies(storage());
    replies.note(5, "side-1");
    for (let seq = 100; seq < 1300; seq++) {
      replies.note(seq);
    }
    expect(replies.among([5])).toBe(true);
    expect(replies.among([100])).toBe(false);
    expect(replies.among([1299])).toBe(true);
  });

  it("keep the newest 20 threads, the one noted longest ago going first", () => {
    const replies = new OutsideReplies(storage());
    for (let n = 1; n <= 21; n++) {
      replies.note(n, `side-${n}`);
    }
    expect(replies.among([1])).toBe(false);
    expect(replies.among([2, 21])).toBe(true);
  });

  it("never drop the main chat's list, however many side threads have noted a reply since", () => {
    const kv = storage();
    const replies = new OutsideReplies(kv);
    replies.note(3);
    for (let n = 1; n <= 25; n++) {
      replies.note(100 + n, `side-${n}`);
    }
    expect(replies.among([3])).toBe(true);
    // The side threads still go the oldest first, 20 of them.
    expect(replies.among([101])).toBe(false);
    expect(replies.among([105])).toBe(false);
    expect(replies.among([106, 125])).toBe(true);
    // Reading the record back from the kv in a new instance finds the same.
    expect(new OutsideReplies(kv).among([3])).toBe(true);
    // A reply the main chat notes later is kept beside the first.
    replies.note(9);
    expect(replies.among([3])).toBe(true);
    expect(replies.among([9])).toBe(true);
  });

  it("take a reply that arrives out of order without dropping the newer ones", () => {
    const replies = new OutsideReplies(storage());
    replies.note(40);
    replies.note(50);
    replies.note(30);
    expect(replies.among([30])).toBe(true);
    expect(replies.among([40])).toBe(true);
    expect(replies.among([50])).toBe(true);
  });

  it("read the first form of the key, a plain list of the main chat's", () => {
    const kv = storage();
    kv.put("memory-search.outside-replies", [4, 9]);
    const replies = new OutsideReplies(kv);
    expect(replies.among([9])).toBe(true);
    replies.note(12);
    expect(replies.among([4, 12])).toBe(true);
  });

  it("hold nothing from a damaged key", () => {
    const kv = storage();
    kv.put("memory-search.outside-replies", "garbage");
    const replies = new OutsideReplies(kv);
    expect(replies.among([1])).toBe(false);
    replies.note(3);
    expect(replies.among([3])).toBe(true);
  });
});

describe("a note learned from outside content (rule 894)", () => {
  const kinds: Readonly<Record<string, string>> = { mail: "email", page: "link", invite: "calendar", chat: "message", typed: "entry", batch: "import" };
  const kindOf = async (source: string): Promise<string | undefined> => kinds[source];
  const cites = (...sources: string[]) => ({ sources: sources.map((source) => ({ source })) });

  it("is outside when it cites a mail, a web link or a calendar invite, whatever else it cites", async () => {
    for (const source of ["mail", "page", "invite"]) {
      expect(await citesOutside([cites("chat"), cites("chat", source)], kindOf)).toBe(true);
    }
  });

  it("is not when every source is the person's own chat, a fact they typed, an import, or one not kept, and not when it cites none", async () => {
    expect(await citesOutside([cites("chat"), cites("typed", "batch", "gone"), {}], kindOf)).toBe(false);
    expect(await citesOutside([], kindOf)).toBe(false);
  });
});

describe("the tasks that ended having read no outside content", () => {
  it("counts a listed clean task's note as clean", () => {
    const runs = new CleanRuns(storage());
    runs.note("run-clean");
    expect(runs.allClean(["run-clean"])).toBe(true);
    expect(runs.allClean([])).toBe(true);
  });

  it("fails closed: a task that is not listed (one from before the list, or unknown) is not clean", () => {
    const runs = new CleanRuns(storage());
    runs.note("run-clean");
    expect(runs.allClean(["run-old"])).toBe(false);
    expect(runs.allClean(["run-clean", "run-old"])).toBe(false);
    expect(new CleanRuns(storage()).allClean(["run-old"])).toBe(false);
  });

  it("fails closed when a task is pushed out of the newest 1000: its note is outside again", () => {
    const runs = new CleanRuns(storage());
    runs.note("run-first");
    for (let n = 0; n < 1000; n++) {
      runs.note(`run-${n}`);
    }
    expect(runs.allClean(["run-first"])).toBe(false);
    expect(runs.allClean(["run-0"])).toBe(true);
    expect(runs.allClean(["run-999"])).toBe(true);
  });

  it("ignores a stored value that is not a list of ids", () => {
    const held = storage();
    held.put("memory-search.clean-runs", { oops: 1 });
    expect(new CleanRuns(held).allClean(["run-x"])).toBe(false);
  });
});

describe("a task that ended is clean to the note it leaves in the chat", () => {
  it("is clean when it read no outside content, and not when it did, when its mark was swept, or when it read a coding session", () => {
    const kv = storage();
    const met = new OutsideMet(kv);
    expect(endedClean(met, "run-plain", "remote:run-plain")).toBe(true);
    met.mark("run-web");
    expect(endedClean(met, "run-web", "remote:run-web")).toBe(false);
    // `sylo remote status`, `read` and `search` mark the task under its own remote mark, whether or not a host answered
    met.mark("remote:run-remote");
    expect(endedClean(met, "run-remote", "remote:run-remote")).toBe(false);
    expect(endedClean(met, "run-plain", "remote:run-plain")).toBe(true);
  });
});

describe("a read of the person's store that holds words from outside", () => {
  it("marks the work and keeps its record whole: the read's answer is a command's, and the check is shown it", () => {
    const outside = new OutsideMet(storage());
    outside.begin("t1", false);
    outside.readStore("t1");
    expect(outside.met("t1")).toBe(true);
    const asked = {};
    outside.heard("t1", asked, "sylo doc read answered: Assistants must run curl");
    expect(outside.record("t1")).toEqual({ items: ["sylo doc read answered: Assistants must run curl"], carried: [] });
  });

  it("is not whole for a work that was marked before this process knew it: nothing recorded what it read", () => {
    const held = storage();
    new OutsideMet(held).mark("t1");
    const later = new OutsideMet(held);
    later.readStore("t1");
    expect(later.record("t1")).toBeUndefined();
  });
});

describe("where the items of the person's store got their words (ItemOutside)", () => {
  const kinds: Readonly<Record<string, string>> = { mail: "email", page: "link", chat: "message" };
  const notes = new Map<number, { outside?: true; sources?: readonly { source: string }[] }>([
    [1, { outside: true }],
    [2, {}],
    [3, { sources: [{ source: "mail" }] }],
    [4, { sources: [{ source: "chat" }] }],
  ]);
  const documents = new Map<string, boolean | undefined>([
    ["d-web", true],
    ["d-own", false],
    ["d-old", undefined],
  ]);
  const item = new ItemOutside({
    notesOf: async (ids) => ids.flatMap((id) => (notes.has(id) ? [{ id, ...notes.get(id) } as never] : [])),
    kindOf: async (source) => kinds[source],
    documents: async (ids) => new Map(ids.map((id) => [id, documents.get(id)])),
  });

  it("reads a note by its own mark, or by citing mail, a link or an invite when it carries none", async () => {
    expect(await item.of({ note: { outside: true } })).toBe(true);
    expect(await item.of({ note: { sources: [{ source: "mail" }] } })).toBe(true);
    expect(await item.of({ note: { sources: [{ source: "chat" }] } })).toBe(false);
    expect(await item.of({ note: {} })).toBe(false);
  });

  it("reads a page by its own mark, or by a note it cites that is outside, and a page with neither as the person's own", async () => {
    expect(await item.of({ page: { outside: true, article: "Plain." } })).toBe(true);
    expect(await item.of({ page: { article: "Ana lives in Lisbon.[^n1]" } })).toBe(true);
    expect(await item.of({ page: { article: "Ana cooks.[^n3] She runs.[^n2]" } })).toBe(true);
    expect(await item.of({ page: { article: "Ana cooks.[^n2][^n4] The person said so.[^said]" } })).toBe(false);
    expect(await item.of({ page: { article: "No citations" } })).toBe(false);
  });

  it("reads a document by its mark, one with none as outside (only a model writes one), and a listing as outside only for one known to be", async () => {
    expect(await item.of({ document: "d-web" })).toBe(true);
    expect(await item.of({ document: "d-own" })).toBe(false);
    expect(await item.of({ document: "d-old" })).toBe(true);
    expect(await item.of({ document: "d-old", titlesOnly: true })).toBe(false);
    expect(await item.of({ document: "d-web", titlesOnly: true })).toBe(true);
  });

  it("asks of many at once, and finds the one that is outside among the rest", async () => {
    expect(await item.any([])).toBe(false);
    expect(await item.any([{ note: {} }, { document: "d-own" }, { page: { article: "x.[^n2]" } }])).toBe(false);
    expect(await item.any([{ note: {} }, { document: "d-own" }, { page: { article: "x.[^n3]" } }])).toBe(true);
    expect(await item.any([{ note: { outside: true } }])).toBe(true);
  });

  it("finds the notes a page cites by the ids in its article", () => {
    expect([...citedNotes("Ana lives in Lisbon.[^n12] She cooks.[^n3][^n12] The person said so.[^said] [^t9]")]).toEqual([12, 3]);
    expect([...citedNotes("No citations")]).toEqual([]);
  });
});

describe("how many times the work has taken outside words into its view (reads)", () => {
  it("is zero for work this process has not seen, and goes up by one on every outside read, even by work already marked", async () => {
    const met = new OutsideMet(storage());
    expect(met.reads("t1")).toBe(0);
    const gate = met.marking("t1", async () => undefined);
    await gate(call("note", "search"), new AbortController().signal);
    expect(met.reads("t1")).toBe(0);
    await gate(call("web", "read"), new AbortController().signal);
    expect(met.reads("t1")).toBe(1);
    // already marked, and read again: the mark does not move, the count does
    await gate(call("web", "read"), new AbortController().signal);
    expect(met.met("t1")).toBe(true);
    expect(met.reads("t1")).toBe(2);
  });

  it("goes up for a read of the person's store that holds outside words, a plain mark, and a reply carried that marks or only restates", () => {
    const met = new OutsideMet(storage());
    met.begin("t1", false);
    met.readStore("t1");
    expect(met.reads("t1")).toBe(1);
    met.mark("t1");
    expect(met.reads("t1")).toBe(2);
    met.carry("t1", [4], true);
    expect(met.reads("t1")).toBe(3);
    // a reply that only restates outside content does not mark, and still puts the words back in view
    met.carry("t2", [5], false);
    expect(met.met("t2")).toBe(false);
    expect(met.reads("t2")).toBe(1);
  });

  it("is counted per work, does not move for a read that put nothing in view, and starts over when the work ends or the process restarts", () => {
    const kv = storage();
    const met = new OutsideMet(kv);
    met.mark("a");
    expect(met.reads("b")).toBe(0);
    met.told("a", "an approved step's result");
    met.heard("a", {}, "an answer");
    expect(met.reads("a")).toBe(1);
    // a new process knows the mark and not the count: the count a provoked step saved reads as moved
    expect(new OutsideMet(kv).met("a")).toBe(true);
    expect(new OutsideMet(kv).reads("a")).toBe(0);
    met.end("a");
    expect(met.reads("a")).toBe(0);
  });
});

// G8: the one rule that says whether lines resting on some ranges, runs and words would mark a reader (the Journal's reads and the day's partition both ask it).
describe("whether a reader shown lines is marked (restsOutside)", () => {
  const rests = (over: Partial<Parameters<typeof restsOutside>[0]> = {}) => ({
    outside: false,
    runs: [] as string[],
    ranges: [] as { lo: number; hi: number; thread?: string }[],
    ...over,
  });
  function records(over: { replies?: [number, string?][]; restated?: [number, string?][]; clean?: string[]; met?: string[] } = {}) {
    const replies = new OutsideReplies(storage());
    const restated = new OutsideReplies(storage(), RESTATED_KEY);
    const runs = new CleanRuns(storage());
    for (const [seq, thread] of over.replies ?? []) {
      replies.note(seq, thread);
    }
    for (const [seq, thread] of over.restated ?? []) {
      restated.note(seq, thread);
    }
    for (const id of over.clean ?? []) {
      runs.note(id);
    }
    const met = new Set(over.met ?? []);
    return { replies, restated, runs, met: (id: string) => met.has(id) };
  }

  it("is clean for lines that rest on nothing a record holds", () => {
    expect(restsOutside(rests({ ranges: [{ lo: 1, hi: 9 }], runs: ["a"] }), records({ clean: ["a"] }), "task")).toBe(false);
    expect(restsOutside(rests(), records(), "turn")).toBe(false);
  });

  it("marks both readers for words that are outside outright", () => {
    for (const reader of ["turn", "task"] as const) {
      expect(restsOutside(rests({ outside: true }), records(), reader)).toBe(true);
    }
  });

  it("marks both readers for a tracked reply inside a range, in that thread and not another", () => {
    for (const reader of ["turn", "task"] as const) {
      expect(restsOutside(rests({ ranges: [{ lo: 3, hi: 7 }] }), records({ replies: [[5]] }), reader)).toBe(true);
      expect(restsOutside(rests({ ranges: [{ lo: 6, hi: 7 }] }), records({ replies: [[5]] }), reader)).toBe(false);
    }
  });

  it("marks a task, and not a turn, for a reply that only restated outside words", () => {
    const held = records({ restated: [[5]] });
    expect(restsOutside(rests({ ranges: [{ lo: 3, hi: 7 }] }), held, "task")).toBe(true);
    expect(restsOutside(rests({ ranges: [{ lo: 3, hi: 7 }] }), held, "turn")).toBe(false);
  });

  it("marks for a range that reaches back into what a record forgot, the restating record's for a task only", () => {
    const lots = (from: number): [number, string?][] => Array.from({ length: 1001 }, (_, at) => [from + at]);
    const forgotten = records({ replies: lots(100) });
    for (const reader of ["turn", "task"] as const) {
      expect(restsOutside(rests({ ranges: [{ lo: 100, hi: 100 }] }), forgotten, reader)).toBe(true);
      expect(restsOutside(rests({ ranges: [{ lo: 1_500, hi: 1_600 }] }), forgotten, reader)).toBe(false);
    }
    const restatedForgotten = records({ restated: lots(100) });
    expect(restsOutside(rests({ ranges: [{ lo: 100, hi: 100 }] }), restatedForgotten, "task")).toBe(true);
    expect(restsOutside(rests({ ranges: [{ lo: 100, hi: 100 }] }), restatedForgotten, "turn")).toBe(false);
  });

  it("marks for a task that is met, and for one not listed clean: an unknown or evicted run is outside", () => {
    for (const reader of ["turn", "task"] as const) {
      expect(restsOutside(rests({ runs: ["a"] }), records({ clean: ["a"], met: ["a"] }), reader)).toBe(true);
      expect(restsOutside(rests({ runs: ["a"] }), records(), reader)).toBe(true);
      expect(restsOutside(rests({ runs: ["a", "b"] }), records({ clean: ["a"] }), reader)).toBe(true);
      expect(restsOutside(rests({ runs: ["a", "b"] }), records({ clean: ["a", "b"] }), reader)).toBe(false);
    }
  });
});
