// Who the iPhone app's consent screen and Settings › Legal info name (apps/app/src/features/privacy/disclosure.ts, and the screen's "Sent to" line),
// held to what the edge's code calls in production. An outside service the code sends a person's data to that the list leaves out is what an App
// Store review rejects, so a change to any call below fails here until the list, the line and the disclosure's version move with it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const disclosure = read("apps/app/src/features/privacy/disclosure.ts");
const words = read("apps/app/src/features/onboarding/consent-words.ts");
const sentTo = words.match(/return t`(Sent to: [^`]*)`;/)?.[1] ?? "";

/** Each outside call, by the constant that names it in the code, the company the person is told of, and the model named beside it. */
const CALLS: readonly { readonly file: string; readonly code: string; readonly company: string; readonly named?: string }[] = [
  { file: "apps/edge/wrangler.jsonc", code: '"MODEL_BASE_URL": "https://openrouter.ai/api/v1"', company: "OpenRouter" },
  { file: "apps/edge/src/model/embed.ts", code: '"openai/text-embedding-3-small"', company: "OpenAI", named: "text-embedding-3-small" },
  { file: "apps/edge/src/model/video-make.ts", code: '"minimax/hailuo-3-max"', company: "MiniMax" },
  { file: "apps/edge/src/model/transcribe.ts", code: '"whisper-large-v3-turbo"', company: "Groq" },
  { file: "apps/edge/src/model/transcribe.ts", code: '"mistralai/voxtral-small-transcribe-3-0"', company: "Mistral", named: "Voxtral" },
  { file: "apps/edge/src/model/picture-make.ts", code: '"microsoft/mai-image-2.6"', company: "Microsoft", named: "MAI-Image" },
  { file: "apps/edge/src/model/picture-make.ts", code: '"google/gemini-3-pro-image"', company: "Google", named: "Gemini image" },
  { file: "apps/edge/src/model/web-search.ts", code: 'env.SEARCH_ENGINE ?? "exa"', company: "Exa" },
  { file: "apps/edge/src/connectors/composio/client.ts", code: "https://backend.composio.dev/", company: "Composio" },
  { file: "packages/cli/src/geocode.ts", code: "https://geocoding-api.open-meteo.com/", company: "Open-Meteo" },
  { file: "apps/edge/src/model/geocode.ts", code: "https://photon.komoot.io/", company: "Photon" },
  { file: "packages/loop/src/page-wikipedia.ts", code: '"en.wikipedia.org"', company: "Wikipedia" },
];

describe("who the consent screen names", () => {
  it.each(CALLS)("names $company, which the code calls ($code)", ({ file, code, company, named }) => {
    expect(read(file), file).toContain(code);
    expect(disclosure).toContain(company);
    if (named !== undefined) {
      expect(disclosure).toContain(named);
    }
    expect(sentTo).toContain(company);
  });

  it("names the models production's edge sets for turns, background work, their fallback and the page checker", () => {
    const wrangler = read("apps/edge/wrangler.jsonc");
    const production = wrangler.slice(wrangler.indexOf('"production": {'));
    expect(production).toContain('"MODEL_ID": "deepseek/deepseek-v4.1-flash-1017"');
    expect(production).toContain('"BACKGROUND_MODEL_ID": "deepseek/deepseek-v4.1-flash-1017"');
    expect(production).toContain('"TURN_FALLBACK_MODEL_ID": "openai/gpt-oss-120b"');
    expect(production).toContain('"BACKGROUND_FALLBACK_MODEL_ID": "openai/gpt-oss-120b"');
    expect(production).toContain('"MEPEDIA_CHECK_MODEL_ID": "openai/gpt-oss-120b"');
    expect(disclosure).toContain("DeepSeek V4.1 Flash");
    expect(disclosure).toContain("gpt-oss-120b");
  });

  it("names no news service production doesn't call: its edge has no news pool", () => {
    const wrangler = read("apps/edge/wrangler.jsonc");
    const production = wrangler.slice(wrangler.indexOf('"production": {'));
    expect(production).not.toContain("NEWS_POOL");
    expect(sentTo).not.toMatch(/GNews|Brave/);
  });

  // the uncensored side chats' provider (apps/edge/src/model/uncensored.ts) is staging's alone: set in production, the list must name it first
  it("leaves out the uncensored provider, which production's edge doesn't set", () => {
    const wrangler = read("apps/edge/wrangler.jsonc");
    expect(read("apps/edge/src/model/uncensored.ts")).toContain('"https://api.openuncensored.com/v1"');
    expect(wrangler.slice(wrangler.indexOf('"production": {'))).not.toContain("UNCENSORED_MODEL_ID");
    expect(disclosure).not.toContain("OpenUncensored");
  });
});
