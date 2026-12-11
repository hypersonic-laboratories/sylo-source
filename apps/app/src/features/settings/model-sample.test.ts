// The dev sample speaks the protocol's own shapes: every state it lays out is a frame the schema accepts, and the rows say what the server's would.
import { modelSettingsFrameSchema } from "@sylo/protocol/client/model";
import { afterEach, describe, expect, it, vi } from "vitest";

import { kv } from "../../state/storage";
import { chatgptOffered } from "./model-chatgpt";
import { bannerOf, connectionsOf } from "./model-connections";
import { SAMPLE_KEYS, SAMPLE_MODEL_STATES, startSampleModel } from "./model-sample";
import { useModel } from "./model-store";

vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("react", () => ({ useLayoutEffect: () => undefined }));

afterEach(() => {
  kv.clearAll();
  useModel.getState().reset();
});

describe("the model sample", () => {
  for (const state of SAMPLE_MODEL_STATES) {
    it(`lays out '${state}' as a frame the protocol accepts`, () => {
      startSampleModel(state);
      const held = useModel.getState().flow.held;
      if (state === "offline") return expect(held).toBeUndefined();
      expect(modelSettingsFrameSchema.safeParse(held).success, state).toBe(true);
    });
  }

  it("lists Sylo first, one chosen, and a connection in trouble with the server's words", () => {
    startSampleModel("trouble");
    const rows = connectionsOf(useModel.getState().flow.held);
    expect(rows.map((r) => r.id)).toEqual(["sylo", "anthropic", "openai"]);
    expect(rows.filter((r) => r.selected)).toHaveLength(1);
    expect(rows[2]).toMatchObject({ status: "key_expired", line: "Key expired" });
  });

  it("keeps the one fallback value in every state, and tells a problem it did not fall back when it is off", () => {
    startSampleModel("fallbackoff-trouble");
    const held = useModel.getState().flow.held;
    expect(held).toMatchObject({ fallback: false, problem: { kind: "no_money", fellBack: false } });
    startSampleModel("connected");
    expect(useModel.getState().flow.held).toMatchObject({ fallback: true });
  });

  it("lays out a provider that is no longer offered as a disconnected row, answering only while Fallback is off", () => {
    startSampleModel("unoffered");
    let rows = connectionsOf(useModel.getState().flow.held);
    expect(rows[1]).toMatchObject({ id: "anthropic", status: "disconnected", unoffered: true, selected: false });
    expect(rows[0]?.selected).toBe(true);
    // the person's choice is still the key: the banner says why Sylo's model is answering, not that it "couldn't reach" it
    expect(bannerOf(useModel.getState().flow.held, rows)?.text).toBe(
      "Claude isn’t available right now, so Sylo’s model is answering. Your key is kept for when it is.",
    );
    startSampleModel("unoffered-off");
    rows = connectionsOf(useModel.getState().flow.held);
    expect(rows[1]).toMatchObject({ id: "anthropic", status: "disconnected", unoffered: true, selected: true });
    expect(rows[0]?.selected).toBe(false);
  });

  it("lays out a ChatGPT connection as the person's choice that Sylo's model stands in for, and not available yet while its sign-in is closed", () => {
    for (const state of ["chatgpt-signedout", "chatgpt-noteligible", "chatgpt-limit", "chatgpt-limit-noreset"] as const) {
      startSampleModel(state);
      const held = useModel.getState().flow.held;
      const rows = connectionsOf(held);
      const chatgpt = rows.find((r) => r.id === "chatgpt");
      expect(chatgpt, state).toMatchObject({
        status: "disconnected",
        unoffered: true,
        selected: false,
        keepsChoice: true,
        account: "j•••@example.com",
        plan: "Plus",
      });
      // Sylo's model answers, honestly, and ChatGPT stays the chosen row
      expect(rows[0]?.selected, state).toBe(true);
      expect(held, state).toMatchObject({ use: "key", provider: "chatgpt", linkRoute: "code" });
      expect(bannerOf(held, rows), state).toBeDefined();
    }
    startSampleModel("chatgpt-limit");
    expect(connectionsOf(useModel.getState().flow.held).find((r) => r.id === "chatgpt")?.resetAt).toBeTypeOf("number");
    startSampleModel("chatgpt-limit-noreset");
    expect(connectionsOf(useModel.getState().flow.held).find((r) => r.id === "chatgpt")?.resetAt).toBeUndefined();
  });

  it("lays out a deployment with ChatGPT and no OpenAI keys, and one that signs in on the person's own device", () => {
    startSampleModel("chatgpt-nokeys");
    expect(useModel.getState().flow.held).toMatchObject({ linkRoute: "code" });
    expect(useModel.getState().flow.held?.offered).toContain("chatgpt");
    expect(useModel.getState().flow.held?.offered).not.toContain("openai");
    startSampleModel("chatgpt-local");
    expect(useModel.getState().flow.held).toMatchObject({ linkRoute: "local" });
    expect(chatgptOffered(useModel.getState().flow.held, true)).toBe(false);
  });

  it("offers ChatGPT only in its own states", () => {
    startSampleModel("connected");
    expect(useModel.getState().flow.held?.offered).not.toContain("chatgpt");
    startSampleModel("chatgpt");
    expect(useModel.getState().flow.held).toMatchObject({ linkRoute: "code" });
  });

  it("names a kept OpenRouter model the same before a relaunch as after it", () => {
    const named = "DeepSeek: DeepSeek V4 Flash Vision Exp";
    startSampleModel("openrouter");
    // the id alone reads as words, as a first launch with nothing heard would show it
    const before = connectionsOf(useModel.getState().flow.held, useModel.getState().names).find((r) => r.id === "openrouter");
    expect(before?.model).toBe("Deepseek v4 Flash Vision Exp");
    // the picker's list gives the name; the row takes it
    useModel.getState().heardAnswer({
      op: "check",
      opId: "x",
      outcome: "done",
      models: [{ id: "deepseek/deepseek-v4-flash-vision-exp", name: named }],
    });
    const fresh = connectionsOf(useModel.getState().flow.held, useModel.getState().names).find((r) => r.id === "openrouter");
    expect(fresh?.model).toBe(named);
    // a relaunch: the store starts over, the sample lays out the same connection, and the row reads the same
    useModel.getState().reset();
    startSampleModel("openrouter");
    const reloaded = connectionsOf(useModel.getState().flow.held, useModel.getState().names).find((r) => r.id === "openrouter");
    expect(reloaded?.model).toBe(named);
  });

  it("checks a typed key when it lists the models: a wrong or unpaid key is turned away, a busy provider gives the general list, a good key its own", () => {
    startSampleModel("default");
    const ask = (key: string) => {
      vi.useFakeTimers();
      expect(useModel.getState().check("anthropic", key)).toBe(true);
      vi.runAllTimers();
      vi.useRealTimers();
      const { flow } = useModel.getState();
      const out = { failed: flow.failed, checked: flow.checked };
      useModel.getState().settle();
      useModel.getState().forgetChecked();
      return out;
    };
    expect(ask(SAMPLE_KEYS.wrong).failed).toMatchObject({ op: "check", code: "key_refused" });
    expect(ask(SAMPLE_KEYS.nocredit).failed).toMatchObject({ op: "check", code: "no_money" });
    expect(ask(SAMPLE_KEYS.busy).checked).toMatchObject({ provider: "anthropic", source: "public" });
    const good = ask(SAMPLE_KEYS.ok);
    expect(good.failed).toBeUndefined();
    expect(good.checked).toMatchObject({ provider: "anthropic", source: "live" });
    expect(good.checked?.models.length).toBeGreaterThan(1);
  });
});
