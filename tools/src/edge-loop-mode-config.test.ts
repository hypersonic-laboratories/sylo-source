// No edge environment names a loop mode: there is one loop, and nothing a deployment sets chooses another. The two switches that loop reads are held as written.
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

describe("the loop each edge environment runs", () => {
  const config = edgeConfig();
  const environments = config.env ?? {};

  it.each(["production", "staging", "staging-keyrelease"])("%s carries the two switches the loop reads", (name) => {
    expect(environments[name]?.vars).toMatchObject({ CORE_MEMORY: "1", LEARNED_SKILLS: "1" });
  });

  // `NAME_TOKENS` is read as exactly `on` (apps/edge/src/name-tokens.ts). Production has it from its first deploy, so its seed never writes a page with
  // the names in it and there is nothing for `NAMES_MIGRATE` to move.
  it("production keeps the names as tokens from the start, and names no move", () => {
    const vars = environments.production?.vars ?? {};
    expect(vars.NAME_TOKENS).toBe("on");
    expect(vars.NAME_TOKENS).toBe(environments.staging?.vars?.NAME_TOKENS);
    expect(Object.keys(vars)).not.toContain("NAMES_MIGRATE");
  });

  // The nightly merge of a person's facts runs only on exactly `1` (apps/edge/src/page-articles.ts): production has it as staging does.
  it("production merges facts nightly, as staging does", () => {
    expect(environments.production?.vars?.MEPEDIA_MERGE).toBe("1");
    expect(environments.staging?.vars?.MEPEDIA_MERGE).toBe("1");
  });
});
