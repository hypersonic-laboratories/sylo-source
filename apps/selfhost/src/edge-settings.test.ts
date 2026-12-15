import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARRIED, carriedSettings, LEFT_OUT } from "./edge-settings.ts";

/** JSON with comments and trailing commas as JSON: each string kept whole, each comment out, then the trailing commas. */
function readJsonc(text: string): unknown {
  const json = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (found) => (found.startsWith('"') ? found : ""));
  return JSON.parse(json.replace(/,(\s*[}\]])/g, "$1"));
}

// Read here as the build reads it, with no wrangler: a lane that adds a var to production's block goes red in checks, not first at an image's build.
const EDGE_CONFIG = readJsonc(readFileSync(new URL("../../edge/wrangler.jsonc", import.meta.url), "utf8")) as {
  readonly env: { readonly production: { readonly vars: Readonly<Record<string, unknown>> } };
};

describe("production's settings a server's edge carries", () => {
  it("decides every var production's block sets, and carries the models and the loop's switches from it", () => {
    const productionVars = EDGE_CONFIG.env.production.vars;
    const settings = carriedSettings(productionVars);
    expect(Object.keys(settings)).toEqual(CARRIED);
    for (const name of ["MODEL_BASE_URL", "MODEL_ID", "BACKGROUND_MODEL_ID", "CORE_MEMORY", "LEARNED_SKILLS"]) {
      expect(settings[name]).toBe(productionVars[name]);
    }
  });

  it("reads the JSON-with-comments file whole: comments and trailing commas out, strings with slashes kept", () => {
    expect(readJsonc('{\n  // a note\n  "a": "https://x/y", /* more */ "b": [1, 2,],\n}')).toEqual({ a: "https://x/y", b: [1, 2] });
  });

  it("stops at a production var nobody has decided on, and at a carried one that is gone", () => {
    const production = Object.fromEntries(CARRIED.map((name) => [name, "value"]));
    expect(() => carriedSettings({ ...production, NEW_SWITCH: "1" })).toThrow(/NEW_SWITCH/);
    const { MODEL_ID: _gone, ...without } = production;
    expect(() => carriedSettings(without)).toThrow(/MODEL_ID/);
    expect(carriedSettings({ ...production, CONNECTOR_GMAIL: "composio", COMPOSIO_AUTH_GMAIL_READ: "ac_x", SYLO_ENV: "production" })).toEqual(production);
  });

  it("carries no secret, address or account of ours", () => {
    for (const name of CARRIED) {
      expect(name).not.toMatch(/(_KEY|_TOKEN|_SECRET|_ACCOUNTS|_DSN|_RECIPIENT|_HASH)$/);
    }
    expect(LEFT_OUT.every((entry) => entry.reason.length > 0)).toBe(true);
  });
});
