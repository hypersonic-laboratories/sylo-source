/**
 * Whose key it is (ui/keyOwner.ts): the one rule for every handler that listens above a control. A web check found three screens
 * that broke it one by one: the Library's window handler opened a file on Enter, and previewed one on Space, while its storage-line link had the focus; a
 * Mepedia chip's Space reached its row; the hidden "Jump to the latest" circle ate clicks. Here the rule itself, then a guard over every screen that listens
 * on the window, so a new listener that takes Enter, Space or an arrow cannot skip it.
 */
import { describe, expect, it } from "vitest";

import { node } from "./headlessChrome.ts";
import { controlOf, isActivationKey, type KeyElement, keyIsAControls } from "./keyOwner.ts";

/** A stand-in for a DOM element: a tag, attributes, the element it sits in. */
const el = (tagName: string, attrs: Record<string, string> = {}, parent: KeyElement | null = null, more: Partial<KeyElement> = {}): KeyElement => ({
  tagName,
  parentElement: parent,
  getAttribute: (name: string) => attrs[name] ?? null,
  ...more,
});

const page = el("BODY");
const grid = el("DIV", { id: "library-wide" }, page);
const tile = el("DIV", { role: "button" }, grid, { id: "lib-abc" });
const footerLink = el("DIV", { role: "link" }, grid);
const footerText = el("SPAN", {}, footerLink);
const row = el("DIV", { role: "button" }, page);
const chip = el("DIV", { role: "link" }, row);
const chipWords = el("SPAN", {}, chip);
const field = el("INPUT", {}, grid);
const slider = el("DIV", { role: "slider" }, page);
const radio = el("DIV", { role: "radio" }, page);
const isTile = (c: KeyElement) => c.id?.startsWith("lib-") === true;

describe("the control that has a key", () => {
  it("is the nearest link, button, switch or field at or above the target; none when the key was pressed on the page", () => {
    expect(controlOf(footerLink)).toBe(footerLink);
    expect(controlOf(footerText)).toBe(footerLink);
    expect(controlOf(chipWords)).toBe(chip);
    expect(controlOf(field)).toBe(field);
    expect(controlOf(el("BUTTON", {}, grid))?.tagName).toBe("BUTTON");
    expect(controlOf(el("A", {}, grid))?.tagName).toBe("A");
    expect(controlOf(grid)).toBeNull();
    expect(controlOf(page)).toBeNull();
    expect(controlOf(undefined)).toBeNull();
    expect(controlOf(null)).toBeNull();
    expect(controlOf({})).toBeNull();
  });

  it("is the nearest, not the outermost: a link inside a button row is the link", () => {
    expect(controlOf(chip)).toBe(chip);
    expect(controlOf(chip)).not.toBe(row);
  });

  it("knows a contenteditable and a textbox role as fields", () => {
    expect(keyIsAControls({ key: "a", target: el("DIV", {}, page, { isContentEditable: true }) })).toBe(true);
    expect(keyIsAControls({ key: "a", target: el("DIV", { role: "textbox" }, page) })).toBe(true);
  });
});

describe("a key pressed on a control is the control's", () => {
  it("Enter and Space on a focused link, a button or a switch belong to it, whatever listens above (D1: the Library's storage line)", () => {
    for (const key of ["Enter", " "]) {
      expect(keyIsAControls({ key, target: footerLink })).toBe(true);
      expect(keyIsAControls({ key, target: footerText })).toBe(true);
      expect(keyIsAControls({ key, target: el("BUTTON", {}, grid) })).toBe(true);
      expect(keyIsAControls({ key, target: el("DIV", { role: "switch" }, grid) })).toBe(true);
    }
  });

  it("a link inside a row is the link's, not the row's (D2: a Mepedia chip in a fact row)", () => {
    for (const key of ["Enter", " "]) expect(keyIsAControls({ key, target: chip })).toBe(true);
  });

  it("any key typed in a field is the field's", () => {
    for (const key of ["a", "Enter", " ", "ArrowLeft", "Backspace", "/", "Delete"]) expect(keyIsAControls({ key, target: field })).toBe(true);
  });

  it("the arrows are the control's only where the control moves with them: a slider, a radio, a tab", () => {
    for (const target of [slider, radio, el("DIV", { role: "tab" }, page)])
      for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) expect(keyIsAControls({ key, target })).toBe(true);
    // a link or a button has no use for the arrows: the container's own arrows still work from there
    for (const target of [footerLink, chip, el("BUTTON", {}, grid)])
      for (const key of ["ArrowLeft", "ArrowDown"]) expect(keyIsAControls({ key, target })).toBe(false);
  });

  it('other keys pass through a link: a container\'s shortcuts ("/", Delete, Escape, a chord) still work from there', () => {
    for (const key of ["/", "Delete", "Escape", "a"]) expect(keyIsAControls({ key, target: footerLink })).toBe(false);
  });
});

describe("a key that is nobody's control's is the container's", () => {
  it("pressed on the page or a plain box, nothing holds it", () => {
    for (const key of ["Enter", " ", "ArrowRight", "/"]) {
      expect(keyIsAControls({ key, target: page })).toBe(false);
      expect(keyIsAControls({ key, target: grid })).toBe(false);
    }
  });

  it("a control the container manages is its own: the Library's tiles keep Enter, Space and the arrows with the grid", () => {
    for (const key of ["Enter", " ", "ArrowRight"]) expect(keyIsAControls({ key, target: tile }, isTile)).toBe(false);
    // …and every other control inside it keeps its keys
    for (const key of ["Enter", " "]) expect(keyIsAControls({ key, target: footerLink }, isTile)).toBe(true);
    // a button INSIDE a tile is that button's
    const more = el("DIV", { role: "button" }, tile);
    expect(keyIsAControls({ key: "Enter", target: more }, isTile)).toBe(true);
  });

  it("names the activation keys", () => {
    expect(["Enter", " ", "Spacebar"].every(isActivationKey)).toBe(true);
    expect(["a", "Tab", "Escape", "ArrowDown"].some(isActivationKey)).toBe(false);
  });
});

// ── the guard: no screen's window listener takes Enter, Space or an arrow without asking whose key it is

const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { recursive: boolean }): string[];
  readFileSync(path: URL, encoding: "utf8"): string;
};
const SRC = new URL("../", import.meta.url);
const sources = fs
  .readdirSync(SRC, { recursive: true })
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ file: f, text: fs.readFileSync(new URL(f, SRC), "utf8") }));
/** Code only: comments and strings that explain what is absent may say anything. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const LISTENS = /(?:window|document)\.addEventListener\(\s*["'`]key(?:down|press|up)["'`]/;

/**
 * The files that listen on the window or the document for keys and are NOT governed by the rule, each with why: they read no Enter, Space or arrow (a chord, Escape,
 * the modality of the last key). A file added here that starts to read one fails the second check below, and moves to keyIsAControls.
 */
const NO_ACTIVATION_KEYS: Record<string, string> = {
  "features/mepedia/tab/TabView.tsx": "the / that goes to the lists' search, never while a field has the focus",
  "ui/Banner.tsx": "Escape closes it",
  "ui/keyboard-focus.ts": "reads whether the key was a shortcut, not which key",
  "ui/escape.ts": "Escape only",
  "nav/sylonav/ShellTip.web.tsx": "any key puts the tooltip away; it never reads which key or takes one",
  "features/voice/VoiceRecorderBar.tsx": "Escape only",
  "features/sylo/SyloPanel.web.tsx": "Escape only",
  "features/sidechats/SideDrawer.web.tsx": "the sidebar chord",
  "features/hands/ActivityShortcut.tsx": "the Activity chord",
  "nav/sylonav/SyloNav.web.tsx": "the tab and Settings chords",
  "features/stickers/celebrate/use-gate-facts.ts": "re-reads the focus after any key, reads no key",
  "features/web-device/KeyFrameHost.web.tsx": "any key or pointer is only the person using the page, told to the key page's idle lock; it reads no key",
  "nav/sylonav/RailFoot.web.tsx": "Escape only (the Sparks card beside the rail)",
  "nav/sylonav/useRailDrag.web.ts": "Escape only (puts a carried app back)",
  "apps/code/PanelDock.web.tsx": "Escape only (a panel's arrange menu), and the side panel's chords (⇧⌘D, ⇧⌘B, ⇧⌘F, ⌘J)",
  "apps/code/SessionRail.web.tsx": "Escape only (the rail's card over the thread)",
  "apps/code/CodeSidebarParts.web.tsx": "Escape only (a sidebar group's menu)",
};

describe("every listener on the window that takes Enter, Space or an arrow asks whose key it is", () => {
  const listeners = sources.filter((s) => LISTENS.test(code(s.text)));

  it("finds the listeners (the guard reads the real source)", () => {
    expect(listeners.length).toBeGreaterThanOrEqual(8);
  });

  it("each one is either governed by keyIsAControls or named, with its reason, as taking none of those keys", () => {
    for (const { file, text } of listeners) {
      const governed = /\bkeyIsAControls\(/.test(code(text));
      expect(
        governed || file in NO_ACTIVATION_KEYS,
        `${file} listens for keys on the window: ask keyIsAControls(event) before taking Enter, Space or an arrow, or say in NO_ACTIVATION_KEYS why it takes none`,
      ).toBe(true);
    }
  });

  it("a file named as taking none of them reads none: no Enter, Space or arrow in its listener's file", () => {
    for (const file of Object.keys(NO_ACTIVATION_KEYS)) {
      const text = code(sources.find((s) => s.file === file)?.text ?? "");
      expect(text, `${file} is named but not found`).not.toBe("");
      expect(text, `${file} reads Enter, Space or an arrow: use keyIsAControls and take it off NO_ACTIVATION_KEYS`).not.toMatch(
        /key\s*===?\s*["'](?:Enter| |Spacebar|Arrow\w+)["']/,
      );
    }
  });

  it("the Library's grid asks before it opens, previews or moves (a focused link or button keeps its Enter and Space)", () => {
    const text = code(sources.find((s) => s.file === "features/library/LibraryWide.tsx")?.text ?? "");
    const asked = text.indexOf("keyIsAControls(e, isTile)");
    expect(asked).toBeGreaterThan(0);
    // before the first key it takes
    expect(asked).toBeLessThan(text.indexOf('e.key === "Enter"'));
    expect(asked).toBeLessThan(text.indexOf('e.key === " "'));
    expect(asked).toBeLessThan(text.indexOf('e.key === "ArrowRight"'));
  });
});
