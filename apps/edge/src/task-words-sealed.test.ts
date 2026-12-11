// What the person said to a task, and what the model wrote for it, never reaches the object's storage in the clear: a person whose Sylo holds their keys starts a task
// and steers it in their own turns, and every value the object keeps (each SQL table, each key of its KV) is read back while the task still runs, and again after it
// ended. The words the task's checks read (`#keepingAsks`) are kept sealed while it runs, and a record of them saved by an older build in the clear is taken
// away when the object wakes.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device, drainTasks } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
// The person's words, and the model's, each a phrase nothing else in the object holds.
const ASKED = "Find the quokka-lantern receipt for me";
const STEERED = "Also check the marigold-anvil folder";
const BRIEF = "Look for the heron-bucket receipt";
const STEER = "Look in the walrus-teapot folder too";
const CANARIES = ["quokka-lantern", "marigold-anvil", "heron-bucket", "walrus-teapot"];

/** A person whose Sylo holds their keys, so what it keeps goes to the sealed store. */
async function person(): Promise<{ readonly device: Device; readonly name: string; readonly who: TestPerson }> {
  const who = new TestPerson();
  const backend = new TestBackend(who);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  return { device: await unlocked(who), name: who.name, who };
}

/** A device of `who` that has handed their Sylo a session, so it holds their keys. */
async function unlocked(who: TestPerson): Promise<Device> {
  const device = await connect(who.name);
  const found = (await device.open(0, PROTOCOL_MINOR)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  const { id: _, ...session } = who.session(key ?? "");
  device.send(session);
  await device.drain();
  return device;
}

/** Every value in the object's storage as text, blobs decoded as UTF-8: what a dump of it would show. */
function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM "${table}"`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

function leaked(dump: string): readonly string[] {
  return CANARIES.filter((canary) => dump.includes(canary));
}

describe("a task started and steered in the person's own turns", () => {
  it("keeps none of their words or the model's in the clear, and keeps their words sealed while it runs", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    let task = "";
    const conversation = readingModel((results, call) => {
      if (call === 1) {
        return { commands: [`sylo task start --title "Receipt" --brief "${BRIEF}"`] };
      }
      if (call === 2) {
        task = results.at(-1)?.match(/never for them: (\S+)/)?.[1] ?? "";
        return { text: ["On it."] };
      }
      if (call === 3) {
        return { commands: [`sylo task steer --id ${task} --text "${STEER}"`] };
      }
      return { text: ["Passed on."] };
    });
    const work = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Found it."] }]);
    model.streamFn = splitModel(conversation, work);
    const { device, name } = await person();
    device.send({ type: "send", clientMessageId: "ask", text: ASKED });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "On it.", WAIT_MS);
    device.send({ type: "send", clientMessageId: "steer", text: STEERED });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Passed on.", WAIT_MS);
    expect(task).not.toBe("");
    // The task runs: what its checks read of the person's words is kept, sealed.
    const kept = await runInDurableObject(syloStub(env, name), (_instance, state) =>
      state.storage.sql.exec("SELECT count(*) AS count FROM checkpoints WHERE key = ?", `task-words:${task}`).one(),
    );
    expect(leaked(await dumpOf(name))).toEqual([]);
    expect(kept.count).toBe(1);
    working.resolve();
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    await drainTasks(name);
    expect(leaked(await dumpOf(name))).toEqual([]);
  });

  it("takes away a record of their words an older build kept in the clear when the object wakes", { timeout: TEST_MS }, async () => {
    const { device, name, who } = await person();
    device.close();
    await runInDurableObject(syloStub(env, name), (_instance, state) => {
      state.storage.kv.put("task-asks:t-old", [ASKED]);
      state.storage.kv.put("task-heard:t-old", [{ text: STEERED, origin: "typed", seq: 3 }]);
      state.storage.kv.put("task-seen:t-old", ["The heron-bucket receipt is in your mail"]);
    });
    // A new instance, as after a deploy or an eviction: its wake reads the old keys away.
    await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await unlocked(who);
    await vi.waitFor(async () => expect(leaked(await dumpOf(name))).toEqual([]), { timeout: WAIT_MS });
  });

  it("seals a record an older build kept in the clear for a task still running, and takes the clear one away", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    let task = "";
    const conversation = readingModel((results, call) => {
      if (call === 1) {
        return { commands: [`sylo task start --title "Receipt" --brief "${BRIEF}"`] };
      }
      task = results.at(-1)?.match(/never for them: (\S+)/)?.[1] ?? task;
      return { text: ["On it."] };
    });
    // The run held at its first step, before the restart and again after it, so it is still running when the object wakes.
    const work = scriptedModel([
      { commands: ["sylo time now"], hold: working.promise },
      { commands: ["sylo time now"], hold: working.promise },
      { text: ["Found it."] },
    ]);
    model.streamFn = splitModel(conversation, work);
    const { device, name, who } = await person();
    device.send({ type: "send", clientMessageId: "ask", text: "Find my receipt" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "On it.", WAIT_MS);
    expect(task).not.toBe("");
    // As an older build left it: the words in the clear, and no sealed record.
    await runInDurableObject(syloStub(env, name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM checkpoints WHERE key = ?", `task-words:${task}`);
      state.storage.kv.put(`task-asks:${task}`, [ASKED]);
      state.storage.kv.put(`task-heard:${task}`, [{ text: STEERED, origin: "typed", seq: 3 }]);
    });
    await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await unlocked(who);
    await vi.waitFor(
      async () => {
        const kept = await runInDurableObject(syloStub(env, name), (_instance, state) =>
          state.storage.sql.exec("SELECT count(*) AS count FROM checkpoints WHERE key = ?", `task-words:${task}`).one(),
        );
        expect(kept.count).toBe(1);
        expect(leaked(await dumpOf(name))).toEqual([]);
      },
      { timeout: WAIT_MS },
    );
    working.resolve();
    await drainTasks(name);
  });
});
