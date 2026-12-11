import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import type { VideoInput, Videos } from "../context.ts";
import { session } from "./session.fixture.ts";

// biome-ignore lint/security/noSecrets: an example picture id, not a secret
const PICTURE = "k3J9x0Qm1uV2aB7cD4eF5g";
const CLIP = "fAAAAAAAAAAAAAAAAAAAA1";

function recording(): Videos & { readonly asked: VideoInput[] } {
  const asked: VideoInput[] = [];
  return {
    asked,
    make: async (input) => {
      asked.push(input);
      return { id: CLIP, seconds: 5 };
    },
  };
}

describe("sylo video make", () => {
  test("makes a clip and says where the person finds it, without echoing the prompt", async () => {
    const videos = recording();
    const run = session({ videos });
    const shown = await run.run('sylo video make --prompt "A paper boat on a rainy street"');
    expect(shown).toBe(`Made clip #${CLIP}, 5 seconds. It is in the person's Files.`);
    expect(videos.asked).toEqual([{ prompt: "A paper boat on a rainy street", shape: "wide" }]);
  });

  test("passes the picture to bring to life (a # in front of the id is dropped), the shape and the style", async () => {
    const videos = recording();
    const run = session({ videos });
    await run.run(`sylo video make --from "#${PICTURE}" --shape tall --style claymation --prompt "The dog wags its tail"`);
    expect(videos.asked).toEqual([{ prompt: "The dog wags its tail", from: PICTURE, shape: "tall", style: "claymation" }]);
  });

  test("refuses an empty prompt, a bad id, a list of ids, an unknown shape and an unknown style before anything is made", async () => {
    const videos = recording();
    const run = session({ videos });
    expect(await run.run('sylo video make --prompt "   "')).toContain("invalid_flag_value");
    expect(await run.run('sylo video make --from "not an id" --prompt "x"')).toContain("invalid_flag_value");
    expect(await run.run(`sylo video make --from "${PICTURE},${PICTURE}" --prompt "x"`)).toContain("invalid_flag_value");
    expect(await run.run('sylo video make --shape round --prompt "x"')).toContain("invalid_flag_value");
    expect(await run.run('sylo video make --style gothic --prompt "x"')).toContain("invalid_flag_value");
    expect(videos.asked).toEqual([]);
  });

  test("says clips can't be made where a host makes none", async () => {
    const run = session({});
    expect(await run.run('sylo video make --prompt "A cat"')).toContain("Clips can't be made here.");
  });

  test("passes a refusal of the host on in its own words", async () => {
    const videos: Videos = {
      make: async () => {
        throw new CommandError({ code: "limit_reached", message: "The person's Sparks for this week are used up, so no clip now." });
      },
    };
    const run = session({ videos });
    const shown = await run.run('sylo video make --prompt "A cat"');
    expect(shown).toContain("limit_reached");
    expect(shown).toContain("Sparks for this week");
  });
});
