// The words each limit of a pod app is told in, and the making guide's numbers: both read the limits the code keeps, so neither can say another number.

import { LAB_SKILLS } from "@sylo/loop/mode-skills";
import { APP_ERROR_CODES } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it } from "vitest";
import { RUN_LIMITS, SERVER_CODES, SERVER_WORDS } from "./limits.ts";
import { NET_CALLS_A_DAY, NET_CALLS_A_MINUTE, NET_TEXT_MAX } from "./net.ts";

describe("the limits a pod app meets", () => {
  it("each have a wire code from the fixed set, and words that are a sentence, never the bare code", () => {
    for (const [code, wire] of Object.entries(SERVER_CODES)) {
      expect(APP_ERROR_CODES, code).toContain(wire);
      expect(SERVER_WORDS[code as keyof typeof SERVER_CODES], code).toMatch(/^[A-Z].+\.$/u);
      expect(APP_ERROR_CODES as readonly string[], code).not.toContain(code);
    }
  });

  it("are the numbers the making guide gives", () => {
    const guide = LAB_SKILLS.making?.find((each) => each.id === "create-an-app")?.body ?? "";
    expect(guide).toContain(`a JSON answer over ${NET_TEXT_MAX / 1024} KiB`);
    expect(guide).toContain(
      `${RUN_LIMITS.fetches} fetches, ${RUN_LIMITS.wallMs / 1000} seconds or an answer of at most ${RUN_LIMITS.resultBytes / 1024} KiB a run`,
    );
    expect(guide).toContain(`${NET_CALLS_A_DAY} fetches a day`);
    expect(SERVER_WORDS.fetch_minute).toContain(`${NET_CALLS_A_MINUTE} fetches this minute`);
  });
});
