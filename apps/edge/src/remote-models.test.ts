// The models a linked computer's Claude Code offers (client protocol, rule 1044): `remote_models` against the real hosts core and the scripted code host.
import { describe, expect, it } from "vitest";
import { parseModels } from "./remote.ts";
import { CODE_OPS, MODELS_TEXT } from "./remote-fake-host.ts";
import { HOST, rig } from "./test-remote.ts";

const ask = { type: "remote_models", requestId: "rq-models", hostId: HOST } as const;

describe("asking a computer for its models", () => {
  it("answers with what the host lists, each model once, in the host's order", async () => {
    const r = await rig();
    const answer = await r.ask(ask);
    expect(answer).toEqual({
      type: "remote_model_list",
      requestId: "rq-models",
      hostId: HOST,
      models: [
        { value: "default", name: "Default (recommended)", description: "Use the default model" },
        { value: "opus[1m]", name: "Opus (1M context)", description: "For long work" },
        { value: "sonnet", name: "Sonnet" },
      ],
    });
    expect(r.fake.calls.filter((call) => call.op === "code_models")).toHaveLength(1);
  });

  it("asks the host each time: the host keeps its own answer, this keeps none", async () => {
    const r = await rig();
    await r.ask(ask);
    await r.ask({ ...ask, requestId: "rq-models-2" });
    expect(r.fake.calls.filter((call) => call.op === "code_models")).toHaveLength(2);
  });

  it("drops a line that does not read as a model and keeps the rest", async () => {
    const text = [
      "Models: 6",
      "- opus\tOpus\tThe most capable",
      "- bad value\tNope\t",
      "- -lead\tNope\t",
      "- two\tparts only",
      "- sonnet\tSonnet\tfine\textra column",
      "not a line at all",
      "- haiku\tHaiku\t",
      "",
    ].join("\n");
    const r = await rig({ models: text });
    const answer = await r.ask(ask);
    expect(answer).toMatchObject({
      type: "remote_model_list",
      models: [
        { value: "opus", name: "Opus" },
        { value: "haiku", name: "Haiku" },
      ],
    });
    expect(answer.type === "remote_model_list" ? answer.models : []).toHaveLength(2);
  });

  it("answers an empty list when the host lists none", async () => {
    const r = await rig({ models: "Models: 0\n" });
    expect(await r.ask(ask)).toEqual({ type: "remote_model_list", requestId: "rq-models", hostId: HOST, models: [] });
  });

  it("refuses a host that does not list the op, as unsupported, and calls nothing", async () => {
    const r = await rig({ ops: [...CODE_OPS] });
    expect(await r.ask(ask)).toEqual({ type: "remote_result", requestId: "rq-models", outcome: "refused", code: "unsupported" });
    expect(r.fake.calls).toEqual([]);
  });

  it("refuses a host that is not connected: offline", async () => {
    const r = await rig();
    expect(await r.ask({ ...ask, hostId: "other-mac" })).toEqual({ type: "remote_result", requestId: "rq-models", outcome: "refused", code: "offline" });
  });

  it("refuses with no keys held, and asks a device to sign in again", async () => {
    const r = await rig();
    r.keys = false;
    expect(await r.ask(ask)).toEqual({ type: "remote_result", requestId: "rq-models", outcome: "refused", code: "no_keys" });
    expect(r.rekeys.count).toBe(1);
    expect(r.fake.calls).toEqual([]);
  });
});

describe("the text of code_models", () => {
  it("reads the fake host's own list", () => {
    expect(parseModels(MODELS_TEXT).map((model) => model.value)).toEqual(["default", "opus[1m]", "sonnet"]);
  });

  it("keeps the characters a name may hold: a letter or digit first, then letters, digits and . _ - / : [ ]", () => {
    const values = ["claude-opus-5-5", "anthropic/claude-sonnet-4", "opus[1m]", "a.b_c:d", "9lives"];
    const text = values.map((value) => `- ${value}\tN\t`).join("\n");
    expect(parseModels(text).map((model) => model.value)).toEqual(values);
    for (const bad of ["", "-x", "_x", "a b", "a,b", "a'b", "a\\b", `a${"b".repeat(64)}`]) {
      expect(parseModels(`- ${bad}\tN\t`), JSON.stringify(bad)).toEqual([]);
    }
    expect(parseModels(`- ${"a".repeat(64)}\tN\t`)).toHaveLength(1);
  });

  it("keeps the last model when the host's trim took the tab of its empty description, and no other line with two columns", () => {
    expect(parseModels("Models: 2\n- opus\tOpus\tBest\n- haiku\tHaiku")).toEqual([
      { value: "opus", name: "Opus", description: "Best" },
      { value: "haiku", name: "Haiku" },
    ]);
    expect(parseModels("- haiku\tHaiku\n- opus\tOpus\tBest")).toEqual([{ value: "opus", name: "Opus", description: "Best" }]);
  });

  it("drops a repeat of a value and keeps no more than 20", () => {
    expect(parseModels("- a\tFirst\t\n- a\tSecond\t")).toEqual([{ value: "a", name: "First" }]);
    const many = Array.from({ length: 30 }, (_, index) => `- m${index}\tModel ${index}\t`).join("\n");
    const kept = parseModels(many);
    expect(kept).toHaveLength(20);
    expect(kept.at(-1)?.value).toBe("m19");
  });

  it("cuts a name to 60 and a description to 200 code points, and drops a line whose words hold a control or hidden character", () => {
    const [long] = parseModels(`- a\t${"n".repeat(80)}\t${"d".repeat(300)}`);
    expect([...(long?.name ?? "")]).toHaveLength(60);
    expect([...(long?.description ?? "")]).toHaveLength(200);
    const astral = parseModels(`- a\t${"😀".repeat(61)}\t`);
    expect([...(astral[0]?.name ?? "")]).toHaveLength(60);
    const esc = "\u001b";
    const override = "\u202e";
    expect(parseModels(`- a\tName${esc}[31m\t`)).toEqual([]);
    expect(parseModels(`- a\tName\t${override}evil`)).toEqual([]);
    expect(parseModels("- a\t \t")).toEqual([]);
  });

  it("keeps a name with no description as it is, and trims space around words", () => {
    expect(parseModels("- a\t  Opus  \t  Fast  ")).toEqual([{ value: "a", name: "Opus", description: "Fast" }]);
    expect(parseModels("- a\tOpus\t")).toEqual([{ value: "a", name: "Opus" }]);
  });
});
