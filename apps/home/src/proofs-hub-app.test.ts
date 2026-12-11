// A Hub tool app runs in plain workerd, as a home runs it, with no Cloudflare account (the apps spec, rule 17): the edge's real sandbox over the home's own
// `LOADER` binding (./config.ts), on the pinned binary. It loads the real meeting-notes bundle and runs a tool call; the only way out of the isolate is the
// capability, whose AI leaves by the keeper as the home's paid calls do (the gateway, in a home); a fetch from the app finds no network; and an isolate is the
// person's own: two people never share one, and a new version of an app is a new one.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleForWorkerd } from "./build.ts";
import { HOME_BINDINGS, homeArgs, homeConfig, type KeeperAddress } from "./config.ts";
import { listenKeeper } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

const SANDBOX = new URL("../../edge/src/hub-apps/sandbox.ts", import.meta.url);
const WORKER = new URL("fixtures/hub-app-proof-worker.js", import.meta.url);
const MEETING_NOTES = new URL("../../hub/content/apps/meeting-notes/app.js", import.meta.url);

const ANSWER =
  'Here you go: {"decisions":["Ship on Friday"],"steps":[{"what":"Send the notes","who":"Ana","when":"Thursday"}],"questions":["Who pays for the demo?"]}';

interface Reply {
  readonly ok: boolean;
  readonly text?: string;
  readonly reason?: string;
  readonly report?: { readonly aiCalls: number; readonly tasks: number; readonly journal: number; readonly todos: number; readonly facts: number };
}

const hash = (n: number): string => String(n).padStart(64, "0");
const counting = (n: number) => ({
  id: "counting",
  hash: hash(n),
  code: `import { WorkerEntrypoint } from "cloudflare:workers";\nlet seen = 0;\nexport default class extends WorkerEntrypoint { async run() { seen += 1; return String(seen); } }`,
});

function describeHubApp(): void {
  const binary = workerdBinary();

  describe(`a Hub app on workerd ${binary.version}, the home's configuration with its LOADER binding`, () => {
    const root = mkdtempSync(join(tmpdir(), "sylo hub-app-"));
    const keeperSeen: { path: string; body: string }[] = [];
    const keeper = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      request.on("end", () => {
        keeperSeen.push({ path: request.url ?? "", body });
        response.end(ANSWER);
      });
    });
    // A server on this computer that an app must never reach: its own `fetch` to it fails, and it sees nothing.
    const target = createServer((_request, response) => {
      targetSeen.push("reached");
      response.end("reached");
    });
    const targetSeen: string[] = [];
    let targetPort = 0;
    let home: Running;
    let keeperAt: KeeperAddress;

    beforeAll(async () => {
      const [objects, blobs, sockets] = [join(root, "do"), join(root, "blobs"), join(root, "bridge")];
      for (const folder of [objects, blobs, sockets]) {
        mkdirSync(folder);
      }
      // Bundled, as the sandbox imports the app schema and the AI limits: it is one module here as it is in the Worker.
      bundleForWorkerd(SANDBOX, join(root, "sandbox.js"));
      copyFileSync(WORKER, join(root, "hub-app-proof-worker.js"));
      // The home's own configuration, whose compatibility flags are the proofs' (see proofs.ts): none, the date's default.
      writeFileSync(
        join(root, "config.capnp"),
        homeConfig({
          modules: [
            { name: "hub-app-proof-worker.js", type: "esModule" },
            { name: "sandbox.js", type: "esModule" },
          ],
          compatibilityDate: "2026-08-15",
          compatibilityFlags: [],
          environment: "local",
        }),
      );
      keeperAt = await listenKeeper(keeper, join(sockets, "keeper.sock"));
      await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
      const address = target.address();
      targetPort = typeof address === "object" && address !== null ? address.port : 0;
      home = await startWorkerd(binary.path, homeArgs({ config: join(root, "config.capnp"), objects, blobs, keeper: keeperAt, port: 0, controlFd: 3 }));
    });

    afterAll(async () => {
      await home.stop();
      keeper.close();
      target.close();
      rmSync(root, { recursive: true, force: true });
    });

    const run = async (person: string, app: { id: string; hash: string; code: string }, tool = "run", args: Record<string, string> = {}): Promise<Reply> =>
      (await (await fetch(`http://127.0.0.1:${home.port}/`, { method: "POST", body: JSON.stringify({ person, app, tool, args }) })).json()) as Reply;

    it("binds the loader the configuration names, and the runtime has it", () => {
      expect(HOME_BINDINGS).toContain("LOADER");
    });

    it("loads the published meeting-notes bundle and answers a tool call, its AI leaving by the keeper", async () => {
      keeperSeen.length = 0;
      const code = readFileSync(MEETING_NOTES, "utf8");
      const answer = await run("person-ana", { id: "meeting-notes", hash: hash(1), code }, "summarize", {
        notes: "We said Friday. Ana sends the notes Thursday.",
      });
      expect(answer).toEqual({
        ok: true,
        text: "Decided\n- Ship on Friday\n\nNext steps\n- Send the notes (Ana, Thursday)\n\nStill open\n- Who pays for the demo?",
        report: { aiCalls: 1, tasks: 0, journal: 0, todos: 0, facts: 0 },
      });
      // One request left the runtime, through the keeper, and carried the notes as data between tags, never in the instruction.
      expect(keeperSeen).toHaveLength(1);
      const sent = JSON.parse(keeperSeen[0]?.body ?? "{}") as { instruction: string; input: string };
      expect(sent.input).toBe("<notes>\nWe said Friday. Ana sends the notes Thursday.\n</notes>");
      expect(sent.instruction).not.toContain("Friday");
    });

    it("gives an app no network: a fetch from it is refused by the runtime itself, to a public address and to this computer alike", async () => {
      targetSeen.length = 0;
      // The app answers with the runtime's own words, so the proof is the refusal and not just "it failed": the home's parent `internet` service lets a public
      // address through (./config.ts), so only the isolate's `globalOutbound: null` stops this fetch, and `https://example.com/` is open without it.
      const probe = (url: string, n: number) => ({
        id: "probe",
        hash: hash(n),
        code: `import { WorkerEntrypoint } from "cloudflare:workers";\nexport default class extends WorkerEntrypoint { async run() { try { const r = await fetch(${JSON.stringify(url)}); return "OPEN " + r.status; } catch (error) { return "REFUSED: " + (error instanceof Error ? error.message : String(error)); } } }`,
      });
      const refusal = /^REFUSED: .*not permitted to access the internet/;
      expect((await run("person-ana", probe("https://example.com/", 2))).text).toMatch(refusal);
      expect((await run("person-ana", probe(`http://127.0.0.1:${targetPort}/`, 5))).text).toMatch(refusal);
      expect(targetSeen).toEqual([]);
      // The same server answers a request made from outside the isolate, so the silence above is the isolate's.
      expect(await (await fetch(`http://127.0.0.1:${targetPort}/`)).text()).toBe("reached");
      expect(targetSeen).toEqual(["reached"]);
    });

    it("names an isolate for the person and the version: two people never share one, one person's calls do", async () => {
      const ana = [await run("person-ana", counting(3)), await run("person-ana", counting(3))].map((each) => Number(each.text));
      expect(ana[1]).toBe((ana[0] ?? 0) + 1);
      // Bo has not run it: Bo's first call is the first in Bo's own isolate, whatever Ana's count is.
      expect((await run("person-bo", counting(3))).text).toBe("1");
      expect((await run("person-bo", counting(3))).text).toBe("2");
      expect(Number((await run("person-ana", counting(3))).text)).toBe((ana[1] ?? 0) + 1);
      // A new version of the app is a new isolate for the same person.
      expect((await run("person-ana", counting(4))).text).toBe("1");
    });
  });
}

describeHubApp();
