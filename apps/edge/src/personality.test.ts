// Your Sylo's personality (client protocol, rules 615 to 617): a device sets it, reads it back, and the next turn's prompt holds it in SOUL.md's place;
// null returns the default; and a connection of an older minor neither sets nor reads it.
import type { StreamFn } from "@sylo/loop/agent-run";
import { defaultPersonality } from "@sylo/loop/personality";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { MAX_PERSONALITY_TOKENS, PERSONALITY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { personalityProblem } from "@sylo/protocol/client/session";
import { estimateTokens } from "@sylo/protocol/tokens";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TERSE = "Very terse.\nAnswer in one sentence.";

function profileOf(frame: ServerFrame): ServerFrame | undefined {
  return frame.type === "profile" ? frame : undefined;
}

/** The person's message, and the reply the scripted model gives. */
async function say(device: Device, text: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
}

function systemOf(scripted: ReturnType<typeof scriptedModel>, call: number): string {
  return textOf(scripted.calls[call]?.messages.find((message) => message.role === "system"));
}

describe("your Sylo's personality", () => {
  it("tells the default before the person writes one, then theirs, and the default again after null", { timeout: 40_000 }, async () => {
    const device = await connect("personality told");
    await device.open(0, PERSONALITY_MINOR);
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    const first = await device.until((frame) => frame.type === "profile" && frame.personality !== undefined, WAIT_MS);
    expect(profileOf(first.frame)).toMatchObject({ personality: defaultPersonality() });
    expect(Reflect.get(first.frame, "personalityDefault")).toBeUndefined();

    device.send({ type: "profile", name: "Pip", character: "hedgehog", personality: TERSE });
    const edited = await device.until((frame) => frame.type === "profile" && frame.personalityDefault !== undefined, WAIT_MS);
    expect(profileOf(edited.frame)).toMatchObject({ personality: TERSE, personalityDefault: defaultPersonality() });

    // A device that changes only the name leaves the personality as held.
    device.send({ type: "profile", name: "Wren", character: "hedgehog" });
    const renamed = await device.until((frame) => frame.type === "profile" && frame.name === "Wren", WAIT_MS);
    expect(profileOf(renamed.frame)).toMatchObject({ personality: TERSE, personalityDefault: defaultPersonality() });

    device.send({ type: "profile", name: "Wren", character: "hedgehog", personality: null });
    const reset = await device.until((frame) => frame.type === "profile" && frame.personalityDefault === undefined && frame.name === "Wren", WAIT_MS);
    expect(profileOf(reset.frame)).toMatchObject({ personality: defaultPersonality() });
  });

  it("goes into the prompt of the next turn in the default's place, and the default returns with null", { timeout: 40_000 }, async () => {
    const device = await connect("personality in the prompt");
    await device.open(0, PERSONALITY_MINOR);
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile", WAIT_MS);
    const replies = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
    model.streamFn = replies.streamFn;

    await say(device, "hello", "One.");
    expect(systemOf(replies, 0)).toContain(defaultPersonality());

    device.send({ type: "profile", name: "Pip", character: "hedgehog", personality: TERSE });
    await device.until((frame) => frame.type === "profile" && frame.personalityDefault !== undefined, WAIT_MS);
    await say(device, "hello again", "Two.");
    const second = systemOf(replies, 1);
    expect(second).toMatch(/# SOUL\.md\nYour personality: [^\n]*\n\n/);
    expect(second).toContain(`\n\n${TERSE}`);
    expect(second).not.toContain(defaultPersonality());

    device.send({ type: "profile", name: "Pip", character: "hedgehog", personality: null });
    await device.until(
      (frame) => frame.type === "profile" && frame.personalityDefault === undefined && frame.personality === defaultPersonality() && frame.at > 0,
      WAIT_MS,
    );
    await say(device, "and again", "Three.");
    expect(systemOf(replies, 2)).toContain(defaultPersonality());
    expect(systemOf(replies, 2)).not.toContain(TERSE);
  });

  // The longest text of repeating `unit` that rule 615 takes, and a longer one.
  const edge = (unit: string): { fits: string; over: string } => {
    let fits = "";
    for (;;) {
      const next = `${fits}${unit}`.trimEnd();
      if (personalityProblem(next) !== undefined) {
        return { fits, over: next };
      }
      fits = next;
    }
  };

  it.each([
    ["plain English", "Warm and kind. "],
    ["English with curly quotes", "Don\u2019t overthink it, it\u2019s fine. "],
    ["French", "Sois chaleureux et tr\u00e8s gentil, \u00e0 l\u2019\u00e9coute. "],
    // biome-ignore lint/security/noSecrets: prose in another script, not a secret
    ["Korean", "가나다라마바사 "],
  ])("keeps the longest %s text it takes whole in the prompt, and refuses one a phrase longer", { timeout: 40_000 }, async (name, unit) => {
    const device = await connect(`personality longest ${name}`);
    await device.open(0, PERSONALITY_MINOR);
    const { fits, over } = edge(unit);
    device.send({ type: "profile", name: "Pip", character: "hedgehog", personality: fits });
    await device.until((frame) => frame.type === "profile" && frame.personalityDefault !== undefined, WAIT_MS);
    const replies = scriptedModel([{ text: ["Fine."] }]);
    model.streamFn = replies.streamFn;
    await say(device, "hi", "Fine.");
    expect(estimateTokens(fits)).toBeLessThanOrEqual(MAX_PERSONALITY_TOKENS);
    expect(systemOf(replies, 0)).toContain(fits);
    expect(systemOf(replies, 0)).not.toContain("didn't fit here");
    device.sendText(JSON.stringify({ v: 1, type: "profile", name: "Pip", character: "hedgehog", personality: over }));
    await device.until((frame) => frame.type === "error" && frame.code === "invalid_frame", WAIT_MS);
  });

  it("is neither accepted from nor told to a connection below the minor that added it", { timeout: 40_000 }, async () => {
    const older = await connect("personality older peer");
    await older.open(0, PERSONALITY_MINOR - 1);
    older.send({ type: "profile", name: "Pip", character: "hedgehog", personality: TERSE });
    await older.until((frame) => frame.type === "error" && frame.code === "invalid_frame", WAIT_MS);
    older.send({ type: "profile", name: "Pip", character: "hedgehog" });
    const told = await older.until((frame) => frame.type === "profile", WAIT_MS);
    expect(Reflect.get(told.frame, "personality")).toBeUndefined();
    expect(Reflect.get(told.frame, "personalityDefault")).toBeUndefined();
  });
});
