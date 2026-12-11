/**
 * Every face of Sylo the chat draws rests as the header's does: it plays its idle once, then holds its still (presence/media/surface.ts
 * `RestingIdleProvider`; presence/media/resting-face.render.test.ts holds what the provider does). The first-run hero in the chat's body played its idle
 * at 24 frames a second for as long as the chat was open, scrolled off-screen or not: on the web each frame a video decode, a texture upload and a
 * canvas copy, the only drawing of an idle chat. A face that stays mounted where nobody can see it (the header's bust while the hero stands in its
 * place, the hero once it has scrolled under the header) is out of sight to its loops (design/useReducedMotion.ts `ScreenGate`) and plays nothing.
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as presence/media/surface.idle.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { recursive: true }): string[];
};
const src = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

/** The faces a chat file draws: each element of a creature that may move (not `live={false}`), where it starts in the file. */
function faces(text: string): { at: number; tag: string }[] {
  const out: { at: number; tag: string }[] = [];
  for (const m of text.matchAll(/<(SyloPresence|Avatar|FilmedCreature|Bust)\b[^>]*?\/?>/gs)) {
    if (/\blive=\{false\}/.test(m[0])) continue;
    out.push({ at: m.index ?? 0, tag: m[0] });
  }
  return out;
}

/** How many `<name …>` are open (opened and not yet closed) at `at` in the file. */
function openAt(text: string, at: number, name: string): number {
  const before = text.slice(0, at);
  const opened = before.match(new RegExp(`<${name}\\b[^>]*[^/]>`, "g"))?.length ?? 0;
  const closed = before.match(new RegExp(`</${name}>`, "g"))?.length ?? 0;
  return opened - closed;
}

/** The body of `function name(` in a file, up to the next top-level function. */
function functionBody(text: string, name: string): string {
  const from = text.indexOf(`function ${name}(`);
  expect(from, `${name} is drawn by this file`).toBeGreaterThanOrEqual(0);
  const next = text.slice(from + 1).search(/\n(?:export )?(?:function|const) \w/);
  return next < 0 ? text.slice(from) : text.slice(from, from + 1 + next);
}

describe("Sylo's faces in the chat", () => {
  // the break: a face mounted bare (as the first-run hero, the empty chat's and the signed-out page's were) plays its idle loop all the time it is mounted
  it("each rests between breaths, as the header's does", () => {
    const files = fs
      .readdirSync(new URL("./", import.meta.url), { recursive: true })
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
      .sort();
    const bare: string[] = [];
    let seen = 0;
    for (const f of files) {
      const text = src(`./${f}`);
      for (const face of faces(text)) {
        seen += 1;
        if (openAt(text, face.at, "RestingIdleProvider") <= 0) bare.push(`${f}: ${face.tag.replace(/\s+/g, " ").slice(0, 80)}`);
      }
    }
    // the header's bust, the first-run hero, the empty chat's and the signed-out page's faces at least
    expect(seen).toBeGreaterThanOrEqual(4);
    expect(bare).toEqual([]);
  });

  // the break: the header's bust kept playing at opacity 0 while the hero stood in its place
  it("the header's bust plays nothing while it is hidden", () => {
    const header = src("./ChatHeader.tsx");
    const bust = header.search(/<Bust\b/);
    expect(bust).toBeGreaterThan(0);
    expect(openAt(header, bust, "ScreenGate"), "the bust sits under a ScreenGate").toBeGreaterThan(0);
    const gate = [...header.slice(0, bust).matchAll(/<ScreenGate value=\{([^}]*)\}>/g)].at(-1)?.[1] ?? "";
    expect(gate).toMatch(/\bidentity\b/);
  });

  // the break: the hero went on playing once it had scrolled under the header, where nobody sees it
  it("the first-run hero plays nothing once it has scrolled under the header", () => {
    const chat = src("../../app/(app)/chat/index.tsx");
    // the chat knows when the hero has gone under the header (the list tells it, once per crossing), and hands that to the rows
    expect(chat).toContain("onPastTopCut={setPastHero}");
    // in sight is the hero not yet past the top: the other way round, it plays only under the header
    const handed = chat.match(/<(\w+) value=\{!pastHero\}>/);
    expect(handed, "a provider over the rows says the hero is in sight while it is not past the top").not.toBeNull();
    const hero = functionBody(src("./Messages.tsx"), "FirstRunHero");
    const seen = hero.match(new RegExp(`const (\\w+) = [^;]*\\buse\\(${handed?.[1]}\\)[^;]*;`));
    expect(seen, "the hero reads whether it is in sight").not.toBeNull();
    const face = hero.search(/<SyloPresence\b/);
    expect(face).toBeGreaterThan(0);
    expect(openAt(hero, face, "ScreenGate"), "the hero's face sits under a ScreenGate").toBeGreaterThan(0);
    const gate = [...hero.slice(0, face).matchAll(/<ScreenGate value=\{([^}]*)\}>/g)].at(-1)?.[1] ?? "";
    expect(gate, "the hero's gate is what it read").toBe(seen?.[1]);
  });
});
