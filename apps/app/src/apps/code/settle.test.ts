// A pick the host now says the session is set to is applied and dropped: an alias pick (`opus`) and the full id the host reports (`claude-opus-5-5`) are one model.
import { beforeEach, describe, expect, it } from "vitest";

import { usePicks } from "./choices";
import { modelChoices, sameModel } from "./models";

const KEY = "r0000000000000001";
const choices = modelChoices(
  [
    { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5)" },
    { value: "opus", name: "Opus", description: "Opus 5.5 \u00b7 Best for everyday, complex tasks" },
    { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 \u00b7 Efficient for routine tasks" },
  ],
  [],
);
const same = (picked: string, reported: string | undefined) => sameModel(choices, picked, reported);

beforeEach(() => usePicks.setState({ by: {} }));

describe("settling a pick", () => {
  it("drops an alias pick once the host reports that model by its full id", () => {
    usePicks.getState().pick(KEY, { model: "opus" });
    usePicks.getState().settle(KEY, { model: "claude-opus-5-5" }, same);
    expect(usePicks.getState().by[KEY]).toBeUndefined();
  });

  it("keeps a pick of another model, and reads exactly when it is given no comparison", () => {
    usePicks.getState().pick(KEY, { model: "sonnet" });
    usePicks.getState().settle(KEY, { model: "claude-opus-5-5" }, same);
    expect(usePicks.getState().by[KEY]).toEqual({ model: "sonnet" });
    usePicks.setState({ by: {} });
    usePicks.getState().pick(KEY, { model: "opus" });
    usePicks.getState().settle(KEY, { model: "claude-opus-5-5" });
    expect(usePicks.getState().by[KEY]).toEqual({ model: "opus" });
  });
});
