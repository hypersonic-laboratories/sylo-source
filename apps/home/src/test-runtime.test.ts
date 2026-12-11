// The stand-in keeper the home's tests run against answers the way the real one does: a request it cannot read is refused, never thrown. The runtime's error
// reports (the home spec, rule 75) are the SDK's envelopes, newline-delimited JSON, and the keeper takes them whole; a stand-in that parsed them as one JSON
// document threw inside its handler, an unhandled rejection that failed whichever test happened to be running when the runtime reported an error.

import { rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KeeperAddress } from "./config.ts";
import { FakeKeeper, testRoot, World } from "./test-runtime.ts";

describe("the stand-in keeper", () => {
  const root = testRoot();
  const keeper = new FakeKeeper(new World());
  let address: KeeperAddress;
  const unhandled: unknown[] = [];
  const noted = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    process.on("unhandledRejection", noted);
    address = await keeper.listen(join(root, "k.sock"));
  });

  afterAll(() => {
    process.off("unhandledRejection", noted);
    keeper.close();
    rmSync(root, { recursive: true, force: true });
  });

  function send(method: string, path: string, body: string): Promise<{ readonly status: number; readonly text: string }> {
    const where = typeof address === "string" ? { socketPath: address } : { host: "127.0.0.1", port: address.port };
    return new Promise((resolve, reject) => {
      const asked = request({ ...where, method, path }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      });
      asked.on("error", reject);
      asked.end(body);
    });
  }

  it("takes an error report whole, the envelope's lines and all, and answers it", async () => {
    const envelope = `${JSON.stringify({ event_id: "a".repeat(32), sent_at: "2026-11-07T08:09:00.000Z" })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify({ message: "x" })}`;
    expect((await send("POST", "/report", envelope)).status).toBe(200);
    expect(keeper.reports).toEqual([envelope]);
    expect(keeper.unreadable).toEqual([]);
  });

  it("refuses a body its route cannot read as invalid_request, and throws nothing", async () => {
    const answered = await send("POST", "/ticket", '{"activation":"AA"}\n{"key":"AA"}');
    expect(answered.status).toBe(400);
    expect(JSON.parse(answered.text)).toEqual({ error: "invalid_request" });
    expect((await send("POST", "/move", "not json")).status).toBe(400);
    expect(keeper.unreadable).toEqual([
      { method: "POST", path: "/ticket" },
      { method: "POST", path: "/move" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unhandled).toEqual([]);
  });
});
