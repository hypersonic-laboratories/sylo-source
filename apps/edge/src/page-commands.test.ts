// Your Sylo writes Mepedia's pages when asked (the commands spec, rules 64 to 71), end to end in workerd on a person's own Durable Object:
// a turn of the person's writes as their word and is told to every device, and cites the message it answers.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { FRONT_TURN_KEY } from "@sylo/loop/turns";
import { PAGE_RECEIPTS_MINOR, PAGES_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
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

function stored(userId: string) {
  return runInDurableObject(syloStub(env, userId), async (_sylo, state) => {
    const store = new PlainStore(state.storage, "local");
    return { pages: await store.pages.list({ limit: 10 }), notes: await store.notes.list({ limit: 20 }) };
  });
}

function resultsAt(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

describe("your Sylo's pages, written by its commands", () => {
  it("in the person's turn, makes a subject's page from a kept note as their word, tells every device, and logs no word of it", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "pages written in a turn";
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const device = await connect(userId);
    await device.open(0, PAGE_RECEIPTS_MINOR);
    const older = await connect(userId);
    await older.open(0, PAGES_MINOR);
    model.streamFn = scriptedModel([{ commands: ['sylo note add --text "Ana moved to Lisbon" --about person:Ana'] }, { text: ["Noted."] }]).streamFn;
    await turn(device, userId, "Ana moved to Lisbon", "Noted.");

    const writing = scriptedModel([
      { commands: ['sylo page write --page "person/Ana" --text "[fact based_in]: <Lisbon [^n1]>\n\nAna lives in Lisbon.[^n1]"'] },
      { text: ["Written."] },
    ]);
    model.streamFn = writing.streamFn;
    await turn(device, userId, "Write up Ana's page", "Written.");

    // The history carries the earlier turn's results too: the one this turn's command gave is the last.
    expect(resultsAt(writing, 1).at(-1)).toMatch(/^Made page person\/ana for "Ana"\. Its check is [0-9a-f]{4}\.$/);
    const { pages } = await stored(userId);
    expect(pages).toEqual([
      expect.objectContaining({
        address: "person/ana",
        title: "Ana",
        by: "sylo",
        version: 1,
        pins: ["fact:based_in", "lead"],
        article: "[fact based_in]: <Lisbon [^n1]>\n\nAna lives in Lisbon.[^n1]",
      }),
    ]);
    // Every device of the pages' minor is told of the page, with no word of its article.
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "page" ? [frame] : []));
    expect(told).toEqual([expect.objectContaining({ type: "page", address: "person/ana", title: "Ana", version: 1, by: "sylo" })]);
    expect(JSON.stringify(told)).not.toContain("Lisbon");
    // Then its receipt, after the frames that told the change, naming the turn and the message it answers; an older device gets none.
    const order = device.arrivals.map(({ frame }) => frame.type).filter((type) => type === "page" || type === "pages" || type === "page_receipt");
    // The sync's own `pages` first, then the change's.
    expect(order).toEqual(["pages", "page", "pages", "page_receipt"]);
    const [receipt] = device.arrivals.flatMap(({ frame }) => (frame.type === "page_receipt" ? [frame] : []));
    expect(receipt).toEqual({ type: "page_receipt", page: pages[0]?.id, version: 1, change: "made", cause: "turn", turn: expect.any(String), seq: 3 });
    expect(older.arrivals.some(({ frame }) => frame.type === "page_receipt")).toBe(false);
    expect(older.arrivals.some(({ frame }) => frame.type === "page")).toBe(true);
    expect(device.arrivals.flatMap(({ frame }) => (frame.type === "step" && frame.state === "running" ? [frame.label] : [])).at(-1)).toBe("Updating Mepedia");
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    expect(logged).toContain("turn");
    for (const word of ["Lisbon", "based_in", "person/ana"]) {
      expect(logged, word).not.toContain(word);
    }
  });

  it("in the person's own turn, a page cites the message it answers", { timeout: TEST_MS }, async () => {
    const userId = "pages written citing the message";
    const device = await connect(userId);
    await device.open(0, PAGE_RECEIPTS_MINOR);
    model.streamFn = scriptedModel([
      { commands: ['sylo note add --text "Bruno cooks" --about person:Bruno'] },
      { text: ["Noted."] },
      // The person's own turn: [^said] is the message it answers.
      { commands: ['sylo page write --page "person/Bruno" --text "Bruno cooks for the family.[^said]"'] },
      { text: ["Done."] },
    ]).streamFn;
    await turn(device, userId, "Bruno cooks", "Noted.");
    await turn(device, userId, "Bruno cooks for the whole family", "Done.");
    const asked = device.arrivals.flatMap(({ frame }) =>
      frame.type === "message" && frame.from === "person" && frame.text === "Bruno cooks for the whole family" ? [frame.seq] : [],
    );
    const bruno = (await stored(userId)).pages.find((page) => page.address === "person/bruno");
    expect(bruno).toEqual(expect.objectContaining({ article: `Bruno cooks for the family.[^t${asked[0]}]` }));
  });
});
