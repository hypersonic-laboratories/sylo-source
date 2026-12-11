import { describe, expect, test } from "vitest";

import type { Probe, ProbeApp } from "@/core/desktop/local-model-commands";
import { type CheckedApp, localBack, localNext, standingRoute, startAnotherApp } from "./model-local";

const other = (over: Partial<ProbeApp> = {}): ProbeApp => ({
  app: "openai",
  state: "ready",
  models: [{ id: "llama3.3:70b", name: "Llama 3.3 70B", sizeBytes: 40e9, maxContext: 131072, loaded: false }],
  hidden: { noTools: 0, embedding: 0, tooBig: 0 },
  ...over,
});
const TYPED = { address: "192.168.1.20:11434", key: "" };
const here: Probe = {
  ok: true,
  memoryBytes: 32e9,
  apps: [other({ app: "ollama", models: [{ id: "qwen3:8b", name: "Qwen3 8B", sizeBytes: 5e9, maxContext: 40960, loaded: true }] })],
};

// mirrors ModelLocalSheet: `next` (line 216) and `back` = localBack(pick) (lines 169, 219)
const sheetNext = (g: ReturnType<typeof startAnotherApp>, r: ReturnType<typeof standingRoute>) =>
  localNext({ ...g, ...(r.app === undefined ? {} : { app: r.app }), ...(r.model === undefined ? {} : { model: r.model }) }, r.seen);
const sheetBack = (g: ReturnType<typeof startAnotherApp>, r: ReturnType<typeof standingRoute>) => {
  const pick = { ...g, ...(r.app === undefined ? {} : { app: r.app }), ...(r.model === undefined ? {} : { model: r.model }) };
  return localBack(pick);
};

describe("Back keeps the route of Use another app", () => {
  for (const kind of ["ollama", "lmstudio", "openai"] as const) {
    const checked: CheckedApp = { state: "ok", app: other({ app: kind }) };
    test(`${kind}: Test -> Back -> Model keeps the typed address and the checked app`, () => {
      let g = startAnotherApp();
      let r = standingRoute(g, here, checked, TYPED);
      g = sheetNext(g, r); // app -> model
      r = standingRoute(g, here, checked, TYPED);
      g = sheetNext(g, r); // model -> test
      expect(g.step).toBe("test");
      r = standingRoute(g, here, checked, TYPED);
      const back = sheetBack(g, r);
      expect(back?.step).toBe("model");
      const after = standingRoute(back ?? g, here, checked, TYPED);
      expect({ app: after.app, model: after.model, typedApp: after.typedApp }).toEqual({ app: kind, model: "llama3.3:70b", typedApp: TYPED });
    });
    test(`${kind}: Model -> Back returns to the address step`, () => {
      let g = startAnotherApp();
      const r0 = standingRoute(g, here, checked, TYPED);
      g = sheetNext(g, r0);
      const r = standingRoute(g, here, checked, TYPED);
      expect(sheetBack(g, r)?.step).toBe("app");
    });
  }
});
