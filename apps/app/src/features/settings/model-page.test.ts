// What the Model page and its sheets no longer say or offer, and what they keep reachable: the page is Connected over Add your own, the fallback to
// Sylo has no switch, and no explanation or link to a provider's key page is left. A source can't prove the layout (the renders do), but it fails when
// one of these comes back.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const read = (file: string): string => ts.sys.readFile(filePathOf(new URL(file, import.meta.url))) ?? "";
const FILES = ["./ModelScreen.tsx", "./ModelAddSheet.tsx", "./ModelRemoveSheet.tsx", "./ModelDetailSheet.tsx", "./model-connections.ts", "./model-settings.ts"];

describe("the Model page and its sheets", () => {
  it("has no 'get a key' link, no Sparks or 'Sylo's model answers' explanation, and no old fallback wording", () => {
    for (const file of FILES) {
      const text = read(file);
      expect(text.length, file).toBeGreaterThan(100);
      for (const gone of [
        /Get a key/i,
        /openSite|KEY_LINKS/,
        /\bSparks\b/,
        /Sylo[’']s model answers/i,
        /FALLBACK_(LINE|NOTE)|Fall back to|When yours isn[’']t answering/,
        /Included with your plan/,
      ]) {
        expect(text, `${file} must not match ${gone}`).not.toMatch(gone);
      }
    }
  });

  it("lists Connected first and Add your own under it, each logo a named button, and a row a radio that says how it is doing", () => {
    const page = read("./ModelScreen.tsx");
    expect(page.indexOf("title={t`Connected`}")).toBeGreaterThan(-1);
    expect(page.lastIndexOf("Add your own")).toBeGreaterThan(page.indexOf("title={t`Connected`}"));
    expect(page).toMatch(/accessibilityLabel=\{t`Add \$\{providerLabel\}`\}/);
    expect(page).toMatch(/accessibilityRole="radio"/);
    expect(page).toMatch(/accessibilityLabel=\{connectionLabel\(c, here, name\)\}/);
    // Remove is a swipe (and in the detail the "..." opens) with the same act for a screen reader, and asks first
    expect(page).toMatch(/<SwipeRow/);
    expect(page).toMatch(/accessibilityActions=\{onRemove/);
    expect(page).toMatch(/openRemove\(provider\)/);
    expect(page).not.toMatch(/\.remove\(/);
  });

  it("keeps the fallback switch out of the list and in a connection's detail, which writes the one account-wide value", () => {
    const page = read("./ModelScreen.tsx");
    expect(page).not.toMatch(/ToggleRow|FALLBACK_TITLE/);
    expect(page).toMatch(/openDetail\(provider\)/);
    const detail = read("./ModelDetailSheet.tsx");
    expect(detail).toMatch(/<ToggleRow\s+title=\{FALLBACK_TITLE\(\)\}/);
    expect(detail).toMatch(/fallbackChange\(flow, rows, next\)/);
    expect(detail).toMatch(/fallbackLine\(on\)/);
    expect(read("./model-connections.ts")).toContain("Use Sylo’s model if this one can’t answer");
  });

  it("opens Fix at the key step, and only a person's own sheet removes a key", () => {
    expect(read("./ModelScreen.tsx")).toMatch(/openFix\(provider\)/);
    expect(read("./ModelAddSheet.tsx")).toMatch(/startFix\(fixing\)/);
    expect(read("./ModelRemoveSheet.tsx")).toMatch(/useModel\.getState\(\)\.remove\(provider\)/);
  });

  it("asks for the key before the models: the sheet opens on the key and never asks for a list on its own", () => {
    const sheet = read("./ModelAddSheet.tsx");
    // the list is asked for with the typed key, when Continue is pressed on the key step; not when the sheet opens
    expect(sheet).toMatch(/useModel\.getState\(\)\.check\(provider, apiKey\.trim\(\)\)/);
    expect(sheet).not.toMatch(/\.check\(provider\);/);
    expect(sheet).not.toMatch(/wantList/);
    expect(sheet.indexOf("<KeyStep")).toBeLessThan(sheet.indexOf("<ModelStep"));
    // the change that sets the model carries the key, from the models step's Connect
    expect(sheet).toMatch(/keyChange\(flow, \{ provider, model, apiKey: apiKey\.trim\(\) \}\)/);
  });

  it("waits only for a check that started, keeps Continue busy while another change is on its way, and offers the way back to the key", () => {
    const sheet = read("./ModelAddSheet.tsx");
    // a check that could not start (another change is on its way) must not undo the one that did
    expect(sheet).toMatch(/if \(useModel\.getState\(\)\.check\(provider, apiKey\.trim\(\)\)\) asked\.current = true;/);
    expect(sheet).not.toMatch(/asked\.current = useModel/);
    expect(sheet).toMatch(/keyStepBusy\(flow, provider\)/);
    expect(sheet).toMatch(/loading=\{checking \|\| busy\}/);
    // a key Connect turned down has a Change key action, which goes back to the key step
    expect(sheet).toMatch(/label: t`Change key`/);
    expect(sheet).toMatch(/onChangeKey=\{changeKeyAfterConnect\}/);
  });

  it("shows an OpenRouter model without its maker's prefix on the row, so its name has room beside Fix", () => {
    expect(read("./ModelScreen.tsx")).toMatch(
      /c\.id === "openrouter" \? sentenceName\(c\.model\) : c\.id === "local" \? localRowModel\(c\.model, c\.app, here \? undefined : name\) : model/,
    );
  });

  it("draws the flow in the app's own sheet and gives its progress to a screen reader", () => {
    const sheet = read("./ModelAddSheet.tsx");
    expect(sheet).toMatch(/<SettingsDialog/);
    expect(sheet).toMatch(/accessibilityRole="progressbar"/);
    expect(sheet).toMatch(/accessibilityLiveRegion="polite"/);
    expect(sheet).toMatch(/\{\.\.\.secretField\(Platform\.OS\)\}/);
    expect(sheet).toMatch(/returnKeyType="go"\s+onSubmitEditing=\{onContinue\}/);
  });
});
