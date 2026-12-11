import { describe, expect, it } from "vitest";

import { modelInLanguage } from "./feed-language.ts";
import type { Message } from "./model/contract.ts";
import { languageForPrompt } from "./profile.ts";
import type { ToolModel } from "./turn-host.ts";

const messages: Message[] = [
  { role: "system", content: "You write one post.", timestamp: 1 },
  { role: "user", content: "<item>x</item>", timestamp: 1 },
];

function wrap(model: ToolModel, language: () => string | undefined): ToolModel {
  const wrapped = modelInLanguage(model, language);
  if (wrapped === undefined) {
    throw new Error("no model");
  }
  return wrapped;
}

function recorded() {
  const seen: (readonly Message[])[] = [];
  const model = (async (sent: readonly Message[]) => {
    seen.push(sent);
    return { role: "assistant", content: [], stopReason: "stop", timestamp: 1 };
  }) as unknown as ToolModel;
  return { seen, model };
}

describe("the Feed's model calls in the person's language", () => {
  it.each(["ko", "es"])("add one line naming %s to the system message and touch nothing else", async (code) => {
    const { seen, model } = recorded();
    await wrap(model, () => code)(messages, { maxTokens: 10 });
    const system = seen[0]?.[0];
    expect(system?.role === "system" && typeof system.content === "string" ? system.content : "").toMatch(
      /^You write one post\.\n\nThe person reads (Korean|Spanish); write to them in it/u,
    );
    expect(seen[0]?.[1]).toBe(messages[1]);
    expect(messages[0]).toMatchObject({ content: "You write one post." });
  });

  it.each([undefined, "en", "zz9", "not a tag"])("adds nothing for %s", async (code) => {
    const { seen, model } = recorded();
    await wrap(model, () => code)(messages, { maxTokens: 10 });
    expect(seen[0]).toBe(messages);
  });

  it("adds nothing outside the lab mode, and never reads the language there", async () => {
    const { seen, model } = recorded();
    await wrap(model, () =>
      languageForPrompt(false, () => {
        throw new Error("read");
      }),
    )(messages, { maxTokens: 10 });
    expect(seen[0]).toBe(messages);
  });

  it("reads the language at each call, and is nothing where there is no model", async () => {
    const { seen, model } = recorded();
    let code: string | undefined;
    const wrapped = wrap(model, () => code);
    await wrapped(messages, { maxTokens: 10 });
    code = "ko";
    await wrapped(messages, { maxTokens: 10 });
    expect(seen[0]).toBe(messages);
    expect(seen[1]).not.toBe(messages);
    expect(modelInLanguage(undefined, () => "ko")).toBeUndefined();
  });
});
