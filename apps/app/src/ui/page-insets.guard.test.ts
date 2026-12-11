/**
 * A window's side safe-area insets (a Fold's cutout in landscape) were read by the chat header, the Hub and `<Screen>` and by nothing else, so a rotated Fold drew them
 * 81 px in from the composer and Tasks. The page's side edge is the frame's gutter (nav/frame.ts) and `<PageInsets>` (./page-insets.tsx) is the one boundary that takes the
 * sides out of the safe area. Fails when the root stack, or a window with a safe area of its own, is not under it; when a new `SafeAreaProvider` is made anywhere else; and
 * when a screen reads a side inset from anything but the context.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};

const SRC = filePathOf(new URL("..", import.meta.url));
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const sources = fs
  .readdirSync(SRC, { recursive: true })
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.d\.ts$/.test(f))
  .map((f) => ({ file: f, text: code(fs.readFileSync(`${SRC}${f}`, "utf8")) }));
const source = (file: string) => sources.find((s) => s.file === file)?.text ?? "";

/** The windows that make a safe area of their own: each puts the page's insets over what it draws. */
const PROVIDERS = ["ui/DetailSheet.tsx", "screens/sylo/_layout.tsx", "screens/pairing/add.tsx", "features/settings/shell/SettingsShell.tsx"];

/** The two that are native sheets under the status bar: each starts from the sheet's own insets (./page-insets `useSheetMetrics`), so its page never draws a frame too low. */
const SHEETS = ["screens/sylo/_layout.tsx", "features/settings/shell/SettingsShell.tsx"];

describe("the page's side edges come from one boundary", () => {
  it("finds the sources", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(source("ui/page-insets.tsx")).toContain("SafeAreaInsetsContext.Provider");
  });

  it("has the root stack under <PageInsets>", () => {
    expect(source("app/_layout.tsx")).toMatch(/<PageInsets>\s*<RootStack\s*\/>\s*<\/PageInsets>/);
  });

  it("has every SafeAreaProvider, and only those, with <PageInsets> directly inside", () => {
    const made = sources.filter((s) => /<SafeAreaProvider\b/.test(s.text)).map((s) => s.file);
    expect(made.sort()).toEqual([...PROVIDERS].sort());
    for (const file of PROVIDERS) expect(source(file)).toMatch(/<SafeAreaProvider\b[^>]*>\s*<PageInsets>/);
  });

  it("starts a native sheet's safe area from the sheet's own insets, not the window's", () => {
    for (const file of SHEETS) expect(source(file), file).toMatch(/<SafeAreaProvider initialMetrics=\{sheet\}>\s*<PageInsets>/);
  });

  it("has a screen take its side edge from the gutter, never from a window metric", () => {
    const reads = sources.filter((s) => /\binitialWindowMetrics\??\.insets\.(left|right)\b|\buseSafeAreaFrame\b/.test(s.text)).map((s) => s.file);
    expect(reads).toEqual([]);
  });
});
