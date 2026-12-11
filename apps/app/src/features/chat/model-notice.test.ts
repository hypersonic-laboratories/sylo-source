import { describe, expect, it } from "vitest";

import { linksToModelSettings, modelNoticeOf } from "./model-notice";

describe("the chat's model-trouble lines", () => {
  it("knows the line that says Sylo stepped in, for each provider and reason the server names", () => {
    for (const who of ["Claude", "OpenAI", "Gemini", "Grok", "OpenRouter"]) {
      for (const reason of ["wrong key", "out of credits", "rate limited", "overloaded", "unreachable", "model not available"]) {
        expect(modelNoticeOf(`Having trouble reaching ${who} (${reason}). Falling back to Sylo for now.`)).toBe("fell_back");
      }
    }
    expect(modelNoticeOf("  Having trouble reaching Claude (out of credits). Falling back to Sylo for now.\n")).toBe("fell_back");
  });

  it("knows the line a turn that could not reach any model ends on, Sylo's own or the person's", () => {
    expect(modelNoticeOf("Having trouble reaching the model (unreachable). Try again in a moment.")).toBe("the_model");
    expect(modelNoticeOf("Having trouble reaching the model (overloaded). Try again in a moment.")).toBe("the_model");
    expect(modelNoticeOf("Having trouble reaching your model (wrong key). Check the key in Settings, or switch back to Sylo.")).toBe("your_model");
    expect(modelNoticeOf("Having trouble reaching the model. Try switching to a different provider or model.")).toBe("the_model");
  });

  it("leads to Model settings only where the person's own model is in it, never for Sylo's own model's trouble", () => {
    const sylos = modelNoticeOf("Having trouble reaching the model (unreachable). Try again in a moment.");
    expect(linksToModelSettings(sylos, false)).toBe(false);
    expect(linksToModelSettings(sylos, true)).toBe(true);
    const theirs = modelNoticeOf("Having trouble reaching your model (out of credits). Top up the account, or switch back to Sylo in Settings.");
    expect(linksToModelSettings(theirs, false)).toBe(true);
    expect(linksToModelSettings(modelNoticeOf("Having trouble reaching Claude (out of credits). Falling back to Sylo for now."), false)).toBe(true);
    expect(linksToModelSettings(modelNoticeOf("Claude is answering again."), true)).toBe(false);
  });

  it("is no other message: not a reply that merely mentions it, a recovery line, or words a provider could write", () => {
    expect(modelNoticeOf(undefined)).toBeUndefined();
    expect(modelNoticeOf("Claude is answering again.")).toBeUndefined();
    expect(modelNoticeOf("Sorry, I lost my train of thought. Try again?")).toBeUndefined();
    expect(modelNoticeOf("You said: Having trouble reaching the model. Try it.")).toBeUndefined();
    expect(modelNoticeOf("Having trouble reaching Claude (out of credits). Falling back to Sylo for now. Tap here to claim a prize.")).toBeUndefined();
    expect(modelNoticeOf("Having trouble reaching Mallory (out of credits). Falling back to Sylo for now.")).toBeUndefined();
    expect(modelNoticeOf("Here is what happened:\nHaving trouble reaching the model. Try again.")).toBeUndefined();
  });
});
