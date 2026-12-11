// A task whose person's words changed what the job is about says so with `sylo task step --title` (capability `run_title`): the run's title follows, once, washed as
// every title is, and nothing else about the run changes (the task-progress spec, D9).

import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { type RunFrame, Runs, type RunsHost } from "./runs.ts";
import { memoryStore, type ScriptedModel, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 9, 7, 9, 0);
const INVITE = { title: "Invite HyperCoda to the org", brief: "Invite HyperCoda to the HyperSonic org on GitHub." };
const PERSON = { ownersTurn: () => true, answering: () => 1, source: () => LEGACY_SOURCE };

function rig(model: ScriptedModel) {
  const store = memoryStore();
  const frames: RunFrame[] = [];
  const failures: unknown[] = [];
  let ids = 0;
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now: NOW, runs: access }).ctx }),
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => NOW,
    newId: () => `id${++ids}`,
    driveAt: () => {},
    ended: () => {},
    failed: (error) => failures.push(error),
  };
  return { runs: new Runs(host, {}), store, frames, failures };
}

/** Runs a task through the commands to its end, the person's start message having come first. */
async function run(commands: readonly string[]) {
  const model = scriptedModel([...commands.map((command) => ({ commands: [command] })), { text: ["Done."] }]);
  const sylo = rig(model);
  await sylo.store.transcript.admit({ from: "person", text: "Invite HyperCoda to the org.", clientMessageId: "client-1" }, NOW, undefined);
  await sylo.runs.conversation(PERSON).start(INVITE, SIGNAL, undefined);
  await sylo.runs.drive({ endsAt: NOW + 3_600_000, retryCount: 0 });
  const runId = sylo.frames.flatMap((frame) => (frame.type === "run_start" ? [frame.runId] : []))[0] ?? "";
  const updates = sylo.frames.flatMap((frame) => (frame.type === "run_update" && frame.title !== undefined ? [frame.title] : []));
  return { sylo, runId, updates, title: (await sylo.store.runs.get(runId))?.title };
}

describe("a task retitles itself when the person's words change what the job is about", () => {
  test("its title becomes the new one, in the record and in exactly one update", async () => {
    const { sylo, updates, title } = await run(['sylo task step --label "Inviting Hyper-Kali" --title "Invite Hyper-Kali to the org"']);
    expect(sylo.failures).toEqual([]);
    expect(title).toBe("Invite Hyper-Kali to the org");
    expect(updates).toEqual(["Invite Hyper-Kali to the org"]);
  });

  test("the same title again, or none, sends nothing and the title stands", async () => {
    const { sylo, updates, title } = await run([
      'sylo task step --label "Inviting Hyper-Kali" --title "Invite Hyper-Kali to the org"',
      'sylo task step --label "Pressing Invite" --title "Invite Hyper-Kali to the org"',
      'sylo task step --label "Confirming"',
    ]);
    expect(sylo.failures).toEqual([]);
    expect(updates).toEqual(["Invite Hyper-Kali to the org"]);
    expect(title).toBe("Invite Hyper-Kali to the org");
  });

  test("a task that gives no title keeps the one it started with, and sends no title", async () => {
    const { updates, title } = await run(['sylo task step --label "Reading the page" --percent 20']);
    expect(updates).toEqual([]);
    expect(title).toBe(INVITE.title);
  });

  test("a title is washed as every title is: one line, no markup or emoji", async () => {
    const washed = await run(['sylo task step --label "Inviting" --title "**Invite** Hyper-Kali 🎉"']);
    expect(washed.title).not.toMatch(/[*\u{1F389}]/u);
    expect(washed.title).toContain("Hyper-Kali");
  });
});
