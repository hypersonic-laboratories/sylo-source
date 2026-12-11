// The scripted host's list of models (client protocol, rule 1044): what renders and the New session sheet show of a computer's own models.
import { describe, expect, it } from "vitest";

import { createFixture, FIXTURE_MODELS } from "./fixture";
import { HARNESSES } from "./harness";
import { modelChoices } from "./models";

describe("the scripted host's models", () => {
  it("lists a one-million-token Opus among them, for a Mac that is online", async () => {
    const source = createFixture("few", { hold: true });
    const host = source.snapshot().hosts[0];
    expect(host?.online).toBe(true);
    const models = await source.models(host?.id ?? "");
    expect(models).toEqual(FIXTURE_MODELS);
    expect(models?.some((model) => model.value === "opus[1m]")).toBe(true);
    source.dispose();
  });

  it("lists none for a Mac whose program lists no models, so the sheets show what they show with no list", async () => {
    const source = createFixture("chips", { hold: true, noModels: true });
    expect(await source.models(source.snapshot().hosts[0]?.id ?? "")).toBeUndefined();
    source.dispose();
  });

  it("lists none for a Mac that is not there or is offline, so the sheet offers the fixed three", async () => {
    const offline = createFixture("offline", { hold: true });
    expect(await offline.models(offline.snapshot().hosts[0]?.id ?? "")).toBeUndefined();
    expect(await offline.models("host-unknown")).toBeUndefined();
    expect(modelChoices(undefined, HARNESSES.claude.models).map((choice) => choice.id)).toEqual(["", "opus", "sonnet", "haiku"]);
    offline.dispose();
  });
});
