// biome-ignore-all lint/security/noSecrets: made-up addresses and ids.
// The recorder of what a look routine's run read: what each read returned is what is recorded, from the stores and the handlers the run reads through, and
// nothing the model wrote or a command printed is ever its source.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { MemoryMatches, ReminderBook, ReminderLine, SyloContext, TodoBook } from "@sylo/cli/context";
import { FakeGmail } from "@sylo/cli/fake-gmail";
import { FakeGoogleCalendar } from "@sylo/cli/fake-google-calendar";
import { ManualsRead } from "@sylo/cli/run";
import { type FakeAccount, fakeConnectors, fakeContext, memoryNotes } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { describe, expect, test } from "vitest";
import { LOOK_NOT_CONNECTED, LookReads, OccurrenceReads, READS_MOST, SOURCE_CHARS } from "./look-reads.ts";
import { composeLook, EMPTY_RAISED, type Look, readLook } from "./routine-raised.ts";

const ME: FakeAccount = { id: "conn-me-00000000000001", label: "me@example.com", level: "act", subject: "sub-me" };
const CAL: FakeAccount = { id: "conn-gcal-0000000000001", label: "me@example.com", level: "act", subject: "sub-me", provider: "google-calendar" };
const NOW = Date.UTC(2026, 10, 5, 15, 0);
const MAIL_ID = "18c0000000000001";

/** A run's tools: the real catalogue and the real `sylo` tool over fakes, with the recorder round the context. */
function world(extra: Parameters<typeof fakeContext>[0] = {}, over: Partial<SyloContext> = {}, accounts: readonly FakeAccount[] = [ME]) {
  const reads = new LookReads();
  const gmail = new FakeGmail();
  gmail.add("sub-me", {
    id: MAIL_ID,
    threadId: "thr-77",
    from: "Telnyx <billing@telnyx.example.net>",
    to: "me@example.com",
    subject: "Final notice: number suspended Nov 12",
    date: NOW - 3_600_000,
    text: "Your balance is $0.80 and your number will be suspended on November 12 unless you top up.",
    messageId: "<m1@example.net>",
  });
  const calendar = new FakeGoogleCalendar();
  calendar.add(
    { subject: "sub-me", address: "me@example.com" },
    {
      id: "dentist0001",
      title: "Dentist",
      start: Date.UTC(2026, 10, 6, 15, 0),
      end: Date.UTC(2026, 10, 6, 15, 45),
      place: "Rua Augusta 1",
      note: "Bring the X-rays.",
    },
  );
  const api = (request: Parameters<typeof gmail.answer>[0]) =>
    request.url.includes("googleapis.com/calendar") ? calendar.answer(request) : gmail.answer(request);
  const base = fakeContext({ now: NOW, zone: "UTC", ...extra }).ctx;
  const ctx = reads.wrap({ ...base, ...over, connectors: fakeConnectors(accounts, api) });
  const line = syloCommandLine({ testActions: false });
  const manuals = new ManualsRead();
  return { reads, manuals, tool: (command: string) => executeTool(line, { command }, { manuals, ctx, signal: AbortSignal.timeout(30_000) }) };
}

describe("LookReads", () => {
  test("a mail search records each mail it returned with its sender, conversation and words; a read adds the whole text", async () => {
    const { reads, tool } = world();
    const found = await tool('sylo mail search --query "from:telnyx" --account me@example.com');
    expect(found.text).toContain(`Id ${MAIL_ID}`);
    expect(reads.get(MAIL_ID)).toMatchObject({ kind: "mail", from: "Telnyx <billing@telnyx.example.net>", thread: "thr-77" });
    const before = reads.get(MAIL_ID)?.text ?? "";
    expect(before).toContain("Final notice: number suspended Nov 12");
    await tool(`sylo mail read --id ${MAIL_ID} --account me@example.com`);
    const after = reads.get(MAIL_ID)?.text ?? "";
    expect(after).toContain("suspended on November 12 unless you top up");
    expect(after.length).toBeGreaterThanOrEqual(before.length);
    expect(reads.size).toBe(1);
  });

  test("a to-do the person's card was told for stays carded when the run reads the list too, whichever came first; a read alone is never carded", () => {
    const reads = new LookReads();
    reads.see({ kind: "todo", id: "t-1", text: "Buy stamps" });
    reads.see({ kind: "todo", id: "t-1", text: "Buy stamps", carded: true });
    expect(reads.get("t-1")?.carded).toBe(true);
    reads.see({ kind: "todo", id: "t-1", text: "Buy stamps" });
    expect(reads.get("t-1")?.carded).toBe(true);
    reads.see({ kind: "todo", id: "t-2", text: "Pay the dentist" });
    expect(reads.get("t-2")?.carded).toBeUndefined();
  });

  test("an id the run never read is not a source, whatever a command's text or the model's words say", async () => {
    const { reads, tool } = world();
    await tool('sylo mail search --query "from:telnyx" --account me@example.com');
    expect(reads.get("18c00000000000ff")).toBeUndefined();
    // a read that fails records nothing; a search that finds nothing records nothing
    await tool("sylo mail read --id 18c00000000000ff --account me@example.com");
    await tool('sylo mail search --query "from:nobody-here" --account me@example.com');
    expect(reads.size).toBe(1);
  });

  test("a calendar list and a read record the events with their title, time and place", async () => {
    const { reads, tool } = world({}, {}, [CAL]);
    const listed = await tool("sylo calendar list --from 2026-11-06 --days 1");
    expect(listed.text).toContain("dentist0001");
    expect(reads.get("dentist0001")).toMatchObject({ kind: "event" });
    expect(reads.get("dentist0001")?.text).toMatch(/^Dentist\. .*15:00/u);
    await tool("sylo calendar read --id dentist0001");
    expect(reads.get("dentist0001")?.text).toContain("Bring the X-rays.");
  });

  test("a calendar read records the organizer and the guests, so 'Standup with Sam' names someone the source holds; a listing records the title as the event's conversation", async () => {
    const calendar = new FakeGoogleCalendar();
    calendar.add(
      { subject: "sub-me", address: "me@example.com" },
      {
        id: "standup001",
        title: "Dr. Chen standup",
        start: Date.UTC(2026, 10, 6, 9, 30),
        end: Date.UTC(2026, 10, 6, 10, 0),
        guests: [{ address: "sam@example.org", name: "Sam Rivera" }],
      },
    );
    const reads = new LookReads();
    const base = fakeContext({ now: NOW, zone: "UTC" }).ctx;
    const ctx = reads.wrap({ ...base, connectors: fakeConnectors([CAL], (request) => calendar.answer(request)) });
    const tool = (command: string) =>
      executeTool(syloCommandLine({ testActions: false }), { command }, { manuals: new ManualsRead(), ctx, signal: AbortSignal.timeout(30_000) });
    await tool("sylo calendar list --from 2026-11-06 --days 1");
    expect(reads.get("standup001")?.thread).toBe("Dr. Chen standup");
    expect(reads.get("standup001")?.text).not.toContain("Sam");
    await tool("sylo calendar read --id standup001");
    expect(reads.get("standup001")?.text).toContain("Sam Rivera");
  });

  test("a conversation's id cited for a mail resolves to the newest mail of it the run read, whichever was read last", () => {
    const reads = new LookReads();
    reads.see({ kind: "mail", id: "a1", from: "A <a@b.example>", thread: "thr1", at: 200, text: "newest" });
    reads.see({ kind: "mail", id: "a0", from: "A <a@b.example>", thread: "thr1", at: 100, text: "older, read after" });
    reads.see({ kind: "mail", id: "b1", from: "B <b@c.example>", thread: "thr2", text: "no date" });
    expect(reads.get("thr1")?.id).toBe("a1");
    expect(reads.get("thr2")?.id).toBe("b1");
    expect(reads.get("a0")?.id).toBe("a0");
    expect(reads.get("thr9")).toBeUndefined();
    // a conversation with a mail from another sender in it answers to no id: anyone can send the subject a provider groups a conversation by
    reads.see({ kind: "mail", id: "s1", from: "Stranger <x@evil.example>", thread: "thr1", at: 300, text: "same subject" });
    expect(reads.get("thr1")).toBeUndefined();
    expect(reads.get("a1")?.id).toBe("a1");
    reads.see({ kind: "mail", id: "n1", thread: "thr3", text: "no readable sender" });
    expect(reads.get("thr3")).toBeUndefined();
    // a note or an event never answers to a conversation id
    reads.see({ kind: "event", id: "e1", thread: "thr1", text: "Event" });
    expect(reads.get("thr1")).toBeUndefined();
    expect(reads.all().map((each) => each.id)).toEqual(["a1", "a0", "b1", "s1", "n1", "e1"]);
  });

  test("a body of megabytes is cut before it is cleaned, so the work is bounded by the cut and not by the mail", () => {
    const reads = new LookReads();
    const started = performance.now();
    reads.see({ kind: "mail", id: "huge", text: `Subject\n${"word \n".repeat(4_000_000)}` });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(reads.get("huge")?.text.length).toBeLessThanOrEqual(SOURCE_CHARS);
  });

  test("a note list and a search record the notes by number, a sensitive one only where the store may read it, and the # of a note finds it", async () => {
    const kept = [
      { at: NOW - 86_400_000, text: "Pay the Homeaglow cleaner $40 on Friday" },
      { at: NOW - 3_600_000, text: "Blood pressure was 120 over 80", sensitive: true as const },
      { at: NOW - 60_000, text: "Dentist cleaning is on Thursday at 3 pm", topic: "Health" },
    ];
    const hidden = world({ notes: memoryNotes(kept) });
    await hidden.tool("sylo note list");
    expect(hidden.reads.get("1")).toMatchObject({ kind: "note", text: "Pay the Homeaglow cleaner $40 on Friday" });
    expect(hidden.reads.get("#3")?.text).toBe("Health: Dentist cleaning is on Thursday at 3 pm");
    expect(hidden.reads.get("2")).toBeUndefined();
    const open = world({ notes: memoryNotes(kept, { readsSensitive: true }) });
    await open.tool("sylo note list");
    expect(open.reads.get("2")?.text).toBe("Blood pressure was 120 over 80");
    expect(open.reads.get("2")?.sensitive).toBe(true);
    expect(open.reads.get("1")?.sensitive).toBeUndefined();
    const searched = world({ notes: memoryNotes(kept) });
    await searched.tool("sylo note search --query dentist");
    expect(searched.reads.get("3")).toBeDefined();
    expect(searched.reads.get("1")).toBeUndefined();
  });

  test("a search by meaning records the notes it found, and the to-do list and the reminders record theirs", async () => {
    const found: MemoryMatches = {
      notes: [{ id: 9, at: NOW, by: "sylo", text: "Factor menu locks tomorrow", version: 1 }],
      chats: [],
      wordsOnly: false,
      behind: false,
    };
    const reminder: ReminderLine = { id: "r-abc", at: Date.UTC(2026, 10, 12, 9, 0), zone: "UTC", text: "Call the dentist" };
    const reminders: ReminderBook = { add: async () => "full" as never, list: async () => [reminder], cancel: async () => "unknown" };
    const todos: TodoBook = {
      add: async () => "full",
      toDo: async (lines) => ({
        rows: [
          { kind: "item", id: "t-abcdefg234", title: "Renew the car registration" },
          { kind: "reminder", id: lines[0]?.id ?? "r-abc", title: "Call the dentist", reminder: { at: reminder.at, zone: "UTC" } },
          { kind: "first-step", id: "starter-1", title: "Connect your calendar" },
        ],
        done: [],
        count: 3,
      }),
      tick: async () => "unknown" as never,
      remove: async () => "unknown" as never,
    };
    const { reads, tool } = world({}, { memory: { search: async () => found }, todos, reminders });
    await tool("sylo note search --query factor");
    expect(reads.get("9")).toMatchObject({ kind: "note", text: "Factor menu locks tomorrow" });
    await tool("sylo todo list");
    expect(reads.get("t-abcdefg234")).toMatchObject({ kind: "todo", text: "Renew the car registration" });
    expect(reads.get("r-abc")).toMatchObject({ kind: "reminder" });
    expect(reads.get("r-abc")?.text).toContain("2026-11-12 09:00");
    // a first step the app suggested prints no id and is no source
    expect(reads.get("starter-1")).toBeUndefined();
    await tool("sylo remind list");
    expect(reads.size).toBe(3);
  });

  test("a read returns exactly what the store returned: wrapping changes no answer", async () => {
    const kept = [{ at: NOW - 60_000, text: "Dentist cleaning is on Thursday at 3 pm" }];
    const plain = fakeContext({ now: NOW, zone: "UTC", notes: memoryNotes(kept) }).ctx;
    const wrapped = new LookReads().wrap(plain);
    expect(await wrapped.store.notes.list({ limit: 10, offset: 0 })).toEqual(await plain.store.notes.list({ limit: 10, offset: 0 }));
    expect(await wrapped.store.notes.search("dentist", 5)).toEqual(await plain.store.notes.search("dentist", 5));
    expect((await wrapped.store.notes.subjects()).length).toBe((await plain.store.notes.subjects()).length);
  });

  // The chat's hint tells the model to say so and to offer the Connect card; a routine that echoed it posted "Connect your email" as an idea.
  test("in a look run, mail or a calendar that is not connected is nothing to read: no hint to say so, no Connect card owed; the chat's context is unchanged", async () => {
    const look = world({}, {}, []);
    for (const command of ["sylo calendar list --from 2026-11-06 --days 1", 'sylo mail search --query "from:telnyx"']) {
      const out = await look.tool(command);
      expect(out.text).toContain(LOOK_NOT_CONNECTED);
      expect(out.text).not.toMatch(/Say so|Connect|isn't connected/u);
    }
    expect(look.manuals.owed()).toEqual([]);
    // the chat's own context (not wrapped), with nothing connected, keeps the hint and owes the card
    const chat = fakeContext({ now: NOW, zone: "UTC" }).ctx;
    const manuals = new ManualsRead();
    const line = syloCommandLine({ testActions: false });
    const asked = await executeTool(
      line,
      { command: "sylo calendar list --from 2026-11-06 --days 1" },
      { manuals, ctx: { ...chat, connectors: fakeConnectors([], () => Promise.reject(new Error("no network"))) }, signal: AbortSignal.timeout(30_000) },
    );
    expect(asked.text).toContain("Their calendar isn't connected");
    expect(manuals.owed()).toEqual(["google-calendar"]);
  });

  test("the host's connectors are a frozen object of closures: the look run's copy of them still answers, and still refuses a connection that is not there", async () => {
    const base = fakeContext({ now: NOW, zone: "UTC" }).ctx;
    const inner = fakeConnectors([], () => Promise.reject(new Error("no network")));
    const frozen = Object.freeze({ ...inner });
    const wrapped = new LookReads().wrap({ ...base, connectors: frozen });
    expect(await wrapped.connectors.accounts?.("mail", "read", AbortSignal.timeout(1000))).toEqual(
      await frozen.accounts?.("mail", "read", AbortSignal.timeout(1000)),
    );
    await expect(wrapped.connectors.connection({ namespace: "mail", level: "read" }, AbortSignal.timeout(1000))).rejects.toMatchObject({
      error: { code: "not_connected", hint: LOOK_NOT_CONNECTED },
    });
  });

  test("it counts what the run read by kind, a reminder with the to-dos", () => {
    const reads = new LookReads();
    reads.see({ kind: "mail", id: "m1", text: "a" });
    reads.see({ kind: "note", id: 1, text: "b" });
    reads.see({ kind: "note", id: 2, text: "c" });
    reads.see({ kind: "todo", id: "t1", text: "d" });
    reads.see({ kind: "reminder", id: "r1", text: "e" });
    reads.see({ kind: "event", id: "e1", text: "f" });
    expect(reads.counts()).toEqual({ mail: 1, note: 2, todo: 2, event: 1 });
  });

  test("the same id read again keeps its sender and conversation and the longer words, and an id of another kind keeps its first place", () => {
    const reads = new LookReads();
    reads.see({ kind: "mail", id: "m1", from: "A <a@b.example>", thread: "t1", text: "Subject\nsnippet" });
    reads.see({ kind: "mail", id: "m1", text: "Subject\nthe whole message, longer than the snippet" });
    reads.see({ kind: "mail", id: "m1", from: "Other <o@x.example>", thread: "t2", text: "short" });
    expect(reads.get("m1")).toEqual({
      id: "m1",
      kind: "mail",
      from: "A <a@b.example>",
      thread: "t1",
      text: "Subject the whole message, longer than the snippet",
    });
    reads.see({ kind: "note", id: "m1", text: "a note with an id that is a mail's" });
    expect(reads.get("m1")?.kind).toBe("mail");
  });

  test("it is bounded: at most so many sources, and a source's words are cut", () => {
    const reads = new LookReads();
    reads.see({ kind: "mail", id: "big", text: "y".repeat(SOURCE_CHARS * 2) });
    expect(reads.get("big")?.text).toHaveLength(SOURCE_CHARS);
    for (let index = 0; index < READS_MOST + 20; index += 1) {
      reads.see({ kind: "note", id: index + 1, text: "x" });
    }
    expect(reads.size).toBe(READS_MOST);
    expect(reads.get(String(READS_MOST + 1))).toBeUndefined();
    reads.see({ kind: "mail", id: "", text: "no id" });
    reads.see({ kind: "mail", id: "z".repeat(300), text: "id too long" });
    expect(reads.size).toBe(READS_MOST);
  });
});

describe("OccurrenceReads", () => {
  test("keeps what an occurrence read across a slice, starts anew for another occurrence, and holds nothing once the occurrence has ended", () => {
    const held = new OccurrenceReads();
    expect(held.held).toBe(false);
    held.of("r:run:1").see({ kind: "mail", id: "m1", from: "A <a@telnyx.com>", text: "Balance $4.12" });
    // a slice that ran out carries on with the same record
    expect(held.of("r:run:1").get("m1")?.text).toBe("Balance $4.12");
    // another occurrence never sees it
    expect(held.of("r:run:2").get("m1")).toBeUndefined();
    held.of("r:run:2").see({ kind: "mail", id: "m2", text: "x" });
    // a run that ended or gave up leaves nothing: even the same occurrence asked for again starts empty
    const mine = held.of("r:run:2");
    // a run that read nothing (not a look), or another occurrence's reads, leave a look run paused partway as it is
    held.end(undefined);
    held.end(new LookReads());
    expect(held.of("r:run:2").get("m2")?.text).toBe("x");
    held.end(mine);
    expect(held.held).toBe(false);
    expect(held.of("r:run:2").get("m2")).toBeUndefined();
  });
});

describe("a sensitive note in a routine run (rule 372)", () => {
  const kept = [
    { at: NOW - 86_400_000, text: "Dentist on Thursday at 3 pm", sensitive: true as const, topic: "Health" },
    { at: NOW - 3_600_000, text: "Pay the Homeaglow cleaner $40 on Friday" },
  ];
  const reply = JSON.stringify({ items: [{ key: "dentist", text: "Dentist on Thursday at 3 pm", src: ["1"] }] });
  const composed = (reads: LookReads) =>
    composeLook(readLook(reply, false) as Look, EMPTY_RAISED, { date: "2026-11-05", minutes: 450 }, reads, [], { changedIsNews: true });

  test("a routine run's store does not read it, so it is not recorded and an entry citing it is held unread; where the store may read it, it is recorded and told", async () => {
    const hidden = world({ notes: memoryNotes(kept) });
    await hidden.tool("sylo note list");
    expect(hidden.reads.get("1")).toBeUndefined();
    expect(composed(hidden.reads)).toMatchObject({ text: undefined, why: { unread: 1 } });
    const open = world({ notes: memoryNotes(kept, { readsSensitive: true }) });
    await open.tool("sylo note list");
    expect(open.reads.get("1")).toMatchObject({ kind: "note", text: "Health: Dentist on Thursday at 3 pm", body: "Dentist on Thursday at 3 pm" });
    expect(composed(open.reads).text).toContain("Dentist");
  });

  test("a note kept as history (faded, or replaced by another) is recorded as faded, and a live one is not; a read alone never sets it on another kind", async () => {
    const history = [
      { at: NOW - 86_400_000, text: "Dentist on Thursday at 4:30 pm", faded: true as const, replacedBy: 2 },
      { at: NOW - 60_000, text: "Dentist on Thursday at 3 pm" },
      { at: NOW - 30_000, text: "Pay the cleaner $40", replacedBy: 9 },
    ];
    const { reads, tool } = world({ notes: memoryNotes(history) });
    await tool("sylo note list");
    expect(reads.get("1")?.faded).toBe(true);
    expect(reads.get("2")?.faded).toBeUndefined();
    expect(reads.get("3")?.faded).toBe(true);
    reads.see({ kind: "todo", id: "t-1", text: "Buy stamps" });
    expect(reads.get("t-1")?.faded).toBeUndefined();
    // read again without it, it stays faded
    reads.see({ kind: "note", id: "2", text: "Dentist on Thursday at 3 pm", faded: true });
    expect(reads.get("2")?.faded).toBe(true);
    reads.see({ kind: "note", id: "2", text: "Dentist on Thursday at 3 pm" });
    expect(reads.get("2")?.faded).toBe(true);
  });

  test("a note is recorded with its own words apart from the topic the judge filed it under", async () => {
    const { reads, tool } = world({ notes: memoryNotes([{ at: NOW, text: "Dentist on  Thursday at 3 pm", topic: "Health" }]) });
    await tool("sylo note list");
    expect(reads.get("1")).toMatchObject({ text: "Health: Dentist on Thursday at 3 pm", body: "Dentist on Thursday at 3 pm" });
  });
});
