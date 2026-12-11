import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import type { PictureInput, Pictures } from "../context.ts";
import { session } from "./session.fixture.ts";

// biome-ignore lint/security/noSecrets: an example picture id, not a secret
const ID = "k3J9x0Qm1uV2aB7cD4eF5g";

function recording(): Pictures & { readonly asked: PictureInput[] } {
  const asked: PictureInput[] = [];
  return {
    asked,
    make: async (input) => {
      asked.push(input);
      return { id: ID, width: 1024, height: 1024 };
    },
  };
}

describe("sylo image make", () => {
  test("makes a picture and says where the person sees it, without echoing the prompt", async () => {
    const pictures = recording();
    const run = session({ pictures });
    const shown = await run.run('sylo image make --prompt "A hedgehog reading a newspaper"');
    expect(shown).toBe(`Made picture #${ID}, 1024x1024. The person sees it under your next message.`);
    expect(pictures.asked).toEqual([{ prompt: "A hedgehog reading a newspaper", shape: "square" }]);
  });

  test("passes the picture to change, the shape and a # in front of the id", async () => {
    const pictures = recording();
    const run = session({ pictures });
    await run.run(`sylo image make --from "#${ID}" --shape wide --prompt "Make it night"`);
    expect(pictures.asked).toEqual([{ prompt: "Make it night", from: ID, shape: "wide" }]);
  });

  test("refuses an empty prompt, a bad id and an unknown shape before anything is made", async () => {
    const pictures = recording();
    const run = session({ pictures });
    expect(await run.run('sylo image make --prompt "   "')).toContain("invalid_flag_value");
    expect(await run.run('sylo image make --from "not an id" --prompt "x"')).toContain("invalid_flag_value");
    expect(await run.run('sylo image make --shape round --prompt "x"')).toContain("invalid_flag_value");
    expect(pictures.asked).toEqual([]);
  });

  test("says pictures can't be made where a host makes none", async () => {
    const run = session({});
    expect(await run.run('sylo image make --prompt "A cat"')).toContain("Pictures can't be made here.");
  });

  test("passes a refusal of the host on in its own words", async () => {
    const pictures: Pictures = {
      make: async () => {
        throw new CommandError({ code: "limit_reached", message: "The person's Sparks for this week are used up, so no picture now." });
      },
    };
    const run = session({ pictures });
    const shown = await run.run('sylo image make --prompt "A cat"');
    expect(shown).toContain("limit_reached");
    expect(shown).toContain("Sparks for this week");
  });
});
