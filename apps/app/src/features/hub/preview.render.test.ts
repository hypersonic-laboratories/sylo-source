/**
 * The Hub as a research preview: the quiet tag beside its name, and the note the first time an app is added, which opens once on this device, is remembered
 * there, is heard by a screen reader, and says its few words with one button. Each fails when the tag leaves the title, the note opens a second time, or the
 * note grows a second act.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const announce = vi.hoisted(() => vi.fn());

vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const box = (props: { children?: ReactNode; testID?: string; style?: unknown }) =>
    h("div", { "data-testid": props.testID, "data-style": JSON.stringify(props.style) }, props.children);
  return { View: box, StyleSheet: { create: (sheet: object) => sheet, hairlineWidth: 1 } };
});
vi.mock("@/design", () => ({
  announce,
  duration: { quick: 160 },
  ms: (n: number) => n,
  radius: { full: 999 },
  useTheme: () => ({ colors: { bg: { muted: "#muted", canvas: "#canvas" } } }),
}));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: ({ children, color, variant }: { children?: ReactNode; color?: string; variant?: string }) =>
      h("span", { "data-color": color, "data-variant": variant }, children),
    Button: ({ label, testID }: { label: string; testID?: string }) => h("button", { "data-testid": testID }, label),
    DetailSheet: ({ label, header, children }: { label: string; header?: ReactNode; children?: ReactNode }) =>
      h("dialog", { "aria-label": label }, header, children),
  };
});
vi.mock("./look", async () => {
  const { createElement: h } = await import("react");
  return { T: ({ children, kind }: { children?: ReactNode; kind?: string }) => h("h1", { "data-kind": kind }, children) };
});

import { kv } from "@/state/storage";
import { HubTitle } from "./hub-title";
import { PreviewNote, PreviewNoteHost } from "./PreviewNote";
import { notePreviewOnce, PREVIEW_LINES, useHubPreview } from "./preview";
import { PreviewTag } from "./preview-tag";

const html = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(node);

beforeEach(() => {
  useHubPreview.setState({ seen: false, open: false });
  announce.mockClear();
});

describe("the research preview tag", () => {
  it("is an app's, never the Hub's: the Hub's large title stands alone", () => {
    const out = html(createElement(HubTitle, { title: "Hub" }));
    expect(out).toContain('<h1 data-kind="large">Hub</h1>');
    expect(out).not.toContain("Research preview");
    expect(html(createElement(PreviewTag, { testID: "hub-detail-preview" }))).toContain(">Research preview</span>");
  });

  it("is quiet: secondary words on the muted fill, at caption size", () => {
    const out = html(createElement(PreviewTag, {}));
    expect(out).toContain('data-color="secondary"');
    expect(out).toContain('data-variant="caption.strong"');
    expect(out).toContain("#muted");
  });

  it("on a row that is itself the muted fill, stands on the page's ground so it still shows", () => {
    const out = html(createElement(PreviewTag, { onMuted: true }));
    expect(out).toContain("#canvas");
    expect(out).not.toContain("#muted");
  });
});

describe("the note on the first app added", () => {
  it("is not there until an app is added", () => {
    expect(html(createElement(PreviewNoteHost))).toBe("");
  });

  it("opens the first time, with its title, one short line and one button, and is heard", () => {
    notePreviewOnce();
    expect(useHubPreview.getState().open).toBe(true);
    // a server render reads a store's first state, so the note itself is drawn here; the host draws it while `open` is true
    const out = html(createElement(PreviewNote));
    expect(out).toContain('aria-label="Research preview"');
    expect(out).toContain(PREVIEW_LINES.body);
    expect(out.match(/<button/gu)).toHaveLength(1);
    expect(out).toContain('data-testid="hub-preview-ok">Got it</button>');
    expect(announce).toHaveBeenCalledWith("Research preview. Hub apps are new and may change. Tell us what breaks.");
  });

  it("opens once: a later add, after it was put away, shows nothing and says nothing", () => {
    notePreviewOnce();
    useHubPreview.getState().dismiss();
    announce.mockClear();
    notePreviewOnce();
    expect(useHubPreview.getState().open).toBe(false);
    expect(announce).not.toHaveBeenCalled();
  });

  it("is remembered on this device, and only whether it was seen", () => {
    notePreviewOnce();
    const kept = JSON.parse(kv.getString("sylo.hub.preview-seen") ?? "{}") as { state?: unknown };
    expect(kept.state).toEqual({ seen: true });
  });

  it("reads as written: short, no dash, no worker named", () => {
    expect(PREVIEW_LINES.tag).toBe("Research preview");
    expect(PREVIEW_LINES.ok).toBe("Got it");
    for (const line of [PREVIEW_LINES.tag, PREVIEW_LINES.body, PREVIEW_LINES.ok]) {
      expect(line.length).toBeLessThan(80);
      expect(line).not.toMatch(/[–—]/u);
      expect(line).not.toMatch(/agent|assistant|bot\b|worker/iu);
    }
  });
});
