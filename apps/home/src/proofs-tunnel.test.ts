// What the runtime's tunnel and channels rely on workerd for, proven on the workerd a home runs under the home's own configuration, before
// anything is built on it: an object that holds an outbound WebSocket through the edge service isn't let go while the socket is quiet, and
// a connection the object accepted itself, as one end of a WebSocket pair with tags, is carried through it with its tags and attachment.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { homeArgs, homeConfig } from "./config.ts";
import { listenKeeper, until, withRelay } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

/** Past the 10 seconds after which workerd lets an object with nothing in flight go (./proofs.ts waits 13). */
const QUIET_MS = 15_000;
const DATE = "2026-08-15";

describe(`the tunnel on workerd ${workerdBinary().version}`, () => {
  const root = mkdtempSync(join(tmpdir(), "sylo home tunnel-"));
  const keeper = createServer((_request, response) => response.end("{}"));
  let home: Running;

  beforeAll(async () => {
    for (const folder of ["do", "blobs", "bridge"]) {
      mkdirSync(join(root, folder));
    }
    for (const file of ["tunnel-proof-worker.js", "proof-relay.js"]) {
      copyFileSync(new URL(`fixtures/${file}`, import.meta.url), join(root, file));
    }
    const config = homeConfig({
      modules: [{ name: "tunnel-proof-worker.js", type: "esModule" }],
      compatibilityDate: DATE,
      compatibilityFlags: [],
      environment: "staging",
      edge: "https://edge.example.com",
    });
    writeFileSync(join(root, "config.capnp"), withRelay(config, "proof-relay.js", DATE));
    const keeperAt = await listenKeeper(keeper, join(root, "bridge", "keeper.sock"));
    const args = homeArgs({
      config: join(root, "config.capnp"),
      objects: join(root, "do"),
      blobs: join(root, "blobs"),
      keeper: keeperAt,
      port: 0,
      controlFd: 3,
    });
    home = await startWorkerd(workerdBinary().path, [...args.slice(0, -1), "--socket-addr=relay=127.0.0.1:0", ...args.slice(-1)], ["http", "relay"]);
  }, 30_000);

  afterAll(async () => {
    await home.stop();
    keeper.close();
    rmSync(root, { recursive: true, force: true });
  });

  it(
    "keeps an object that holds a quiet outbound socket, and carries a tagged inner connection through it after the wait",
    async () => {
      const test = new WebSocket(`ws://127.0.0.1:${home.ports.relay}/test`);
      await new Promise((resolve, reject) => {
        test.addEventListener("open", resolve, { once: true });
        test.addEventListener("error", reject, { once: true });
      });
      const heard: string[] = [];
      test.addEventListener("message", (event) => heard.push(String(event.data)));
      const opened = (await (await fetch(`http://127.0.0.1:${home.port}/open`)).json()) as { opened: boolean; instance: string; protocol: string };
      expect(opened).toMatchObject({ opened: true, protocol: "sylo.home" });

      await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
      test.send("who");
      await until(() => heard.length > 0, 5000, "the object's answer");
      expect(heard.shift()).toBe(`instance:${opened.instance}`);

      test.send("through the pair");
      await until(() => heard.length > 0, 5000, "the inner connection's answer");
      const inner = JSON.parse((heard.shift() ?? "").replace(/^inner:/, "")) as Record<string, unknown>;
      expect(inner).toEqual({
        instance: opened.instance,
        tags: ["client", "channel-1"],
        attachment: { openedBy: opened.instance },
        message: "through the pair",
        clients: 1,
      });
      test.close();
    },
    QUIET_MS + 20_000,
  );
});
