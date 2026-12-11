// The API key is secret (client protocol, rule 902): it is the Model page's own state until it is sent, and nowhere else. A source can't prove that,
// but it can fail when a file that handles the key starts to keep, log, route or report it.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const read = (file: string): string => ts.sys.readFile(filePathOf(new URL(file, import.meta.url))) ?? "";
/** Comments say what the code is for (they name the key freely); only the code is held to the rules. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
// The one file whose job is to push routes: it is held to "no key in a route" instead of "no route" (see the routing test).
const ROUTES = "./model-routes.ts";
const FILES = [
  "./ModelAddSheet.tsx",
  "./ModelScreen.tsx",
  "./ModelRemoveSheet.tsx",
  "./ModelDetailSheet.tsx",
  "./model-routes.ts",
  "./model-store.ts",
  "./model-link.ts",
  "./model-sample.ts",
  "./model-settings.ts",
  "./model-connections.ts",
];

describe("the API key", () => {
  it("is never logged, persisted, reported or written to the clipboard by the files that handle it", () => {
    for (const file of FILES) {
      const text = read(file);
      expect(text.length, file).toBeGreaterThan(100);
      for (const kept of [
        /console\.(log|warn|error|info|debug)/,
        /AsyncStorage|SecureStore|localStorage|sessionStorage/,
        /\bpersist\b/,
        /captureException|Sentry|analytics/i,
        // the app reads the clipboard on a tap (Paste) and never writes the key back to it
        /Clipboard\.set|setStringAsync|setUrlAsync|setImageAsync|navigator\.clipboard|writeText/i,
      ]) {
        expect(text, `${file} must not match ${kept}`).not.toMatch(kept);
      }
    }
  });

  it("is routed by no file but model-routes.ts, and its routes carry only the provider and the fix flag", () => {
    for (const file of FILES.filter((f) => f !== ROUTES)) {
      expect(read(file), `${file} must not route`).not.toMatch(/setParams|router\.(push|replace|navigate)\(/);
    }
    const routes = code(read(ROUTES));
    const params = routes.match(/params:\s*\{[^}]*\}/g) ?? [];
    expect(params.length).toBeGreaterThanOrEqual(4);
    for (const p of params) expect(p, "a route's params").not.toMatch(/key|secret|token|fill/i);
    // no query string built into an address, where a param could hide
    expect(routes).not.toMatch(/["'`][^"'`\n]*\?[^"'`\n]*=/);
    expect(routes).not.toMatch(/setParams/);
  });

  it("is a field of no store: the store holds the choice, the models and the last word", () => {
    const store = read("./model-store.ts");
    const state = store.slice(store.indexOf("type ModelState"), store.indexOf("type ModelActions"));
    expect(state.length).toBeGreaterThan(20);
    expect(state).not.toMatch(/key/i);
    const flow = read("./model-settings.ts");
    // from Pending (which is Flow.pending) through Flow: the operation on its way is part of the flow
    const types = code(flow.slice(flow.indexOf("export interface Pending"), flow.indexOf("export function flowOf")));
    expect(types.length).toBeGreaterThan(200);
    expect(types).toMatch(/interface Flow/);
    expect(types).not.toMatch(/key/i);
  });

  it("lives in the sheet's state and is cleared the moment the check holds", () => {
    const sheet = read("./ModelAddSheet.tsx");
    expect(sheet).toMatch(/useState\(\(\) => sampleFill\(params\.fill\) \?\? ""\)/);
    // the change that carries it, and its clearing once it holds
    const send = sheet.slice(sheet.indexOf("const send"), sheet.indexOf("// dev: press Continue"));
    expect(send).toMatch(/\.change\(/);
    const holds = sheet.slice(sheet.indexOf("const done = "), sheet.indexOf("// nothing to ask about"));
    expect(holds).toMatch(/setApiKey\(""\)/);
  });

  it("is on no page but the sheet's: the Model page, the detail and the remove question never hold it", () => {
    for (const file of ["./ModelScreen.tsx", "./ModelRemoveSheet.tsx", "./ModelDetailSheet.tsx"]) expect(read(file), file).not.toMatch(/apiKey|secretField/);
  });

  it("is where the sheet offers Paste by the rule (an empty field, or a key the last check turned down) and says the model picked on success", () => {
    const sheet = code(read("./ModelAddSheet.tsx"));
    expect(sheet).toMatch(/offersPaste\(apiKey, check\) \? \(\s*<PressableScale\s+onPress=\{\(\) => void paste\(\)\}/);
    expect(sheet).toMatch(/\{nothingToPaste && offersPaste\(apiKey, check\) \? \(/);
    expect(sheet).not.toMatch(/apiKey === "" \? \(\s*<PressableScale/);
    expect(sheet).toMatch(/\{savedWords\(provider, model, name\)\}/);
  });
});
