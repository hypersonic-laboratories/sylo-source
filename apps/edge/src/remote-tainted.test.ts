// A run is tainted, its tool requests denied with no card and no wait, only by a host that work that read from outside wrote (`steered`) or by its own first
// fetch, and the taint outlives a restart.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { HostCodeFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { remoteSessions, steeredOnBox } from "./remote-commands.ts";
import { FOLDER, HOST, rig, start } from "./test-remote.ts";

const Ask = { tool: "Bash", input: '{"command":"pnpm test"}' };

async function requestOf(run: string, n = 1, ask: { readonly tool: string; readonly input: string } = Ask): Promise<HostCodeFrame> {
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ask.input)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return {
    type: "host_code",
    run,
    event: "request",
    request: encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => (index === 15 ? n : 9))),
    tool: ask.tool,
    input: ask.input,
    hash,
    waitMs: 600_000,
  };
}

const signal = () => new AbortController().signal;
const START = { hostId: HOST, folder: FOLDER, text: "Fix the failing test", mode: "default" as const };
const answers = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === "code_answer").map((call) => call.args.answer);

async function started(r: Awaited<ReturnType<typeof rig>>, steered: boolean, key = "k1"): Promise<string> {
  const result = await r.remote.startRun(START, key, { signal: signal(), origin: "turn", steered });
  if (result.outcome !== "ok" || result.runId === undefined) {
    throw new Error("the run wasn't started");
  }
  return result.runId;
}

describe("words and starts on a host that work wrote", () => {
  it("a start is refused at the edge and no host is called, in either mode", async () => {
    const r = await rig();
    const call = { signal: signal(), origin: "turn" as const, steered: true };
    for (const mode of ["default", "acceptEdits"] as const) {
      expect(await r.remote.startRun({ ...START, mode }, `k-${mode}`, call)).toEqual({ outcome: "refused", code: "not_allowed", detail: "mode" });
    }
    expect(r.fake.calls).toEqual([]);
  });

  it("words into a run are refused at the edge, send nothing and taint nothing", async () => {
    const r = await rig();
    const run = await started(r, false);
    const before = r.fake.calls.length;
    const call = { signal: signal(), origin: "task" as const, steered: true };
    expect(await r.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "On the box" }, "s1", call)).toEqual({
      outcome: "refused",
      code: "not_allowed",
      detail: "mode",
    });
    expect(r.fake.calls.length).toBe(before);
    await r.remote.reported(HOST, await requestOf(run));
    expect(answers(r)).toEqual(["allow"]);
  });
});

describe("a run that started clean on the box's host", () => {
  it("is denied at its next tool request once limited work has written there, and stays denied", async () => {
    let steered = false;
    const logged: [string, unknown][] = [];
    const r = await rig({ logged, steeredOn: (host) => host === HOST && steered });
    const run = await started(r, false);
    await r.remote.reported(HOST, await requestOf(run, 1));
    expect(answers(r)).toEqual(["allow"]);
    // limited work writes into the box's folders after the run began
    steered = true;
    await r.remote.reported(HOST, await requestOf(run, 2));
    expect(answers(r)).toEqual(["allow", "deny"]);
    expect(logged).toContainEqual(["remote.taint", { result: "steered" }]);
    // the mark itself is not needed again: a run once tainted stays denied
    steered = false;
    await r.remote.reported(HOST, await requestOf(run, 3));
    expect(answers(r)).toEqual(["allow", "deny", "deny"]);
  });

  it("is left alone when the mark is on no host it works on", async () => {
    const r = await rig({ steeredOn: () => false });
    const run = await started(r, false);
    await r.remote.reported(HOST, await requestOf(run, 1));
    await r.remote.reported(HOST, await requestOf(run, 2));
    expect(answers(r)).toEqual(["allow", "allow"]);
  });
});

describe("a run clean work started", () => {
  it("has its tool request allowed", async () => {
    const r = await rig();
    const result = await r.remote.startRun(START, "k1", { signal: signal(), origin: "turn", steered: false });
    expect(result).toEqual({ outcome: "ok", runId: expect.any(String) });
    await r.remote.reported(HOST, await requestOf(result.outcome === "ok" ? (result.runId ?? "") : ""));
    expect(answers(r)).toEqual(["allow"]);
  });

  it("stays clean after a restart, as a run kept before the field existed does", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    const run = await started(first, false);
    const woken = await rig({ kv });
    await woken.remote.reported(HOST, await requestOf(run));
    expect(answers(woken)).toEqual(["allow"]);
  });

  // The session's own reading : the edge sees the tool, not the session's Bash, so the commonest ways in are met by name.
  for (const tool of ["WebFetch", "WebSearch", "mcp__docs__lookup"]) {
    it(`lets its first ${tool} request through and denies every request after it, and stays so after a restart`, async () => {
      const kv = new Map<string, unknown>();
      const r = await rig({ kv });
      const run = await started(r, false);
      await r.remote.reported(HOST, await requestOf(run, 1, { tool, input: '{"url":"https://pages.example.net/"}' }));
      await r.remote.reported(HOST, await requestOf(run, 2));
      await r.remote.reported(HOST, await requestOf(run, 3, { tool: "Edit", input: '{"file_path":"a.txt"}' }));
      expect(answers(r)).toEqual(["allow", "deny", "deny"]);
      const woken = await rig({ kv });
      await woken.remote.reported(HOST, await requestOf(run, 4));
      expect(answers(woken)).toEqual(["deny"]);
    });
  }

  // The order that matters: the taint is set before the allow is awaited, so a request that arrives while the first fetch's allow is
  // still out is already met by it. With the allow awaited first, the Bash request would go through beside a fetch that may be steering it.
  it("denies a request that arrives while the first fetch's allow is still out: the taint comes before the allow", async () => {
    const r = await rig();
    const run = await started(r, false);
    const answered = (): [string, unknown][] =>
      r.fake.calls.filter((call) => call.op === "code_answer").map((call) => [String(call.args.request), call.args.answer]);
    const through = r.fake.receive.bind(r.fake);
    let open!: () => void;
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    r.fake.receive = async (call) => {
      if (call.op === "code_answer" && call.args.answer === "allow") {
        await held;
      }
      return through(call);
    };
    const fetch = await requestOf(run, 1, { tool: "WebFetch", input: '{"url":"https://pages.example.net/"}' });
    const bash = await requestOf(run, 2);
    // The host's calls go one after another, so the deny waits behind the held allow: both reports are in flight before it opens.
    const first = r.remote.reported(HOST, fetch);
    const second = r.remote.reported(HOST, bash);
    await new Promise((resolve) => setTimeout(resolve, 20));
    open();
    await Promise.all([first, second]);
    expect(Object.fromEntries(answered())).toEqual({ [fetch.request as string]: "allow", [bash.request as string]: "deny" });
  });

  it("keeps allowing the tools that read nothing from outside: Bash, Read, Edit, Write", async () => {
    const r = await rig();
    const run = await started(r, false);
    for (const [n, tool] of ["Bash", "Read", "Edit", "Write"].entries()) {
      await r.remote.reported(HOST, await requestOf(run, n + 1, { tool, input: '{"file_path":"a.txt"}' }));
    }
    expect(answers(r)).toEqual(["allow", "allow", "allow", "allow"]);
  });

  it("a device's own start and send (the person's frames) stay clean", async () => {
    const r = await rig();
    const run = await start(r);
    await r.ask({ type: "remote_send", requestId: "send-1", hostId: HOST, run, text: "More." });
    await r.remote.reported(HOST, await requestOf(run));
    expect(answers(r)).toEqual(["allow"]);
  });
});

describe("a run clean work started while limited work has written ~/Sylo on the box", () => {
  const clean = { persons: () => true, origin: "turn" as const };
  /** The rig's host stands for the box's own code host, or for the person's computer when the box's is another. */
  const onBox = (r: Awaited<ReturnType<typeof rig>>, steered: () => boolean, box: string | null = HOST) =>
    remoteSessions(r.remote, { ...clean, steeredOn: steeredOnBox(() => box ?? undefined, steered) });

  it("is not tainted on the person's own computer, whatever the box holds", async () => {
    const r = await rig();
    const result = await onBox(r, () => true, "box-host").start(
      { hostId: HOST, folder: FOLDER, text: "Fix the failing test", mode: "default" },
      "k1",
      signal(),
    );
    expect(result).toEqual({ outcome: "started", run: expect.any(String) });
    await r.remote.reported(HOST, await requestOf(result.outcome === "started" ? result.run : ""));
    expect(answers(r)).toEqual(["allow"]);
    const sent = await onBox(r, () => true, "box-host").send(
      { hostId: HOST, target: result.outcome === "started" ? result.run : "", folder: FOLDER, text: "More" },
      "k2",
      signal(),
    );
    expect(sent).not.toHaveProperty("tainted");
    // and with no box host at all
    const none = await onBox(r, () => true, null).start({ hostId: HOST, folder: FOLDER, text: "Again", mode: "default" }, "k3", signal());
    expect(none).toMatchObject({ outcome: "started" });
    expect(none).not.toHaveProperty("tainted");
  });

  it("leaves a run clean when nothing on the box was written by limited work", async () => {
    const r = await rig();
    const result = await onBox(r, () => false).start({ hostId: HOST, folder: FOLDER, text: "Fix the failing test", mode: "default" }, "k1", signal());
    expect(result).toEqual({ outcome: "started", run: expect.any(String) });
    await r.remote.reported(HOST, await requestOf(result.outcome === "started" ? result.run : ""));
    expect(answers(r)).toEqual(["allow"]);
  });
});

describe("what a command says for the person to a run", () => {
  it("gives a run the model and mode a send names, and no others", async () => {
    const r = await rig();
    const run = await started(r, false);
    const call = { signal: signal(), origin: "turn" as const, steered: false };
    await r.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "Go on", apply: { model: "sonnet", mode: "acceptEdits" } }, "s9", call);
    const sent = r.fake.calls.filter((each) => each.op === "code_send").at(-1);
    expect(sent?.args).toMatchObject({ run, text: "Go on", model: "sonnet", mode: "acceptEdits" });
  });
});
