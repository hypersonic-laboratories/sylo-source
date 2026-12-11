import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import { type Chat, NO_CHAT } from "../context.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";

/** A turn's conversation that skips a step the way the guided start does, and records what it was asked. */
function chatSkipping(outcome: "done" | "settled" | "no_onboarding"): Chat & { readonly skipped: string[] } {
  const skipped: string[] = [];
  return {
    ...NO_CHAT,
    skipped,
    skipOnboarding: async (step) => {
      skipped.push(step);
      return outcome;
    },
  };
}

describe("sylo chat skip", () => {
  test("skips the step it names, and says the next thing is said for it", async () => {
    const chat = chatSkipping("done");
    const run = session({ chat });
    expect(await run.run("sylo chat skip --step email")).toBe("Skipped. The next thing is said for you: write nothing about it.");
    expect(await run.run("sylo chat skip --step import")).toBe("Skipped. The next thing is said for you: write nothing about it.");
    expect(chat.skipped).toEqual(["email", "import"]);
  });

  test("says when nothing changed, as the server answered", async () => {
    expect(await session({ chat: chatSkipping("settled") }).run("sylo chat skip --step email")).toBe(
      "That step isn't waiting on them now, so nothing changed.",
    );
    expect(await session({ chat: chatSkipping("no_onboarding") }).run("sylo chat skip --step email")).toBe(
      "They aren't being guided through getting started, so nothing changed.",
    );
  });

  test("needs a step, and only the two it offers", async () => {
    const chat = chatSkipping("done");
    const run = session({ chat });
    expect(await run.run("sylo chat skip")).toContain("error");
    expect(await run.run("sylo chat skip --step autonomy")).toContain("error");
    expect(chat.skipped).toEqual([]);
  });

  test("is refused outside a turn the person wrote in, as the turn says", async () => {
    const run = session({
      chat: {
        ...NO_CHAT,
        skipOnboarding: async () => {
          throw new CommandError({ code: "not_allowed", message: "Only a turn answering the person's own message skips a step of getting started." });
        },
      },
    });
    expect(await run.run("sylo chat skip --step email")).toBe(
      "error not_allowed: Only a turn answering the person's own message skips a step of getting started.",
    );
    expect(await session({ chat: NO_CHAT }).run("sylo chat skip --step email")).toContain("error");
  });

  test("is a write action with one required flag, beside the chat commands and not a namespace of its own, which the index has no room for", () => {
    const definition = COMMAND_LINE.catalog.actions.find((action) => action.namespace === "chat" && action.action === "skip");
    expect(definition?.gate).toBe("write");
    expect(
      definition?.flags?.map((flag) => ({
        name: flag.name,
        ...("required" in flag ? { required: flag.required } : {}),
        ...("values" in flag ? { values: flag.values } : {}),
      })),
    ).toEqual([{ name: "step", required: true, values: ["email", "import"] }]);
    expect(COMMAND_LINE.catalog.actions.filter((action) => action.namespace === "chat").map((action) => action.action)).toEqual([
      "react",
      "reply",
      "act",
      "skip",
      "file",
      "ask",
    ]);
  });
});
