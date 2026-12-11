// A follow-up code cannot tie to one item ("actually make that 5pm", "delete the stamps one" with no "to-do" in it, "tick it off") and a reminder with no day or time code can read
// ("a week before my sister's wedding") are never answered by code's refusal or its "when should it go off?": code does nothing itself, and hands the act to the turn's model, whose
// line says what to read and run and to change nothing their message does not ask for. Code never acts on a guess. Each guard here fails if the rule is taken out.
import { receiptText } from "@sylo/loop/code-reply";
import type { RemovalKind } from "@sylo/loop/own-words";
import { describe, expect, it } from "vitest";
import { Offers } from "./offers.ts";
import { type EditChange, type OwnActReceipt, OwnActs, type OwnActsHost, type Removable } from "./own-acts.ts";

const NOW = Date.UTC(2026, 10, 14, 10, 0);
const THURSDAY_3PM = Date.UTC(2026, 10, 19, 15, 0);
const ASKS_NOTHING_ELSE = "if their message does not ask for this, change nothing";

/** A host whose person said `saidBy` (seq to body), with a reminder and two to-dos, recording what was changed, removed or run. */
function rig(saidBy: Record<number, string>) {
  const held = new Map<string, unknown>();
  const stores: Record<RemovalKind, Removable[]> = {
    note: [],
    remind: [{ id: "r1", text: "return the library books", at: THURSDAY_3PM, zone: "UTC" }],
    todo: [
      { id: "t1", text: "call the plumber" },
      { id: "t2", text: "renew passport" },
    ],
  };
  const removed: string[] = [];
  const changed: { id: string; change: EditChange }[] = [];
  const commands: string[] = [];
  const offers = new Offers({ get: (key) => held.get(key), put: (key, value) => void held.set(key, value) }, () => NOW);
  const parts: OwnActsHost = {
    kv: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) },
    said: async (seq) => (saidBy[seq] === undefined ? undefined : { body: saidBy[seq], thread: undefined }),
    thread: () => undefined,
    turning: () => true,
    command: async (line) => {
      commands.push(line);
      return { text: "Done." };
    },
    clock: (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) }),
    now: () => NOW,
    run: () => "started",
    turnId: () => "t1",
    instant: (date, time) => ({ at: Date.parse(`${date}T${time}:00Z`), zone: "UTC" }),
    offers,
    // each message's previous one of theirs is the next lower seq they said
    previousSaid: async (seq) =>
      Object.keys(saidBy)
        .map(Number)
        .filter((each) => each < seq)
        .sort((a, b) => a - b)
        .at(-1),
    removables: async (what) => [...stores[what]],
    remove: async (what, id) => {
      stores[what] = stores[what].filter((each) => each.id !== id);
      removed.push(id);
      return "removed";
    },
    edit: async (_what, id, change) => {
      changed.push({ id, change });
      return "edited";
    },
    log: () => undefined,
  };
  return { acts: new OwnActs(parts), removed, changed, commands, offers };
}

const said = (receipt: OwnActReceipt): string | undefined => receiptText(receipt, "UTC");

/** The act was handed to the turn's model: code says nothing of it, and its line says what to run and to change nothing unasked. */
function handed(receipt: OwnActReceipt, code: "model_picks" | "model_reads", command: string): void {
  expect(receipt).toMatchObject({ outcome: "refused", code });
  expect(said(receipt)).toBeUndefined();
  expect(receipt.line).toMatch(/^Left to you: /u);
  expect(receipt.line).toContain(command);
  expect(receipt.line).toContain(ASKS_NOTHING_ELSE);
}

describe("a follow-up code cannot tie to one item is the turn's model's, never code's refusal", () => {
  it("'actually make that 4pm instead', after a reminder was just set, moves nothing in code and hands the change over", async () => {
    const { acts, changed } = rig({ 7: "actually make that 4pm instead" });
    // the plan took the reminder's words from the chat: they are not in this message
    const receipt = await acts.execute([7], { kind: "edit", index: 0, what: "remind", words: "return the library books", to: { time: "16:00" } });
    handed(receipt, "model_picks", "sylo remind change --id");
    expect(changed).toEqual([]);
  });

  it("'delete the plumber to-do', with words of the plan's that are not theirs, takes nothing off in code and hands the removal over", async () => {
    const { acts, removed } = rig({ 7: "delete the plumber to-do" });
    const receipt = await acts.execute([7], { kind: "remove", index: 0, what: "todo", words: "call the plumber" });
    handed(receipt, "model_picks", "sylo todo remove --id");
    expect(receipt.line).toContain("sylo todo done --id");
    expect(removed).toEqual([]);
  });

  it("a to-do removal or change with no word of removal or change of a to-do stays code's own line, as before: 'done with the passport one, tick it off'", async () => {
    const { acts, removed } = rig({ 7: "done with the passport one, tick it off" });
    const receipt = await acts.execute([7], { kind: "remove", index: 0, what: "todo", words: "passport" });
    expect(receipt).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(said(receipt)).toBe("Not changed: your words did not name one.");
    expect(removed).toEqual([]);
  });

  it("'change the plumber to-do to ring the plumber first thing', with the plan's words not theirs, is the model's: it adds the new one first, then takes the old one off", async () => {
    const { acts, changed, commands } = rig({ 7: "change the plumber to-do to ring the plumber first thing" });
    const edit = await acts.execute([7], { kind: "edit", index: 0, what: "todo", words: "call the plumber", to: { text: "ring the plumber first thing" } });
    handed(edit, "model_picks", "sylo todo add");
    expect(edit.line.indexOf("sylo todo add")).toBeLessThan(edit.line.indexOf("sylo todo remove --id"));
    expect([...changed, ...commands]).toEqual([]);
  });

  it("a note's removal code cannot tie stays code's own line", async () => {
    const { acts, removed } = rig({ 7: "actually make that one say call the plumber at 9" });
    const note = await acts.execute([7], { kind: "remove", index: 0, what: "note", words: "plumber" });
    expect(note).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(said(note)).toBe("Not changed: your words did not name one.");
    expect(removed).toEqual([]);
  });
});

describe("a reminder with no day or time code can read is the turn's model's, never code's 'when should it go off?'", () => {
  it("'remind me a week before my sister's birthday' sets nothing in code: the model looks the day up or asks, and code keeps no reminder text waiting", async () => {
    const { acts, commands, offers } = rig({ 7: "remind me a week before my sister's birthday" });
    const receipt = await acts.execute([7], { kind: "remind", index: 0, text: "a week before my sister's birthday" });
    handed(receipt, "model_reads", "sylo remind add");
    expect(receipt.line).toContain("sylo note search");
    expect(commands).toEqual([]);
    expect(offers.shown("t1")).toBeUndefined();
    offers.landed("t1", "", 8, "When is her birthday?");
    expect(offers.pending("")).toBeUndefined();
  });

  it("the answer to the model's question is the model's too: 'tomorrow at 8' after 'What time?' sets nothing in code and is handed over, never told 'Not done'", async () => {
    const { acts, commands, offers } = rig({ 7: "Remind me to take out the bins", 9: "tomorrow at 8" });
    await acts.execute([7], { kind: "remind", index: 0, text: "take out the bins" });
    // the turn's reply lands, as in a live thread: anything code kept for it would settle now
    offers.landed("t1", "", 8, "What time should it go off?");
    // the next message is read for an open offer first, as a live turn does
    expect(await acts.answerOffer([9])).toBeUndefined();
    const answer = await acts.execute([9], { kind: "remind", index: 0, text: "take out the bins", date: "2026-11-15", time: "08:00" });
    handed(answer, "model_reads", "sylo remind add");
    expect(commands).toEqual([]);
  });

  it("'June 5', after 'When is her birthday?', is never set by code on June 5: the model works out a week before", async () => {
    const { acts, commands, offers } = rig({ 7: "remind me a week before my sister's birthday", 9: "June 5" });
    await acts.execute([7], { kind: "remind", index: 0, text: "a week before my sister's birthday" });
    // the turn's reply lands, as in a live thread: anything code kept for it would settle now
    offers.landed("t1", "", 8, "When is her birthday?");
    // the next message is read for an open offer first, as a live turn does
    expect(await acts.answerOffer([9])).toBeUndefined();
    const answer = await acts.execute([9], { kind: "remind", index: 0, text: "a week before my sister's birthday", date: "2027-06-05" });
    handed(answer, "model_reads", "sylo remind add");
    expect(commands).toEqual([]);
  });

  it("after the model set it itself, 'make it 8 am instead' sets no second reminder in code", async () => {
    const { acts, commands, offers } = rig({ 7: "remind me a week before my sister's birthday", 9: "make it 8 am instead" });
    await acts.execute([7], { kind: "remind", index: 0, text: "a week before my sister's birthday" });
    // the turn's reply lands, as in a live thread: anything code kept for it would settle now
    offers.landed("t1", "", 8, "Done: a week before her birthday, at 9 am.");
    // the next message is read for an open offer first, as a live turn does
    expect(await acts.answerOffer([9])).toBeUndefined();
    const again = await acts.execute([9], { kind: "remind", index: 0, text: "a week before my sister's birthday", date: "2027-05-29", time: "08:00" });
    expect(again).toMatchObject({ outcome: "refused" });
    expect(commands).toEqual([]);
  });

  it("the hand-over lives for the next message only: a third message's remind act whose words are not theirs is refused not_asked, as before", async () => {
    const { acts, commands } = rig({ 7: "Remind me to take out the bins", 9: "what's the weather", 11: "9 am" });
    await acts.execute([7], { kind: "remind", index: 0, text: "take out the bins" });
    const later = await acts.execute([11], { kind: "remind", index: 0, text: "take out the bins", date: "2026-11-15", time: "09:00" });
    expect(later).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(commands).toEqual([]);
  });

  it("every reminder with no day or time is handed over the same way, with no word of it read", async () => {
    for (const [body, text] of [
      ["Remind me to take out the bins", "take out the bins"],
      ["remind me about the thing", "the thing"],
    ] as const) {
      const { acts, commands } = rig({ 7: body });
      handed(await acts.execute([7], { kind: "remind", index: 0, text }), "model_reads", "sylo remind add");
      expect(commands, body).toEqual([]);
    }
  });

  it("a reminder with a day and time it can read is still set by code", async () => {
    const { acts, commands } = rig({ 7: "remind me tomorrow at 9 to call the garage" });
    await acts.execute([7], { kind: "remind", index: 0, text: "call the garage", date: "2026-11-15", time: "09:00" });
    expect(commands).toHaveLength(1);
  });
});
