// The providers the Model screen offers for a person's own key, in the edge's config. An unset `MODEL_OWN_PROVIDERS` offers OpenRouter alone (the
// edge's code default), because no other provider has been tried with a live key; staging names all five so each can be, and production names
// none until each has been. Staging's two environments are one Worker, so they carry the same line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APPS = fileURLToPath(new URL("../../apps/", import.meta.url));

type Config = { readonly vars?: Record<string, unknown>; readonly env?: Partial<Record<string, { readonly vars?: Record<string, unknown> }>> };

function edgeConfig(): Config {
  const path = join(APPS, "edge", "wrangler.jsonc");
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config as Config;
}

// The five providers that take a key, written out: a provider the protocol gains later (ChatGPT, which `MODEL_CHATGPT_LINK` controls) is not one staging offers by itself.
const KEY_PROVIDERS = "openrouter,openai,anthropic,google,xai";

describe("the providers each edge environment offers for a person's own key", () => {
  const config = edgeConfig();
  const environments = config.env ?? {};

  it.each(["staging", "staging-keyrelease"])("%s offers all five", (name) => {
    const vars = environments[name]?.vars ?? {};
    expect(vars.MODEL_OWN_PROVIDERS).toBe(KEY_PROVIDERS);
  });

  it("leaves production and local on the code default, OpenRouter alone", () => {
    expect(environments.production?.vars).not.toHaveProperty("MODEL_OWN_PROVIDERS");
    expect(config.vars).not.toHaveProperty("MODEL_OWN_PROVIDERS");
  });
});
