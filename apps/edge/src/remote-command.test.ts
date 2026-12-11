// The `sylo` tool inside a coding run (device-host spec, rule 56 item 5; client protocol, rules 1036 and 1037): the desk takes the host's `command` report,
// runs it once with what the deployment gives it, and answers with `code_command_result`.
import { isWorkSource } from "@sylo/protocol/client/work-source";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it, vi } from "vitest";
import type { RemoteTools } from "./remote.ts";
import { HOST, type Rig, rig, SESSION, start } from "./test-remote.ts";

type Call = Parameters<RemoteTools["run"]>[0];

/** Tools that answer each call with the words `say` gives, noting the calls; `hold` leaves a call open until its signal aborts. */
function tools(say: (call: Call) => string, hold = false): { readonly tools: RemoteTools; readonly calls: Call[]; readonly aborted: string[] } {
  const calls: Call[] = [];
  const aborted: string[] = [];
  return {
    calls,
    aborted,
    tools: {
      run: async (call) => {
        calls.push(call);
        if (hold) {
          await new Promise<void>((resolve) => call.signal.addEventListener("abort", () => resolve(), { once: true }));
          aborted.push(call.call);
        }
        return say(call);
      },
    },
  };
}

const asked = async (r: Rig, run: string, command: string, call?: string): Promise<string> => {
  const made = r.fake.command(run, command, call);
  await r.told([made.frame]);
  return made.call;
};

describe("a run's command", () => {
  it("runs it with the tools and gives the host the words as code_command_result, once, however many times the host tells it", async () => {
    const t = tools((each) => `ran: ${each.command}`);
    const r = await rig({ tools: t.tools });
    const run = await start(r);
    const call = await asked(r, run, "tasks list");
    await vi.waitFor(() => expect(r.fake.commandResults).toEqual([{ run, call, text: "ran: tasks list" }]));
    expect(t.calls).toMatchObject([{ hostId: HOST, run, call, command: "tasks list" }]);
    // the desk says where the work comes from, from the host's report and the run, so everything the command makes says this session on this computer
    expect(t.calls[0]?.source).toEqual({ app: "remote", by: "app", computer: HOST, session: run });
    expect(isWorkSource(t.calls[0]?.source)).toBe(true);
    // the host connected again and told it again
    await r.told([r.fake.command(run, "tasks list", call).frame]);
    await r.told([r.fake.command(run, "tasks list", call).frame]);
    expect(t.calls).toHaveLength(1);
    expect(r.fake.commandResults).toHaveLength(1);
    expect(r.fake.calls.filter((each) => each.op === "code_command_result")).toHaveLength(1);
  });

  it("names each run as its own source, whatever the words of the command say", async () => {
    const t = tools(() => "ok");
    const r = await rig({ tools: t.tools });
    const first = await start(r);
    await asked(r, first, "task start --source app=a-evil --brief x");
    await vi.waitFor(() => expect(t.calls).toHaveLength(1));
    expect(t.calls[0]?.source).toEqual({ app: "remote", by: "app", computer: HOST, session: first });
  });

  it("says plainly that nothing ran when the deployment has no tools yet", async () => {
    const r = await rig();
    const run = await start(r);
    await asked(r, run, "tasks list");
    await vi.waitFor(() => expect(r.fake.commandResults).toHaveLength(1));
    expect(r.fake.commandResults[0]?.text).toMatch(/not available.*nothing ran/u);
  });

  it("makes an empty or very long answer fit the op: a few words for none, and a cut at 20000 characters", async () => {
    const r = await rig({ tools: tools((each) => (each.command === "empty" ? "  \n" : "x".repeat(30_000))).tools });
    const run = await start(r);
    await asked(r, run, "empty");
    await asked(r, run, "long");
    await vi.waitFor(() => expect(r.fake.commandResults).toHaveLength(2));
    expect(r.fake.commandResults[0]?.text).toBe("(Sylo gave no words.)");
    expect([...(r.fake.commandResults[1]?.text ?? "")]).toHaveLength(20_000);
  });

  it("aborts a command the host says is over and tells the host nothing", async () => {
    const t = tools(() => "late", true);
    const r = await rig({ tools: t.tools });
    const run = await start(r);
    const call = await asked(r, run, "slow");
    await vi.waitFor(() => expect(t.calls).toHaveLength(1));
    await r.told([r.fake.commandOver(run, call)]);
    await vi.waitFor(() => expect(t.aborted).toEqual([call]));
    await vi.waitFor(() => expect(r.fake.calls.map((each) => each.op)).not.toContain("code_command_result"));
    expect(r.fake.commandResults).toEqual([]);
  });

  it("aborts what a run still has open when the run ends", async () => {
    const t = tools(() => "late", true);
    const r = await rig({ tools: t.tools, script: [{ end: 0 }] });
    const run = await start(r);
    const call = await asked(r, run, "slow");
    await vi.waitFor(() => expect(t.calls).toHaveLength(1));
    await r.told(await r.fake.tick());
    await vi.waitFor(() => expect(t.aborted).toEqual([call]));
    expect(r.fake.commandResults).toEqual([]);
  });

  it("runs nothing for a run that ended, a run it did not start, or a session the person started", async () => {
    const t = tools(() => "no");
    const r = await rig({
      tools: t.tools,
      script: [{ end: 0 }],
      sessions: [{ session: SESSION, folder: "~/Developer/site", first: "Tidy", state: "waiting", minutes: 3 }],
    });
    const run = await start(r);
    await r.told(await r.fake.tick());
    await asked(r, run, "after the end");
    await r.remote.reported(HOST, { type: "host_code", run: "r0000000000000fff", event: "command", call: "AAAAAAAAAAAAAAAAAAAAAA", command: "stray" });
    await r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "command", call: "AAAAAAAAAAAAAAAAAAAAAB", command: "mine" });
    expect(t.calls).toEqual([]);
    expect(r.fake.calls.map((each) => each.op)).not.toContain("code_command_result");
  });

  it("keeps an answer the host did not take and gives it when the host tells the call again", async () => {
    const r = await rig({ tools: tools(() => "done").tools });
    const run = await start(r);
    // the host's list has no code_command_result yet (an older app): the answer is held, not lost, and nothing is sent
    r.hosts.connected(HOST, { state: "ready", ops: deviceHostOps.filter((op) => op !== "code_command_result"), label: "Test Mac" });
    const call = await asked(r, run, "tasks list");
    await vi.waitFor(() => expect(r.fake.calls.map((each) => each.op)).not.toContain("code_command_result"));
    r.hosts.connected(HOST, { state: "ready", ops: [...deviceHostOps], label: "Test Mac" });
    await r.told([r.fake.command(run, "tasks list", call).frame]);
    await vi.waitFor(() => expect(r.fake.commandResults).toEqual([{ run, call, text: "done" }]));
  });

  it("gives a held answer to the run and the host that made the call alone: told again for another run or by another host, it sends nothing", async () => {
    const t = tools(() => "words for the first run");
    const r = await rig({ tools: t.tools });
    const first = await start(r);
    // the answer is held: the host's list has no code_command_result yet
    r.hosts.connected(HOST, { state: "ready", ops: deviceHostOps.filter((op) => op !== "code_command_result"), label: "Test Mac" });
    const call = await asked(r, first, "tasks list");
    await vi.waitFor(() => expect(t.calls).toHaveLength(1));
    r.hosts.connected(HOST, { state: "ready", ops: [...deviceHostOps], label: "Test Mac" });
    const second = await start(r, "rq-start-2");
    expect(second).not.toBe(first);
    // the same call named by another run of the same host
    await r.told([r.fake.command(second, "tasks list", call).frame]);
    // and by another host, for the run it did not start
    await r.remote.reported("mac-2", { type: "host_code", run: first, event: "command", call, command: "tasks list" });
    expect(t.calls).toHaveLength(1);
    expect(r.fake.calls.map((each) => each.op)).not.toContain("code_command_result");
    expect(r.fake.commandResults).toEqual([]);
    // the run and the host that made it are still given the words
    await r.told([r.fake.command(first, "tasks list", call).frame]);
    await vi.waitFor(() => expect(r.fake.commandResults).toEqual([{ run: first, call, text: "words for the first run" }]));
    expect(t.calls).toHaveLength(1);
  });

  it("never writes a command or its answer to the log", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ tools: tools(() => "SECRET-ANSWER-WORDS").tools, logged });
    const run = await start(r);
    await asked(r, run, "SECRET-COMMAND-WORDS here");
    await vi.waitFor(() => expect(r.fake.commandResults).toHaveLength(1));
    expect(logged.some(([event]) => event === "remote.command")).toBe(true);
    expect(JSON.stringify(logged)).not.toMatch(/SECRET/u);
  });

  it("answers a command the tools threw on in fixed words, and reports the cause apart from the log", async () => {
    const failures: unknown[] = [];
    const r = await rig({
      tools: {
        run: async () => {
          throw new Error("boom");
        },
      },
      onFailed: (error) => void failures.push(error),
    });
    const run = await start(r);
    await asked(r, run, "tasks list");
    await vi.waitFor(() => expect(r.fake.commandResults).toHaveLength(1));
    expect(r.fake.commandResults[0]?.text).toMatch(/nothing ran/u);
    expect(failures).toHaveLength(1);
  });
});
