import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Journal's summary and entries came from a model and from outside (client protocol, rule 318), so they are drawn as plain text: never a link, a
// phone number to ring, a style or something to tap. These hold the line in the app's source: nothing on the Journal's screens turns on detection,
// selection that offers actions, a renderer of markup or a browser, and a live build reads the journal over the chat and a sample-data build the sample.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

const FORBIDDEN = [
  /dataDetectorType/,
  /\bselectable\b/,
  /\bLinking\b/,
  /openURL/,
  /autolink/i,
  /markdown/i,
  /dangerouslySetInnerHTML/,
  /\binnerHTML\b/,
  /WebView/,
  /<a\b/,
  /Hyperlink/i,
];

describe("the Journal's words are plain text", () => {
  it.each([
    "features/sylo/journal/ui/JournalView.tsx",
    "features/sylo/journal/ui/rows.tsx",
    "features/sylo/journal/ui/charts.tsx",
    "features/sylo/journal/ui/look.tsx",
    "features/sylo/journal/items/words.ts",
    "features/background/TaskDetail.tsx",
    "features/background/TaskBody.tsx",
    "features/chat/PlainBubble.tsx",
    "features/sylo/journal/words.ts",
    "features/sylo/journal/calm.ts",
    "features/sylo/parts.tsx",
    "ui/Text.tsx",
  ])("%s draws nothing as a link or as markup", (file) => {
    for (const bad of FORBIDDEN) {
      expect(source(file), `${file} ${bad}`).not.toMatch(bad);
    }
  });

  it("draws the summary and the run's brief as one string in a Text", () => {
    // the span's words (a model's headline and bullets, or a running line) are each one string in a Text
    expect(source("features/sylo/journal/ui/rows.tsx")).toMatch(/\{text\}/);
    expect(source("features/sylo/journal/items/words.ts")).toMatch(/summary\.headline/);
    expect(source("features/sylo/journal/ui/rows.tsx")).toMatch(/headlineWords\(/);
    // the words said to a task and what it wrote go to the chat's bubble as a string, which draws them in a Text
    expect(source("features/background/TaskBody.tsx")).toMatch(/<PlainBubble side="me" text=\{entry\.text\} \/>/);
    expect(source("features/chat/PlainBubble.tsx")).toMatch(/\{text\}/);
  });
});

describe("the top edge of your Sylo's page", () => {
  it("is drawn over the tab row's layer and under the floating buttons', so the tabs scroll away under the plate and never show between the buttons", () => {
    const page = source("features/sylo/YourSyloScreen.tsx");
    const z = (name: string): number => Number(page.slice(page.indexOf(`${name}: {`)).match(/zIndex: (\d+)/u)?.[1]);
    expect(z("pillLayer")).toBeLessThan(z("edge"));
    expect(z("edge")).toBeLessThan(z("topPage"));
    expect(z("edge")).toBeLessThan(z("top"));
  });
});

describe("where the Journal comes from", () => {
  it("is the sample in the sample-data build and your Sylo's journal over the chat in every other, chosen in one place", () => {
    const store = source("features/sylo/journal/store.ts");
    expect(store).toContain('const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;');
    expect(store).toContain("let source: JournalSource = sample?.sampleSource(clockNow) ?? liveJournal;");
    for (const file of ["features/background/TaskDetail.tsx", "features/sylo/journal/create.ts", "features/sylo/journal/items/create.ts"]) {
      expect(source(file), file).not.toMatch(/sampleSource|sampleItems|from "\.\/sample"|\bMOCK\b/);
    }
  });

  it("installs a dev state of the sample (`?journal=`) in a state initializer, which a native build runs, and not in a memo whose value nothing reads", () => {
    const view = source("features/sylo/journal/ui/JournalView.tsx");
    expect(view).toMatch(/useState\(\(\) => installDevItems\(params\.journal\)\)/);
    expect(view).not.toMatch(/useMemo\(\(\) => installDevItems/);
  });

  it("reads the per-unit items from the sample in the sample-data build and from your Sylo over the chat in every other, chosen in one place", () => {
    expect(source("features/sylo/journal/items/store.ts")).toMatch(/sample \? sample\.sampleItems\(clockNow[^)]*\) : liveItems/);
  });

  it("holds the sample (and its app names) out of a production bundle: it is required only where __DEV__ is true, and no screen imports it", () => {
    const store = source("features/sylo/journal/items/store.ts");
    expect(store).toMatch(/const sample = __DEV__ && MOCK \? \(require\("\.\/sample"\)/);
    expect(store).not.toMatch(/^import (?!type )[^;]*from "\.\/sample"/m);
    for (const file of ["features/sylo/journal/ui/JournalView.tsx", "features/sylo/journal/ui/rows.tsx", "features/sylo/journal/ui/charts.tsx"]) {
      expect(source(file), file).not.toMatch(/from "\.\.\/items\/sample"/);
    }
  });

  it("is linked to the session's chat beside the to-dos", () => {
    expect(source("session/owner.ts")).toMatch(/linkJournal\(chat\)/);
  });
});
