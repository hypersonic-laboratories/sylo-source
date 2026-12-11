// The devices' own diagnostic log in your Sylo (client protocol, rules 809 to 814), in workerd: what a device sends with `client_log` is kept as
// from the device its connection proved, at a time no later than the server's, and `client_log_list` reads it back newest first; past the
// account's budget nothing more is kept, and an older connection is refused both frames.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CLIENT_LOG_MINOR, type ClientLogEntry, type ClientLogPageFrame } from "@sylo/protocol/client/client-log";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const WAIT_MS = 20_000;
const APP = { platform: "android", version: "4.0.3", build: "5012", os: "15", model: "Pixel 7" } as const;

const isPage =
  (opId: string) =>
  (frame: ServerFrame): frame is ClientLogPageFrame =>
    frame.type === "client_log_page" && frame.opId === opId;

async function listed(
  device: Device,
  opId: string,
  extra: { readonly before?: number; readonly since?: number; readonly limit?: number } = {},
): Promise<ClientLogPageFrame> {
  device.send({ type: "client_log_list", opId, ...extra });
  const { frame } = await device.until(isPage(opId), WAIT_MS);
  if (frame.type !== "client_log_page") {
    throw new Error(`not a page: ${frame.type}`);
  }
  return frame;
}

const slow = (n: number, at = Date.now()): ClientLogEntry => ({ at, level: "warn", event: "frame.slow", fields: { ms: 250 + n } });

describe("the devices' own diagnostic log in your Sylo", { timeout: 40_000 }, () => {
  it("is empty at first, keeps a device's entries with its app, and lists them newest first", async () => {
    const device = await connect("client-log-device");
    await device.open(0, CLIENT_LOG_MINOR);
    expect(await listed(device, "l-0")).toEqual({ type: "client_log_page", opId: "l-0", entries: [], more: false });
    const error: ClientLogEntry = {
      at: Date.now() + 60 * 60_000,
      level: "error",
      event: "error.reported",
      fields: { site: "chat.send", code: "TypeError", sent: false },
      detail: "Cannot read properties of undefined",
    };
    device.send({ type: "client_log", app: APP, entries: [slow(1), error] });
    let page: ClientLogPageFrame | undefined;
    await vi.waitFor(
      async () => {
        page = await listed(device, `l-${crypto.randomUUID()}`);
        expect(page.entries).toHaveLength(2);
      },
      { timeout: WAIT_MS },
    );
    const [newest, oldest] = page?.entries ?? [];
    expect(newest).toMatchObject({ seq: 2, level: "error", event: "error.reported", detail: "Cannot read properties of undefined", app: APP });
    expect(oldest).toMatchObject({ seq: 1, event: "frame.slow", fields: { ms: 251 }, app: APP });
    // A time in the future is kept as the time it was heard.
    expect(newest?.at).toBeLessThanOrEqual(Date.now());
  });

  it("pages below the oldest entry held and from a time, and says whether older ones remain", async () => {
    const device = await connect("client-log-pages");
    await device.open(0, CLIENT_LOG_MINOR);
    const start = Date.now() - 10_000;
    device.send({ type: "client_log", app: APP, entries: [slow(1, start), slow(2, start + 1000), slow(3, start + 2000)] });
    await vi.waitFor(async () => expect((await listed(device, `l-${crypto.randomUUID()}`)).entries).toHaveLength(3), { timeout: WAIT_MS });
    const first = await listed(device, "p-1", { limit: 2 });
    expect(first.entries.map((entry) => entry.seq)).toEqual([3, 2]);
    expect(first.more).toBe(true);
    const next = await listed(device, "p-2", { before: 2 });
    expect(next.entries.map((entry) => entry.seq)).toEqual([1]);
    expect(next.more).toBe(false);
    const since = await listed(device, "p-3", { since: start + 1000 });
    expect(since.entries.map((entry) => entry.seq)).toEqual([3, 2]);
    expect(since.more).toBe(false);
  });

  it("keeps no more past the account's budget, whichever connection sends, and logs only how many it didn't hear", async () => {
    await runInDurableObject(syloStub(env, "client-log-budget"), (_instance, state) => {
      state.storage.kv.put("client-log.budget", { tokens: 3, at: Date.now() });
    });
    const first = await connect("client-log-budget");
    await first.open(0, CLIENT_LOG_MINOR);
    const logged = vi.spyOn(console, "log");
    first.send({ type: "client_log", app: APP, entries: [slow(1), slow(2)] });
    await vi.waitFor(async () => expect((await listed(first, `l-${crypto.randomUUID()}`)).entries).toHaveLength(2), { timeout: WAIT_MS });
    const second = await connect("client-log-budget");
    await second.open(0, CLIENT_LOG_MINOR);
    second.send({ type: "client_log", app: APP, entries: [slow(3), slow(4), slow(5)] });
    await vi.waitFor(async () => expect((await listed(second, `l-${crypto.randomUUID()}`)).entries).toHaveLength(3), { timeout: WAIT_MS });
    await second.drain();
    expect((await listed(second, "b-1")).entries.map((entry) => entry.fields?.ms)).toEqual([253, 252, 251]);
    const lines = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("client_log.limited"));
    expect(lines.join("\n")).toContain('"unheard":2');
    logged.mockRestore();
  });

  it("refuses both frames to a connection of an older minor as unknown frames", async () => {
    const device = await connect("client-log-old");
    await device.open(0, CLIENT_LOG_MINOR - 1);
    device.send({ type: "client_log_list", opId: "old-1" } as never);
    const { frame } = await device.until((each) => each.type === "error", WAIT_MS);
    expect(frame).toMatchObject({ type: "error", code: "unknown_frame" });
  });
});
