import { INSTRUCTION_WRITER_INSTRUCTION } from "@sylo/loop/instruction-writer";
import { describe, expect, it } from "vitest";
import type { ModelEnv } from "./config.ts";
import { instructionWriterFromEnv, instructionWriterOf } from "./instruction-writer.ts";
import type { SpendGuard } from "./spend.ts";

const input = { rows: ["Always book me aisle seats."], turns: [{ from: "person" as const, text: "book me a seat" }], message: "change it to window seats" };

describe("the instruction writer's call", () => {
  it("is undefined with no background model configured", () => {
    expect(instructionWriterFromEnv({}, undefined, undefined)).toBeUndefined();
    expect(instructionWriterOf(undefined)).toBeUndefined();
  });

  it("asks its own instruction with the request as data, and an empty answer is no answer", async () => {
    const seen: { instruction: string; text: string }[] = [];
    const writer = instructionWriterOf(async (instruction, text) => {
      seen.push({ instruction, text });
      return seen.length === 1 ? ' {"act":"none"} ' : "  ";
    });
    if (writer === undefined) {
      throw new Error("the writer is built over an ask");
    }
    await expect(writer(input, new AbortController().signal)).resolves.toBe('{"act":"none"}');
    await expect(writer(input, new AbortController().signal)).resolves.toBeUndefined();
    expect(seen[0]?.instruction).toBe(INSTRUCTION_WRITER_INSTRUCTION);
    expect(seen[0]?.text).toContain('<message>\n"change it to window seats"\n</message>');
  });

  it("goes through quickAnswer: a refusing guard makes no request and yields undefined", async () => {
    const env: ModelEnv = { MODEL_BASE_URL: "https://models.example/api/v1", OPENROUTER_API_KEY: "sk-test", MODEL_ID: "example/model" };
    const requests: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => {
      requests.push(String(url));
      throw new Error("no network in a test");
    }) as typeof fetch;
    try {
      const refusing: SpendGuard = { allows: () => false, record: () => undefined };
      const refused = instructionWriterFromEnv(env, undefined, refusing);
      if (refused === undefined) {
        throw new Error("the writer is built where the model is configured");
      }
      await expect(refused(input, new AbortController().signal)).resolves.toBeUndefined();
      expect(requests).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
