// A file that is opening, or would not open: the viewer is open from the tap (no sheet first), shows bones while the file comes, says why when it can't, and
// offers Try again only where asking again can come out differently (client protocol, rule 1045).
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const buttons: { label: string; onPress: () => void }[] = [];
const seen: { preview: Record<string, unknown>[]; lightbox: Record<string, unknown>[]; folder: Record<string, unknown>[] } = {
  preview: [],
  lightbox: [],
  folder: [],
};
vi.mock("@/ui", () => ({
  Button: (props: { label: string; onPress: () => void }) => {
    buttons.push(props);
    return createElement("button", { type: "button" }, props.label);
  },
  Skeleton: ({ label }: { label: string }) => createElement("div", { "data-skeleton": label }),
  SkeletonText: () => null,
  Text: ({ children }: { children: ReactNode }) => createElement("p", null, children),
}));
vi.mock("react-native", () => ({
  StyleSheet: { create: <T>(styles: T) => styles },
  View: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));
// The load bar and the video player reach the native Expo runtime (haptics through the theme, the player), which a node test has none of.
const settle = vi.hoisted(() => ({ late: false }));
vi.mock("@/features/chat/attachments/preview/LoadBar", () => ({ LoadBar: () => null, useAfter: () => settle.late }));
vi.mock("@/features/chat/attachments/preview/VideoBody", () => ({ VideoBody: () => null }));
vi.mock("@/features/chat/attachments/Lightbox", () => ({
  LocalLightbox: (props: Record<string, unknown>) => {
    seen.lightbox.push(props);
    return null;
  },
}));
vi.mock("@/features/chat/attachments/preview/FilePreview", () => ({
  FilePreview: (props: Record<string, unknown>) => {
    seen.preview.push(props);
    return null;
  },
}));
vi.mock("./FolderView", () => ({
  FolderView: (props: Record<string, unknown>) => {
    seen.folder.push(props);
    return null;
  },
}));
vi.mock("@/fx/file-link", () => ({ FileLinks: ({ children }: { children: ReactNode }) => children }));
vi.mock("./preview", () => ({ useFilePreview: () => undefined }));

import { PendingBody } from "@/features/chat/attachments/preview/Pending";
import { Opening } from "./FileHost";

const loading = (name: string) => ({ phase: "loading", id: 1, name, got: 0, parts: 0 }) as const;
const failed = (again: boolean, name = "plan.md") => ({ phase: "failed", id: 1, name, words: "Words.", again }) as const;

describe("a file that is opening", () => {
  it("opens the file preview at once, with bones and no sheet before it", () => {
    seen.preview.length = 0;
    const html = renderToStaticMarkup(createElement(Opening, { opened: loading("plan.md"), onClose: () => {} }));
    expect(html).not.toContain("Opening it from your Mac");
    expect(seen.preview).toHaveLength(1);
    expect(seen.preview[0]).toMatchObject({ file: { name: "plan.md" }, pending: { phase: "loading" } });
  });

  it("opens a picture in the lightbox at once, waiting, and the same lightbox takes the picture when it comes", () => {
    seen.lightbox.length = 0;
    renderToStaticMarkup(createElement(Opening, { opened: loading("contact-sheet-landscape.png"), onClose: () => {} }));
    const held = { source: "s", uri: "data:image/png;base64,AAAA", release: () => {} };
    renderToStaticMarkup(
      createElement(Opening, {
        opened: { phase: "ready", id: 1, name: "contact-sheet-landscape.png", mime: "image/png", size: 10, held, picture: true, folder: "~/" },
        onClose: () => {},
      }),
    );
    expect(seen.preview).toHaveLength(1);
    const [waiting, ready] = seen.lightbox as { pictures: { id: string; wait?: unknown; uri?: string }[]; startId: string }[];
    expect(waiting?.pictures[0]).toMatchObject({ id: "1", wait: { phase: "loading" } });
    expect(ready?.pictures[0]).toMatchObject({ id: "1", uri: "data:image/png;base64,AAAA" });
    expect(waiting?.startId).toBe(ready?.startId);
  });

  it("hands the file to the same preview when it has come", () => {
    seen.preview.length = 0;
    const held = { source: "bytes", uri: "", release: () => {} };
    renderToStaticMarkup(
      createElement(Opening, {
        opened: { phase: "ready", id: 1, name: "plan.md", mime: "text/markdown", size: 4, held, picture: false, folder: "~/" },
        onClose: () => {},
      }),
    );
    expect(seen.preview[0]).toMatchObject({ file: { name: "plan.md", source: "bytes", size: 4 } });
    expect(seen.preview[0]?.pending).toBeUndefined();
  });
});

describe("the body of a file that is not there yet", () => {
  it("draws nothing for its first moments, then bones named for the file while it comes", () => {
    const render = () => renderToStaticMarkup(createElement(PendingBody, { pending: { phase: "loading" }, name: "plan.md", onClose: () => {} }));
    settle.late = false;
    expect(render()).not.toContain("data-skeleton");
    settle.late = true;
    expect(render()).toContain('data-skeleton="Opening plan.md"');
    settle.late = false;
  });
});

describe("a file that would not open", () => {
  it("passes Try again on where the failure can pass, and Try again asks again", () => {
    seen.preview.length = 0;
    const retry = vi.fn();
    renderToStaticMarkup(createElement(Opening, { opened: failed(true), onClose: () => {}, onRetry: retry }));
    const pending = seen.preview[0]?.pending as { phase: "failed"; words: string; onRetry?: () => void };
    expect(pending).toMatchObject({ phase: "failed", words: "Words." });
    buttons.length = 0;
    const html = renderToStaticMarkup(createElement(PendingBody, { pending, name: "plan.md", onClose: () => {} }));
    expect(html).toContain("Try again");
    expect(html).toContain("Close");
    buttons.find((b) => b.label === "Try again")?.onPress();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("offers Close alone where asking again changes nothing", () => {
    seen.preview.length = 0;
    renderToStaticMarkup(createElement(Opening, { opened: failed(false), onClose: () => {}, onRetry: () => {} }));
    const pending = seen.preview[0]?.pending as { phase: "failed"; words: string; onRetry?: () => void };
    const html = renderToStaticMarkup(createElement(PendingBody, { pending, name: "plan.md", onClose: () => {} }));
    expect(html).not.toContain("Try again");
    expect(html).toContain("Close");
  });
});

describe("a folder that is opening", () => {
  const page = {
    phase: "folder",
    id: 1,
    path: "~/app/src",
    name: "src",
    entries: [{ name: "a.ts", kind: "file" }],
    more: 2,
    truncated: false,
    back: ["~/app"],
  } as const;

  it("opens the folder's page, with its listing and a way back where a folder was above it, and never the file preview", () => {
    seen.preview.length = 0;
    seen.folder.length = 0;
    renderToStaticMarkup(createElement(Opening, { opened: page, onClose: () => {}, onEnter: () => {}, onBack: () => {} }));
    expect(seen.preview).toHaveLength(0);
    expect(seen.folder[0]).toMatchObject({ name: "src", canGoBack: true, page: { phase: "folder", more: 2 } });
    renderToStaticMarkup(createElement(Opening, { opened: { ...page, back: [] }, onClose: () => {}, onEnter: () => {}, onBack: () => {} }));
    expect(seen.folder[1]).toMatchObject({ canGoBack: false });
  });

  it("is open from the tap with bones while the listing comes, and says why when it can't, with Try again where it can pass", () => {
    seen.folder.length = 0;
    const retry = vi.fn();
    const folder = { path: "~/app/src", back: [] };
    renderToStaticMarkup(createElement(Opening, { opened: { ...loading("src"), folder }, onClose: () => {}, onRetry: retry }));
    expect(seen.folder[0]).toMatchObject({ name: "src", pending: { phase: "loading" } });
    expect(seen.folder[0]?.page).toBeUndefined();
    renderToStaticMarkup(
      createElement(Opening, {
        opened: { ...failed(true, "src"), folder: { ...folder, back: ["~/app"] } },
        onClose: () => {},
        onRetry: retry,
        onBack: () => {},
      }),
    );
    expect(seen.folder[1]).toMatchObject({ canGoBack: true, pending: { phase: "failed", words: "Words." } });
    (seen.folder[1]?.pending as { onRetry?: () => void } | undefined)?.onRetry?.();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("returns a file opened out of a folder to that folder when it is closed, and closes any other", () => {
    seen.preview.length = 0;
    const [back, close] = [vi.fn(), vi.fn()];
    const from = { path: "~/app/src", back: [] };
    renderToStaticMarkup(createElement(Opening, { opened: { ...loading("a.ts"), from }, onClose: close, onBack: back }));
    (seen.preview[0]?.onClose as (() => void) | undefined)?.();
    expect([back.mock.calls.length, close.mock.calls.length]).toEqual([1, 0]);
    renderToStaticMarkup(createElement(Opening, { opened: loading("a.ts"), onClose: close, onBack: back }));
    (seen.preview[1]?.onClose as (() => void) | undefined)?.();
    expect([back.mock.calls.length, close.mock.calls.length]).toEqual([1, 1]);
  });
});
