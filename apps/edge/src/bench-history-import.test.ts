// biome-ignore-all lint/security/noSecrets: ids and copy written out, which only look random.
// The bench's history import against the real edge code, in workerd with a scripted model: a body the terminal client's `--import-history` makes of a history file
// (`fixtures/bench-history.json`: the file, and the body `tools/chat`'s own test holds its code to), sent as that client sends it (the protocol session's
// `importPaste` with `history: true`, on a connection whose welcome settled `history_import`) from a dev user's device on a plaintext Sylo, is taken whole, replayed
// day by day by the reading model, and ends done with its facts dated by the day each message was said. The other side's words reach the model only as the
// context of the person's message that follows them, and no fact is made of them.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame, SourceFrame, SourceImportResultFrame } from "@sylo/protocol/client/frames";
import { parseHistory } from "@sylo/protocol/client/history";
import { ChatSession, type Step } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import kept from "./fixtures/bench-history.json" with { type: "json" };
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { apart } from "./test-label.ts";

interface Guard {
  readonly record?: (usd: number, calls?: number) => void;
}

const wire = vi.hoisted(() => ({ label: undefined as ((guard: Guard | undefined) => LabelModel) | undefined }));
// The reading, background and turn models of the import are all the scripted one, each on the guard it was built with (the import's own); no check model, no
// page writer and no turn model, so the replay goes from its reading straight to its end.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => undefined,
  toolModel: () => undefined,
  checkModel: () => undefined,
  writerModel: () => undefined,
  callModel: () => undefined,
  logModelCall: () => undefined,
  labelModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: Guard | undefined) => apart(wire.label?.(guard)),
}));

void env;

interface Asked {
  readonly seq: number;
  readonly person_said: string;
  readonly sylo_said?: string;
  readonly date?: string;
}

const COST = 0.0003;

/** A scripted reading: a fact for each message that says "I enjoy X.", quoted from it; each call booked on the import's guard as a real one is. */
function scripted(): { readonly model: (guard: Guard | undefined) => LabelModel; readonly asked: Asked[][] } {
  const asked: Asked[][] = [];
  const model =
    (guard: Guard | undefined): LabelModel =>
    async (request): Promise<LabelAnswer> => {
      const block = request.user.match(/<messages>\n(.*?)\n<\/messages>/su)?.[1];
      if (block === undefined) {
        return { costUsd: 0 };
      }
      const messages = JSON.parse(block) as Asked[];
      asked.push(messages);
      guard?.record?.(COST, 1);
      const ops = messages.flatMap((message) => {
        const said = message.person_said.match(/I enjoy ([^.]+)\./u);
        return said === null
          ? []
          : [{ op: "add", seq: message.seq, text: `You enjoy ${said[1]}.`, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote: said[0] }];
      });
      return { text: JSON.stringify({ ops }), costUsd: COST };
    };
  return { model, asked };
}

/** The frames a step asks the connection to send, sent as they are: the session's own wire. */
function apply(device: Device, step: Step): void {
  for (const frame of step.frames) {
    device.sendText(typeof frame === "string" ? frame : new TextDecoder().decode(frame));
  }
}

/** A protocol session over the test device, as the terminal client holds one: every frame the device is sent is heard by it. */
async function openSession(device: Device): Promise<{ readonly session: ChatSession; pump(): void }> {
  let ids = 0;
  const newId = (): string => {
    ids += 1;
    return `bench-op-${ids}`;
  };
  const session = new ChatSession({ afterSeq: 0, newId, caps: ["history_import"] });
  let heard = 0;
  const pump = (): void => {
    for (; heard < device.texts.length; heard += 1) {
      apply(device, session.received(device.texts[heard] ?? ""));
    }
  };
  apply(device, session.connected());
  await vi.waitFor(() => {
    pump();
    if (!session.isOpen || session.isSyncing) {
      throw new Error("not open yet");
    }
  });
  return { session, pump };
}

const sourceOf = (device: Device, source: string): SourceFrame | undefined =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "source" && frame.source === source ? [frame] : [])).at(-1);

const opened = new Map<string, Device>();

describe("a history the terminal client brings in", () => {
  afterEach(async () => {
    // Whatever a test left of an import ends here, under its own model: the words deleted stops a replay.
    for (const [user, device] of opened) {
      const made = device.arrivals.flatMap(({ frame }) => (frame.type === "source_import_result" && frame.source !== undefined ? [frame] : []));
      for (const each of made) {
        device.send({ type: "source_delete", opId: `del-${each.source}`, store: each.store ?? "", source: each.source ?? "" });
        await device.until((frame) => frame.type === "note_result" && frame.opId === `del-${each.source}`);
      }
      void user;
    }
    opened.clear();
    wire.label = undefined;
  }, 20_000);

  it("is taken whole from a dev user's device that said history_import, replayed by the reading model, and ends done with facts dated by their messages' days", async () => {
    const user = "bench-history-user";
    const reading = scripted();
    wire.label = reading.model;
    const device = await connect(user);
    opened.set(user, device);
    const { session, pump } = await openSession(device);

    // The welcome settled the capability for this connection: no flag, no account and no onboarding stands between a dev user's device and a deep import.
    const welcome = device.arrivals.map(({ frame }) => frame).find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
    expect(welcome?.minor).toBe(CAPS_MINOR);
    expect(welcome?.caps).toContain("history_import");
    expect(session.takesHistoryImport).toBe(true);

    // As the client's `HistoryImport` sends it: one import, the body in its parts, `history: true`.
    const parsed = parseHistory(kept.body);
    expect(parsed.ok && parsed.header).toEqual({ history: 1, from: "file", messages: 5, conversations: 3 });
    apply(
      device,
      session.importPaste("BENCHHISTORYIMPORT0001", { from: "file", recognised: "sure", text: kept.body, history: true, window: { first: 1, count: 500 } }),
    );
    const result = (await device.until((frame) => frame.type === "source_import_result", 20_000)).frame as SourceImportResultFrame;
    expect(result).toMatchObject({ outcome: "done", received: 1 });
    const source = result.source ?? "";
    expect(source).not.toBe("");
    pump();

    // The replay runs on the object's alarm, a slice at a time, until the source says the reading is done.
    await vi.waitFor(
      async () => {
        if (sourceOf(device, source)?.extraction?.state !== "done") {
          await runInDurableObject(syloStub(env, user), (instance) => instance.alarm());
        }
        if (sourceOf(device, source)?.extraction?.state !== "done") {
          throw new Error("still reading");
        }
      },
      { timeout: 60_000, interval: 50 },
    );
    const extraction = sourceOf(device, source)?.extraction;
    expect(extraction).toMatchObject({ state: "done", facts: 4, history: { phase: "done", from: "2023-05-20", to: "2023-05-22", messages: 5, read: 5 } });
    expect(extraction?.chunks).toBe(3);

    // Three units (a conversation's lines on one day): one call each, on the import's own allowance.
    expect(reading.asked).toHaveLength(3);
    expect(reading.asked.map((messages) => messages.map((message) => message.person_said))).toEqual([
      ["I enjoy hiking the coast path.", "Mostly the stretch past the lighthouse. I enjoy birdwatching there too."],
      ["I enjoy baking sourdough.", "What time does the pharmacy close?"],
      ["I enjoy slow mornings."],
    ]);
    // The other side's words are the context of the person's message that follows them, and nothing else of them is shown.
    expect(reading.asked[0]?.[1]?.sylo_said).toBe("The coast path is lovely in May. Which stretch do you walk most?");
    expect(reading.asked[1]?.[0]?.sylo_said).toBe("Welcome back. What can I help with?");
    expect(JSON.stringify(reading.asked)).not.toContain("Bring binoculars");

    // The facts are the person's, each dated by the day its message was said, not the day it was brought in.
    const notes = await runInDurableObject(syloStub(env, user), (_instance, state) => new PlainStore(state.storage, "local").notes.list({ limit: 100 }));
    const imported = notes.filter((note) => note.text.startsWith("You enjoy "));
    expect(imported.map((note) => [note.text, note.day]).sort()).toEqual([
      ["You enjoy baking sourdough.", "2023-05-22"],
      ["You enjoy birdwatching there too.", "2023-05-20"],
      ["You enjoy hiking the coast path.", "2023-05-20"],
      ["You enjoy slow mornings.", "2023-05-22"],
    ]);
    expect(JSON.stringify(notes)).not.toContain("coast path is lovely");
    // The replay's own record of itself is gone with its end, and the body it read is still the source's.
    const left = await runInDurableObject(syloStub(env, user), (_instance, state) => [
      state.storage.kv.get("imports.history") === undefined,
      new PlainStore(state.storage, "local").sources.bodies.body(source) === kept.body,
    ]);
    expect(left).toEqual([true, true]);
  }, 90_000);

  it("is refused before anything is kept when the body is not as the format holds it, with a code the client says", async () => {
    const user = "bench-history-bad";
    wire.label = scripted().model;
    const device = await connect(user);
    opened.set(user, device);
    const { session } = await openSession(device);
    const lines = kept.body.split("\n");
    // A line later than the one after it: the body is turned away whole.
    [lines[1], lines[5]] = [lines[5] ?? "", lines[1] ?? ""];
    apply(device, session.importPaste("BENCHHISTORYIMPORT0002", { from: "file", recognised: "sure", text: lines.join("\n"), history: true }));
    const result = (await device.until((frame) => frame.type === "source_import_result", 20_000)).frame as SourceImportResultFrame;
    expect(result).toMatchObject({ outcome: "refused", code: "refused" });
    expect(await runInDurableObject(syloStub(env, user), (_instance, state) => new PlainStore(state.storage, "local").sources.count())).toBe(0);
  }, 30_000);
});
