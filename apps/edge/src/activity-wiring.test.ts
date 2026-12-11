// The person's own activity log in your Sylo (client protocol, rules 682 to 686), in workerd: a device's audit event, a change of autonomy and
// a note your Sylo changed are kept in the log whatever the debug mode says, and `activity_list` reads them back newest first, a page at a time.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import type { ActivityPageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ACTIVITY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

const isPage =
  (opId: string) =>
  (frame: ServerFrame): frame is ActivityPageFrame =>
    frame.type === "activity_page" && frame.opId === opId;

async function listed(device: Device, opId: string, extra: { readonly before?: number; readonly limit?: number } = {}): Promise<ActivityPageFrame> {
  device.send({ type: "activity_list", opId, ...extra });
  const { frame } = await device.until(isPage(opId), WAIT_MS);
  if (frame.type !== "activity_page") {
    throw new Error(`not a page: ${frame.type}`);
  }
  return frame;
}

describe("the activity log in your Sylo", { timeout: 40_000 }, () => {
  it("is empty at first, and keeps a device's event as the person's, under the device the connection proved", async () => {
    const device = await connect("activity-device");
    await device.open(0, ACTIVITY_MINOR);
    expect(await listed(device, "a-0")).toMatchObject({ events: [], more: false });
    device.send({
      type: "audit_event",
      event: {
        at: Date.now(),
        actor: "sylo",
        action: "vault.add",
        kind: "login",
        item: "item-1",
        site: "example.com",
        device: "forged-device",
        outcome: "done",
      },
    });
    await vi.waitFor(async () => expect((await listed(device, `a-${crypto.randomUUID()}`)).events).toHaveLength(1), { timeout: WAIT_MS });
    const [entry] = (await listed(device, "a-1")).events;
    expect(entry).toMatchObject({ seq: 1, event: { actor: "person", action: "vault.add", kind: "login" } });
    // The server keeps a site only on a use, where the sign-in request named it already: a device's add tells it no login (rules 598 and 654).
    expect(entry?.event).not.toHaveProperty("site");
    expect(entry?.event.device).not.toBe("forged-device");
  });

  it("keeps a change of autonomy with its level, and a note your Sylo changed with its number and no word of it", async () => {
    const device = await connect("activity-edits");
    const sync = await device.open(0, ACTIVITY_MINOR);
    const autonomy = sync.find((frame) => frame.type === "autonomy");
    if (autonomy === undefined) {
      throw new Error("no autonomy in the sync");
    }
    device.send({ type: "autonomy_set", opId: "au-1", level: "transcendence", version: 0, store: autonomy.store });
    await device.until((frame) => frame.type === "autonomy_result" && frame.opId === "au-1", WAIT_MS);
    // The note's words are the person's own (the keeper keeps only what their words hold), canary included.
    use(scriptedModel([{ commands: ['sylo note add --text "{user} likes ZQX soju"'] }, { text: ["Noted it."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "remember I like ZQX soju" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Noted it."), WAIT_MS);
    let events: ActivityPageFrame["events"] = [];
    await vi.waitFor(
      async () => {
        events = (await listed(device, `a-${crypto.randomUUID()}`)).events;
        expect(events).toHaveLength(2);
      },
      { timeout: WAIT_MS },
    );
    expect(events.map((entry) => entry.event.action)).toEqual(["sylo.edit", "autonomy.set"]);
    expect(events[0]?.event).toMatchObject({ actor: "sylo", kind: "note", outcome: "done", item: expect.stringMatching(/^\d+$/) });
    expect(events[1]?.event).toMatchObject({ actor: "person", level: "transcendence", outcome: "done" });
    expect(JSON.stringify(events)).not.toContain("ZQX");
  });

  it("pages below the oldest event held, and says whether older ones remain", async () => {
    const device = await connect("activity-pages");
    await device.open(0, ACTIVITY_MINOR);
    for (const n of [1, 2, 3]) {
      device.send({
        type: "audit_event",
        event: { at: Date.now() + n, actor: "person", action: "vault.edit", kind: "login", item: `item-${n}`, outcome: "done" },
      });
    }
    await vi.waitFor(async () => expect((await listed(device, `a-${crypto.randomUUID()}`)).events).toHaveLength(3), { timeout: WAIT_MS });
    const first = await listed(device, "p-1", { limit: 2 });
    expect(first.events.map((entry) => entry.seq)).toEqual([3, 2]);
    expect(first.more).toBe(true);
    const next = await listed(device, "p-2", { before: 2, limit: 2 });
    expect(next.events.map((entry) => entry.seq)).toEqual([1]);
    expect(next.more).toBe(false);
  });

  it("refuses the list to a connection of an older minor as an unknown frame", async () => {
    const device = await connect("activity-old");
    await device.open(0, ACTIVITY_MINOR - 1);
    device.send({ type: "activity_list", opId: "old-1" } as never);
    const { frame } = await device.until((each) => each.type === "error", WAIT_MS);
    expect(frame).toMatchObject({ type: "error", code: "unknown_frame" });
  });

  it("keeps from a device only what it did to the vault, never a use, a level or an edit of the server's own, and never a site", async () => {
    const device = await connect("activity-forged");
    await device.open(0, ACTIVITY_MINOR);
    const at = Date.now();
    // The server is the only source of a sign-in's use of a login (with the host its request named), of the autonomy level and of its Sylo's edits.
    device.send({ type: "audit_event", event: { at, actor: "person", action: "vault.use", kind: "login", site: "zqxsite.example", outcome: "done" } });
    device.send({ type: "audit_event", event: { at, actor: "person", action: "autonomy.set", level: "transcendence", outcome: "done" } });
    device.send({ type: "audit_event", event: { at, actor: "person", action: "sylo.edit", kind: "note", item: "ZQXFORGEDEDIT", outcome: "done" } });
    device.send({ type: "audit_event", event: { at, actor: "person", action: "vault.edit", kind: "note", item: "item-9", outcome: "done" } });
    device.send({ type: "audit_event", event: { at, actor: "person", action: "vault.delete", kind: "card", item: "item-2", outcome: "done" } });
    await vi.waitFor(async () => expect((await listed(device, `a-${crypto.randomUUID()}`)).events).toHaveLength(1), { timeout: WAIT_MS });
    const { events } = await listed(device, "f-1");
    // The frames are handled in order: when the last is kept, the forged ones before it have been heard and left out.
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toMatchObject({ action: "vault.delete", kind: "card", item: "item-2" });
    expect(JSON.stringify(events)).not.toContain("ZQX");
  });

  it("keeps a page your Sylo wrote, by its id and no word of it", async () => {
    const device = await connect("activity-page");
    await device.open(0, ACTIVITY_MINOR);
    use(scriptedModel([{ commands: ['sylo note add --text "Ana moved to Lisbon" --about person:Ana'] }, { text: ["Noted."] }]));
    device.send({ type: "send", clientMessageId: "pg-1", text: "Ana moved to Lisbon" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Noted."), WAIT_MS);
    use(
      scriptedModel([
        { commands: ['sylo page write --page "person/Ana" --text "[fact based_in]: <Lisbon [^n1]>\n\nAna lives in Lisbon.[^n1]"'] },
        { text: ["Written."] },
      ]),
    );
    device.send({ type: "send", clientMessageId: "pg-2", text: "Write up Ana's page" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Written."), WAIT_MS);
    await vi.waitFor(
      async () => {
        const { events } = await listed(device, `a-${crypto.randomUUID()}`);
        expect(events.some((entry) => entry.event.kind === "page")).toBe(true);
      },
      { timeout: WAIT_MS },
    );
    const { events } = await listed(device, "pg-list");
    const page = events.find((entry) => entry.event.kind === "page");
    expect(page?.event).toMatchObject({ actor: "sylo", action: "sylo.edit", outcome: "done", item: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) });
    expect(JSON.stringify(events)).not.toContain("Lisbon");
  });

  it("counts the events of every connection against one budget of the account's, which a new connection does not refill", async () => {
    const first = await connect("activity-budget");
    await first.open(0, ACTIVITY_MINOR);
    const event = { at: Date.now(), actor: "person", action: "vault.edit", kind: "login", item: "item-1", outcome: "done" } as const;
    first.send({ type: "audit_event", event });
    await vi.waitFor(async () => expect((await listed(first, `a-${crypto.randomUUID()}`)).events).toHaveLength(1), { timeout: WAIT_MS });
    const second = await connect("activity-budget");
    await second.open(0, ACTIVITY_MINOR);
    second.send({ type: "audit_event", event });
    await vi.waitFor(async () => expect((await listed(second, `a-${crypto.randomUUID()}`)).events).toHaveLength(2), { timeout: WAIT_MS });
    const left = await runInDurableObject(syloStub(env, "activity-budget"), (_instance, state) => state.storage.kv.get("audit.budget") as { tokens: number });
    expect(left.tokens).toBeLessThan(499);
    expect(left.tokens).toBeGreaterThan(497);
  });
});
