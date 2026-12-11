/**
 * Every size of text in the app comes from the type scale (./typography.ts, and core's own roles in ../core/theme/tokens.ts), so one change of the
 * scale reaches every screen and a screen never draws a size the scale does not hold.
 * A raw `fontSize: 14`, `fontSize={13}` or a CSS `font: 500 13px/18px` anywhere else fails here.
 *
 * To put a size in a screen, name a token: `<Text variant="body">`, `typeScale.input.fontSize`, `${typeScale.footnote.fontSize}px` in CSS.
 * An exception is added below only when the size is not a role of the interface's type: artwork that is drawn to a scale, a document of its own,
 * a page that is sample content. Each line says why, and how many sizes the file may keep, so a new one in the same file still fails.
 *
 * The system's font scale (1.0 to 2.0 and beyond) is untouched by this: it multiplies whatever the token says, and the second half of this file
 * holds the caps that keep it working (body is never clamped; a title is capped at its iOS size at AX5).
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as nav/stack-hidden.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: "utf8"): string;
};

const SRC = filePathOf(new URL("../", import.meta.url));

/** The token modules: where a size is written. */
const TOKENS = new Set(["design/typography.ts", "core/theme/tokens.ts"]);

/** file -> how many raw sizes it may keep, and why. */
const ALLOWED: Record<string, { count: number; why: string }> = {
  "ui/CodeField.tsx": { count: 1, why: "the invisible input that takes the typed code is 1 pt on purpose: nothing it draws is seen" },
  "core/dev-build/update-gate.tsx": { count: 4, why: "the update screen draws before the theme and its fonts load: plain React Native with its own colours" },
  "mock/cards/documents.ts": { count: 2, why: "sample HTML documents the mock cards show: a page's own CSS, not the app's type" },
  "apps/pod/fixture.ts": { count: 6, why: "the usage example app's own page, served by the scripted pod: an app's CSS inside its sandbox, not the app's type" },
  "features/library/sample-pages.ts": { count: 8, why: "sample web pages kept as content in the library: each page's own CSS, not the app's type" },
  "features/mepedia/article.ts": {
    count: 7,
    why: "an article's reading face is a serif page with its own scale (title, section, box, panel), set beside the app's type, not by it",
  },
  "features/chat/cards/artifacts/page/PageView.tsx": {
    count: 8,
    why: "a page artifact is a designed document the model writes (poster title, stat figures, serif lede), not interface text",
  },
  "features/chat/cards/artifacts/page/PagePreview.tsx": { count: 1, why: "the thumbnail of that page artifact: its kicker is part of the picture" },
  "features/chat/cards/flight/Pass.tsx": { count: 2, why: "the boarding pass is drawn as a pass: its airport codes are artwork at the pass's own proportions" },
  "features/library/Face.tsx": { count: 2, why: "a book's cover is drawn to a scale k: its title and spine text are artwork, not interface text" },
  "features/vault/CardFace.tsx": { count: 3, why: "a payment card's face is drawn to a scale k, as the plastic prints it, not interface text" },
  "features/stickers/art/StickerArt.tsx": { count: 1, why: "a sticker's glyph is artwork inside its SVG" },
  "features/chat/MessageMenu.tsx": { count: 1, why: "the reaction emoji are glyphs sized as artwork, one size across platforms" },
  "features/chat/HoverActions.tsx": {
    count: 3,
    why: "a computer's reaction pill and emoji picker: the emoji and the picker's tab glyphs are artwork, sized as the hold menu's are",
  },
  "presence/rig/AvatarSvg.tsx": { count: 2, why: "the letters on the avatar's drawn props are artwork inside its SVG" },
  "screens/clamp-vectors.tsx": { count: 4, why: "a developer page that measures text clamping at fixed sizes: the sizes are the test's input" },
  "screens/apps-host-probe.tsx": {
    count: 2,
    why: "a developer page that reads an app's escape attempts off the screen on a device: plain fixed text for a rig's dump",
  },
  "features/apps-host/NetCheck.tsx": {
    count: 1,
    why: "the dev probe's one-line answer, plain fixed text for a rig's dump (the same page as screens/apps-host-probe.tsx)",
  },
  "features/apps-host/probe.ts": { count: 1, why: "the page of the app that tries to leave, which runs in a web view and is not Sylo's interface" },
  "dev/LensBench.tsx": { count: 3, why: "a developer bench for the glass lens: fixed sizes so two builds can be compared" },
};

const JS_SIZE = /fontSize\s*[:=]\s*\{?\s*(?:Math\.\w+\(\s*)?-?\d/g;
const CSS_SIZE = /font-size\s*:\s*\d|font:\s*(?:\d{3}\s+)?\d+(?:\.\d+)?px/g;

/** Comments that explain a size may name it: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function sources(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(`${dir}${rel}`, { withFileTypes: true })) {
    const path = `${rel}${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== "node_modules") out.push(...sources(dir, `${path}/`));
    } else if (/\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name)) out.push(path);
  }
  return out;
}

const found = new Map<string, number>();
for (const file of sources(SRC)) {
  if (TOKENS.has(file)) continue;
  const text = code(fs.readFileSync(`${SRC}${file}`, "utf8"));
  const n = (text.match(JS_SIZE)?.length ?? 0) + (text.match(CSS_SIZE)?.length ?? 0);
  if (n > 0) found.set(file, n);
}

describe("a size of text is written in the type scale and nowhere else", () => {
  it("has no raw fontSize or CSS font size outside the token modules and the listed exceptions", () => {
    const over = [...found]
      .filter(([file, n]) => n > (ALLOWED[file]?.count ?? 0))
      .map(([file, n]) => `${file}: ${n} raw size(s), ${ALLOWED[file]?.count ?? 0} allowed`);
    expect(over, "name a type token instead (see the header of this test)").toEqual([]);
  });

  it("keeps no exception that is no longer needed, so the list only shrinks", () => {
    const stale = Object.entries(ALLOWED)
      .filter(([file, { count }]) => (found.get(file) ?? 0) < count)
      .map(([file, { count }]) => `${file}: allows ${count}, has ${found.get(file) ?? 0}`);
    expect(stale).toEqual([]);
  });

  it("gives every exception a reason", () => {
    for (const [file, { why }] of Object.entries(ALLOWED)) expect(why.length, file).toBeGreaterThan(20);
  });
});

// typography.ts imports react-native, which the node tests do not load: its tokens are read from its source, one line each
const typography = code(fs.readFileSync(`${SRC}design/typography.ts`, "utf8"));
function token(name: string): { fontSize: number; lineHeight: number; fontWeight: string; cap: number | undefined } {
  const key = name.includes(".") ? `"${name}"` : name;
  const line = typography.split("\n").find((l) => l.trim().startsWith(`${key}: t({`));
  if (line === undefined) throw new Error(`no token ${name} in design/typography.ts`);
  const num = (field: string) => Number(new RegExp(`${field}: ([0-9.]+)`).exec(line)?.[1]);
  const cap = /maxFontSizeMultiplier: ([0-9.]+)/.exec(line)?.[1];
  return {
    fontSize: num("fontSize"),
    lineHeight: num("lineHeight"),
    fontWeight: /fontWeight: "(\d+)"/.exec(line)?.[1] ?? "",
    cap: cap === undefined ? undefined : Number(cap),
  };
}
const TOKEN_NAMES = [...typography.matchAll(/^\s*("?)([a-z0-9.]+)\1: t\(\{/gm)].map((m) => m[2] as string);

describe("the system font scale still reaches the text", () => {
  const BODY = [
    "headline",
    "row",
    "input",
    "button",
    "button.quiet",
    "body",
    "body.long",
    "callout",
    "subheadline",
    "subheadline.strong",
    "footnote",
    "caption",
    "caption.strong",
  ];

  it("reads every token of the scale", () => {
    expect(TOKEN_NAMES.length).toBeGreaterThanOrEqual(20);
    for (const name of [...BODY, "title.large", "title.1", "title.2", "title.3", "title.card"]) expect(TOKEN_NAMES, name).toContain(name);
  });

  it("never clamps reading text or a control's words: they grow 1:1 with the system's scale", () => {
    for (const name of BODY) expect(token(name).cap, name).toBeUndefined();
  });

  it("caps a title at its iOS size at AX5, so a heading wraps between words instead of running off the screen", () => {
    const AX5 = { "title.large": 60 / 34, "title.1": 58 / 28, "title.2": 56 / 22, "title.3": 55 / 20 };
    for (const [name, cap] of Object.entries(AX5)) expect(token(name).cap, name).toBeCloseTo(cap, 1);
    expect(token("title.card").cap).toBeGreaterThanOrEqual(2.5);
  });

  it("sets every size and line as a number the scale multiplies (no unit, no auto)", () => {
    for (const name of TOKEN_NAMES) {
      const t = token(name);
      expect(Number.isFinite(t.fontSize), name).toBe(true);
      expect(t.lineHeight, name).toBeGreaterThanOrEqual(t.fontSize);
    }
  });

  it("keeps a field's own text at 16 or more, where iOS Safari stops zooming the page into it", () => {
    expect(token("input").fontSize).toBeGreaterThanOrEqual(16);
  });
});

describe("the scale, per role", () => {
  it("sets the page title, the feed post, the chat text and the drawer's rows at 24, 17, 15 and 17", () => {
    expect(token("title.large")).toMatchObject({ fontSize: 24, lineHeight: 30 });
    expect(token("title.card")).toMatchObject({ fontSize: 17, lineHeight: 22, fontWeight: "600" });
    expect(token("body")).toMatchObject({ fontSize: 15, lineHeight: 22 });
    expect(token("callout")).toMatchObject({ fontSize: 14, lineHeight: 21 });
    expect(token("row")).toMatchObject({ fontSize: 17, lineHeight: 22 });
  });
});
