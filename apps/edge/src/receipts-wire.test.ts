// The cards your Sylo leaves under its replies, told again in a sync (client protocol, rules 860 to 866), end to end in workerd on a person's own
// Durable Object: a turn that notes, corrects and forgets facts, and writes a page, leaves a pointer to each change, and a connection that opens
// later is told each one with how its note or page stands now; an older connection is told none; and the pointers hold no word of a note or a page.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import { PROTOCOL_MINOR, type ReceiptFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_RECEIPTS_REPLAYED, RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

/** One turn: the person's message, your Sylo's last word `reply`, and the turn over, its checkpoint gone. */
async function turn(device: Device, userId: string, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await device.until((frame) => isReply(frame, reply), WAIT_MS);
  await vi.waitFor(
    async () =>
      expect(
        await runInDurableObject(syloStub(env, userId), async (_sylo, state) => new PlainStore(state.storage, "local").checkpoints.get(FRONT_TURN_KEY)),
      ).toBe(undefined),
    { timeout: WAIT_MS },
  );
}

/**
 * The receipts a connection of `minor` is told in its sync, and the notes marker it names: the cards are read from the object at the minor named,
 * and the real hellos in the tests show what a connection of that minor is sent.
 */
async function synced(userId: string, minor: number): Promise<{ readonly receipts: ReceiptFrame[]; readonly store: string }> {
  const device = await connect(userId);
  const sync = await device.open(0, PROTOCOL_MINOR);
  const named = sync.find((frame) => frame.type === "notes");
  const receipts = await runInDurableObject(syloStub(env, userId), async (sylo) => [...(await sylo.receiptFramesAt(minor))]);
  return {
    receipts,
    store: named?.type === "notes" ? named.store : "",
  };
}

function resultsAt(scripted: { readonly calls: readonly { readonly messages: readonly { readonly role: string }[] }[] }, call: number): string[] {
  return (scripted.calls[call]?.messages ?? [])
    .filter((message) => message.role === "toolResult")
    .map((message) => textOf(message as Parameters<typeof textOf>[0]));
}

describe("the cards under your Sylo's replies, told again", () => {
  it("tells a connection that opens later each card a turn left, with how its note stands now, and an older connection none", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "receipts replayed for notes";
    const device = await connect(userId);
    await device.open(0, PROTOCOL_MINOR);
    model.streamFn = scriptedModel([
      { commands: ['sylo note add --text "Dentist on Friday at 10"', 'sylo note add --text "Gate code Orchid" --topic Home'] },
      { text: ["Noted."] },
    ]).streamFn;
    await turn(device, userId, "Dentist is Friday at 10. The gate code is Orchid.", "Noted.");

    // Opened after the turn: one card for each fact kept, as the turn left it.
    const first = await synced(userId, RECEIPTS_MINOR);
    expect(first.receipts.map(({ kind, target, change, version, standing }) => [kind, target, change, version, standing])).toEqual([
      ["note", "1", "added", 1, "current"],
      ["note", "2", "added", 1, "current"],
    ]);
    expect(first.receipts[0]).toMatchObject({ turn: expect.any(String), shown: { note: 1, version: 1, text: "Dentist on Friday at 10", by: "sylo" } });
    expect(first.receipts[1]).toMatchObject({ shown: { note: 2, version: 1, text: "Gate code Orchid", topic: "Home" } });
    expect(first.receipts[0]?.turn).toBe(first.receipts[1]?.turn);
    // A real hello at the cards' minor is told them in its sync, and one a minor below is told none (rule 10).
    const now = await connect(userId);
    expect((await now.open(0, RECEIPTS_MINOR)).filter((frame) => frame.type === "receipt")).toHaveLength(2);
    const before = await connect(userId);
    expect((await before.open(0, RECEIPTS_MINOR - 1)).some((frame) => frame.type === "receipt")).toBe(false);

    // The note commands have no edit: a corrected fact is written again, and a forgotten one removed by the number its row shows.
    const asked = scriptedModel([
      { commands: ["sylo note list"] },
      { commands: ['sylo note add --text "Dentist on Monday at 9"', "sylo note remove --id 2"] },
      { text: ["Fixed."] },
    ]);
    model.streamFn = asked.streamFn;
    await turn(device, userId, "The dentist moved to Monday at 9. Forget the gate code.", "Fixed.");
    // The list, the new note and the removal of this turn follow the first turn's two results.
    expect(resultsAt(asked, 2)).toHaveLength(5);

    const later = await synced(userId, RECEIPTS_MINOR);
    expect(later.receipts.map(({ target, change, version, standing }) => [target, change, version, standing])).toEqual([
      // The first turn's cards: the first fact is still kept (a fact written again is a note of its own), the second is out of the facts.
      ["1", "added", 1, "current"],
      ["2", "added", 1, "gone"],
      // The second turn's: the fact written again, kept as it is now; the fact forgotten is still forgotten.
      ["3", "added", 1, "current"],
      ["2", "forgot", 2, "current"],
    ]);
    expect(later.receipts[0]?.shown).toMatchObject({ note: 1, version: 1, text: "Dentist on Friday at 10" });
    expect(later.receipts[1]?.shown).toBeUndefined();
    expect(later.receipts[2]?.shown).toMatchObject({ note: 3, version: 1, text: "Dentist on Monday at 9" });
    expect(later.receipts[3]?.shown).toBeUndefined();
    expect(later.receipts[2]?.turn).toBe(later.receipts[3]?.turn);
    expect(later.receipts[2]?.turn).not.toBe(later.receipts[0]?.turn);

    // The person forgets the fact written again from another device: its card says it is out, with no word of it.
    const other = await connect(userId);
    await other.open(0, PROTOCOL_MINOR);
    other.send({ type: "notes_remove", opId: "forget-1", store: first.store, notes: [{ note: 3, version: 1 }] });
    await other.until((frame) => frame.type === "note_result" && frame.opId === "forget-1");
    const gone = await synced(userId, RECEIPTS_MINOR);
    expect(gone.receipts.map(({ target, change, standing }) => [target, change, standing])).toEqual([
      ["1", "added", "current"],
      ["2", "added", "gone"],
      ["3", "added", "gone"],
      ["2", "forgot", "current"],
    ]);
    // A card of a note that is out shows none of its words.
    expect(gone.receipts.filter((receipt) => receipt.standing === "gone").every((receipt) => receipt.shown === undefined)).toBe(true);

    // A connection of the minor before the cards is told none.
    const older = await synced(userId, RECEIPTS_MINOR - 1);
    expect(older.receipts).toEqual([]);

    // What is kept holds a pointer for each card and no word of a fact, a topic or a correction.
    const kept = await runInDurableObject(syloStub(env, userId), async (_sylo, state) =>
      new PlainStore(state.storage, "local").receipts.latest(MAX_RECEIPTS_REPLAYED, 0),
    );
    expect(kept).toHaveLength(4);
    const held = JSON.stringify(kept);
    for (const word of ["Dentist", "Friday", "Monday", "Gate", "code", "Home", "Orchid"]) {
      expect(held, word).not.toContain(word);
    }
  });

  it("tells a page a turn wrote as a card with its line while it is kept, and as gone once its article is removed", { timeout: TEST_MS }, async () => {
    const userId = "receipts replayed for pages";
    const device = await connect(userId);
    await device.open(0, PROTOCOL_MINOR);
    model.streamFn = scriptedModel([{ commands: ['sylo note add --text "Ana moved to Lisbon" --about person:Ana'] }, { text: ["Noted."] }]).streamFn;
    await turn(device, userId, "Ana moved to Lisbon", "Noted.");
    model.streamFn = scriptedModel([
      { commands: ['sylo page write --page "person/Ana" --text "[fact based_in]: <Lisbon [^n1]>\n\nAna lives in Lisbon.[^n1]"'] },
      { text: ["Written."] },
    ]).streamFn;
    await turn(device, userId, "Write up Ana's page", "Written.");

    const sync = await synced(userId, RECEIPTS_MINOR);
    const page = sync.receipts.find((receipt) => receipt.kind === "page");
    expect(page).toMatchObject({
      change: "made",
      version: 1,
      standing: "current",
      turn: expect.any(String),
      shown: { page: page?.target, address: "person/ana", title: "Ana", version: 1, by: "sylo" },
    });
    // The line holds no word of the article.
    expect(JSON.stringify(page)).not.toContain("Lisbon");
    // The note the first turn kept has its card too.
    expect(sync.receipts.filter((receipt) => receipt.kind === "note").map(({ change }) => change)).toEqual(["added"]);

    const stored = await runInDurableObject(syloStub(env, userId), async (_sylo, state) => {
      const store = new PlainStore(state.storage, "local");
      const [made] = await store.pages.list({ limit: 1 });
      return made === undefined ? undefined : { id: made.id, version: made.version };
    });
    expect(stored).toBeDefined();
    const remover = await connect(userId);
    await remover.open(0, PROTOCOL_MINOR);
    remover.send({ type: "page_remove", opId: "remove-1", store: sync.store, page: stored?.id ?? "", version: stored?.version ?? 0 });
    await remover.until((frame) => frame.type === "page_result" && frame.opId === "remove-1");
    const after = (await synced(userId, RECEIPTS_MINOR)).receipts.find((receipt) => receipt.kind === "page");
    expect(after).toMatchObject({ change: "made", standing: "gone" });
    expect(after?.shown).toBeUndefined();
  });
});
