/**
 * The web's announcement, in a real browser. A check of the Vault found that after a refused copy the button read
 * "Tap to copy" while the page's only live region stayed empty: `announce` did nothing off iOS. This runs the code the app ships, through the same steps
 * the Vault's Copy button takes (core/platform/use-copy.ts): the copier (copy-feedback.ts) over the real web write (web-clipboard.ts), whose clipboard refuses
 * as Chrome's does for a page nobody tapped (a NotAllowedError, raised here: Chrome's own answer comes by a message the run's virtual time does not wait for,
 * so on a busy machine the page was dumped before it arrived), its say port = `announce` on the web, which writes the live region
 * (core/platform/live-announcer.ts). Then it reads the page the way a screen reader does: the live region's lines and the button's accessible name.
 *
 * - refused write: the polite region holds "Tap to copy", the button reads "Tap to copy" and is named "Tap to copy number";
 * - a write that landed: the copier says "Copied" into the polite region, once (so no Copy button has to say it itself), and the button is named "Copied number".
 * Run at the phone's width and the desktop's. Needs a Chrome (ui/headlessChrome.ts: headless, its own profile, a mock keychain); a machine with none
 * runs the unit tests only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";

import { chrome, measure, node, REQUIRE, readFileSync } from "./headlessChrome.ts";

const strip = (rel: string) => {
  const { stripTypeScriptTypes } = node.getBuiltinModule("node:module") as { stripTypeScriptTypes(code: string): string };
  return stripTypeScriptTypes(readFileSync(new URL(rel, import.meta.url), "utf8"))
    .replace(/^import .*$/gmu, "")
    .replace(/^export /gmu, "");
};

function page(): string {
  return `<!doctype html><meta charset=utf-8><body><button id="copy" type="button">Copy</button><script>
// the platform the app runs on, as react-native-web says it
const Platform = { OS: "web" };
const AccessibilityInfo = {};
// the translation macro's English, which the inlined sources below call as the bundle does after Babel
const t = (strings, ...values) => strings.reduce((out, part, i) => out + part + (i < values.length ? values[i] : ""), "");
${strip("../core/platform/live-announcer.ts")}
${strip("../core/platform/announce.ts")}
${strip("../core/platform/copy-feedback.ts")}
${strip("../core/platform/web-clipboard.ts")}
const button = document.getElementById("copy");
const lines = (kind) => [...document.querySelectorAll('[data-sylo-live="' + kind + '"] p')].map((p) => p.textContent);
const nap = (ms) => new Promise((done) => setTimeout(done, ms));
const env = () => ({
  clipboard: { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) },
  document: {
    get body() { return document.body; },
    get activeElement() { return document.activeElement; },
    createElement: (tag) => document.createElement(tag),
    copySelection: () => document.execCommand("copy"),
  },
});
const show = (phase) => {
  button.textContent = copyLabel(phase, "Copy");
  button.setAttribute("aria-label", copyName(phase, "number"));
};
const run = async (write) => {
  const copier = createCopier({ write, show, say: (words) => announce(words), later: (run, ms) => { const t = setTimeout(run, ms); return () => clearTimeout(t); } });
  const landed = await copier.copy("4242 4242 4242 4242");
  await nap(300);
  const result = { landed, label: button.textContent, name: button.getAttribute("aria-label"), polite: lines("polite"), assertive: lines("assertive") };
  copier.stop();
  return result;
};
(async () => {
  mountLiveRegions();
  await nap(50);
  const before = { regions: [...document.querySelectorAll("[data-sylo-live]")].map((n) => n.getAttribute("data-sylo-live") + ":" + n.getAttribute("aria-live")), polite: lines("polite") };
  const refused = await run((text) => writeTextOnWeb(text, env()));
  show("idle");
  const landed = await run(async () => true);
  const out = document.createElement("pre");
  out.id = "out";
  out.textContent = JSON.stringify({ before, refused, landed });
  document.body.append(out);
})();
</script>`;
}

type Run = { landed: boolean; label: string; name: string; polite: string[]; assertive: string[] };
type Result = { before: { regions: string[]; polite: string[] }; refused: Run; landed: Run };

describe("a refused copy on the web, in a real browser", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  for (const [name, width, height] of [
    ["phone, 390 wide", 390, 844],
    ["desktop, 1280 wide", 1280, 800],
  ] as const) {
    it(`speaks Tap to copy into the live region and names the button for it (${name})`, () => {
      // a CI runner's browser now and then does not start in time: the page is tried up to three times before the test says there was no browser
      let result: Result | null = null;
      for (let attempt = 0; chrome && result === null && attempt < 3; attempt++) result = measure(chrome, page(), width, height) as Result | null;
      if (!result) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome ran the page").toBe(false);
        console.warn("announce.render: no browser ran the page; the live-region check was skipped");
        return;
      }
      // both regions are in the page before anything is said, empty: a reader already knows them
      expect(result.before.regions.sort()).toEqual(["assertive:assertive", "polite:polite"]);
      expect(result.before.polite).toEqual([]);
      // the browser itself refused the write (nobody tapped this page), and the screen said so
      expect(result.refused.landed).toBe(false);
      expect(result.refused.label).toBe("Tap to copy");
      expect(result.refused.name).toBe("Tap to copy number");
      expect(result.refused.polite).toEqual(["Tap to copy"]);
      expect(result.refused.assertive).toEqual([]);
      // it can come out different: a write that landed says "Copied" through the copier, once, and the name follows it
      expect(result.landed.landed).toBe(true);
      expect(result.landed.label).toBe("Copied");
      expect(result.landed.name).toBe("Copied number");
      expect(result.landed.polite.filter((line) => line === "Copied")).toEqual(["Copied"]);
      expect(result.landed.assertive).toEqual([]);
    });
  }
});
