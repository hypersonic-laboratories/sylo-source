// A sensitive note the person files or changes is recorded as their own change by id alone, and what is logged of it is its kind: `own.change`
// carries `kind=note`, whether it was recorded and the reason, and nothing else, and the record holds a kind, an id and a time, never a word of the note. End to end in
// workerd with a scripted model, in a lab account. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type Scripted, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const WAIT_MS = 20_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function setUp() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device };
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const answering = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

/** The `own.change` lines the spy took, whole. */
const changesOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith('{"event":"own.change"') ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

describe("a sensitive note's own change", { timeout: 120_000 }, () => {
  it("logs its kind, whether it was recorded and the reason, and nothing else; the record holds no word of it", async () => {
    const logged = vi.spyOn(console, "log");
    const { person, device } = await setUp();
    const replies: Scripted[] = [
      { commands: ['sylo note add --text "Dentist gum surgery consult Thu Nov 12 at 3 pm" --sensitive'] },
      { text: ["Kept private."] },
    ];
    const conversation = scriptedModel(replies);
    const intake = answering();
    model.streamFn = (modelArg, context, options) =>
      isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : conversation.streamFn(modelArg, context, options);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Make a sensitive note: dentist gum surgery consult Thu Nov 12 at 3 pm" });
    // the note the model kept has code's receipt line under its reply
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Kept private."), WAIT_MS);
    await idle(device);

    const changes = changesOf(logged);
    expect(changes.length).toBeGreaterThanOrEqual(1);
    for (const change of changes) {
      const { event, ...rest } = change;
      expect(event).toBe("own.change");
      expect(rest.kind).toBe("note");
      expect(Object.keys(rest).every((key) => ["kind", "recorded", "reason"].includes(key))).toBe(true);
    }
    expect(JSON.stringify(changes)).not.toMatch(/dentist|surgery|gum|3 pm|sensitive/iu);
    const held = await runInDurableObject(stubOf(person.name), (_instance, state) => state.storage.kv.get("own.changes"));
    for (const each of Array.isArray(held) ? (held as object[]) : []) {
      expect(Object.keys(each).sort()).toEqual(["at", "id", "kind"]);
    }
    expect(JSON.stringify(held ?? [])).not.toMatch(/dentist|surgery|gum/iu);
  });
});
