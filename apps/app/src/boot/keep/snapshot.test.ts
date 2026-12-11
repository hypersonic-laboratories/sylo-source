// The snapshot the keeper writes (./snapshot.ts): the chat as the whitelist takes it, with the sheets it is drawn by; never with a dialog open or over the limits, and
// never with a secret, a password, a control's value or a hidden tab in it.
import { describe, expect, it } from "vitest";
import { PAINT_MAX_BYTES } from "../../core/cache/paint-slot.ts";
import { el, type FakeEl } from "../paint/fake-dom.ts";
import { type SnapshotEnv, sheetsText, takeSnapshot } from "./snapshot.ts";

function envFor(root: FakeEl | null, more: Partial<SnapshotEnv> = {}): SnapshotEnv {
  return {
    root,
    hasOverlay: () => false,
    sheets: () => ".r-a{display:flex}",
    fonts: () => '@font-face{font-family:Inter;src:url("/assets/inter.woff2")}',
    origin: "https://app.example",
    width: 390,
    scheme: "dark",
    now: () => 5,
    minor: 273,
    ...more,
  };
}

function chatPage() {
  const area = el("textarea", { "data-paint": "composer", placeholder: "Message" }, "unsent private draft");
  area.value = "unsent private draft";
  const password = el("input", { type: "password", value: "hunter2" });
  const vault = el("div", { "data-no-paint": "" }, "4242 4242 4242 4242");
  const tab = el("div", {}, "Vault tab: password lantern-5");
  tab.visible = false;
  return el("div", {}, el("div", {}, "Lisbon weekend"), area, password, vault, tab);
}

describe("the snapshot", () => {
  it("holds the chat's words, the width class, the scheme, the sheets and the faces", () => {
    const slot = takeSnapshot(envFor(chatPage()));
    expect(slot).toMatchObject({ v: 1, at: 5, minor: 273, width: "compact", scheme: "dark" });
    expect(slot?.style).toContain(".r-a{display:flex}");
    expect(slot?.style).toContain("font-family:Inter");
    expect(JSON.stringify(slot?.tree)).toContain("Lisbon weekend");
  });

  it("keeps the page's own icon font and picture as paths, and none of another origin's", () => {
    const face = (url: string) => `@font-face{font-family:Icons;src:url("${url}")}`;
    const avatar = el("img", { src: "https://app.example/assets/assets/sylo.png", alt: "" });
    const stranger = el("img", { src: "https://cdn.example/assets/sylo.png", alt: "" });
    stranger.rect = { width: 12, height: 12 };
    const slot = takeSnapshot(
      envFor(el("div", {}, avatar, stranger, "words"), {
        sheets: () => `${face("https://app.example/assets/node_modules/icons.ttf")}\n${face("https://cdn.example/icons.ttf")}`,
      }),
    );
    expect(slot?.style).toContain('url("/assets/node_modules/icons.ttf")');
    expect(slot?.style).not.toContain("cdn.example");
    expect(slot?.style).not.toContain("app.example");
    expect(JSON.stringify(slot?.tree)).toContain('"src":"/assets/assets/sylo.png"');
    expect(JSON.stringify(slot?.tree)).not.toContain("cdn.example");
  });

  it("holds none of a password field, a data-no-paint surface, a textarea's words or a hidden tab", () => {
    const text = JSON.stringify(takeSnapshot(envFor(chatPage())));
    for (const gone of ["hunter2", "4242", "unsent private draft", "lantern-5", "Vault tab"]) {
      expect(text).not.toContain(gone);
    }
  });

  it("is not taken with a dialog or sheet open, without a root, of an empty page, or over its size", () => {
    expect(takeSnapshot(envFor(chatPage(), { hasOverlay: () => true }))).toBeUndefined();
    expect(takeSnapshot(envFor(null))).toBeUndefined();
    expect(takeSnapshot(envFor(el("div")))).toBeUndefined();
    const long = "x".repeat(15000);
    const page = el("div", {}, ...Array.from({ length: Math.ceil(PAINT_MAX_BYTES / 15000) + 2 }, () => el("div", {}, long)));
    expect(takeSnapshot(envFor(page))).toBeUndefined();
  });

  it("cleans the sheets it keeps: no @import, no request off this origin", () => {
    const slot = takeSnapshot(envFor(chatPage(), { sheets: () => '@import url("https://evil.example/a.css");.a{background:url(https://evil.example/t.gif)}' }));
    expect(slot?.style).not.toContain("evil.example");
    expect(slot?.style).not.toContain("@import");
  });
});

describe("the sheets of a document", () => {
  it("are the runtime <style> sheets, not the page's static ones", () => {
    class FakeElement {
      readonly tagName: string;
      readonly id: string;
      constructor(tagName: string, id: string) {
        this.tagName = tagName;
        this.id = id;
      }
    }
    const sheet = (tag: string, id: string, rules: string[]) => ({ ownerNode: new FakeElement(tag, id), cssRules: rules.map((cssText) => ({ cssText })) });
    const previous = Reflect.get(globalThis, "Element");
    Reflect.set(globalThis, "Element", FakeElement);
    try {
      const text = sheetsText({
        styleSheets: [
          sheet("STYLE", "expo-reset", ["#root{height:100%}"]),
          sheet("STYLE", "sylo-shell", ["html{color:red}"]),
          sheet("STYLE", "react-native-stylesheet", [".r-a{display:flex}", ".r-b{color:red}"]),
          sheet("LINK", "", [".linked{}"]),
        ] as unknown as StyleSheetList,
      });
      expect(text).toBe(".r-a{display:flex}\n.r-b{color:red}");
    } finally {
      Reflect.set(globalThis, "Element", previous);
    }
  });
});
