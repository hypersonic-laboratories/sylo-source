// Tapping Locked asks for the device's check at once: a pass opens the folder, a cancel goes back, and nothing between them is drawn (spec 2.3.3). The screen is
// drawn as React draws it, and its effects run when their dependencies change, the way React runs them (server rendering runs none).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const went: string[] = [];
const effects: Array<{ run: () => undefined | (() => void); deps: readonly unknown[] | undefined }> = [];
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (run: () => undefined | (() => void), deps?: readonly unknown[]) => void effects.push({ run, deps }),
}));
vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({
  router: { push: () => undefined, replace: () => undefined },
  useNavigation: () => ({ addListener: () => () => undefined, getState: () => ({ index: 1 }), goBack: () => void went.push("back"), isFocused: () => true }),
  useFocusEffect: () => undefined,
}));
vi.mock("@/core/device/secure-screen", () => ({ useBackgrounded: () => false, useSecureScreen: () => undefined }));
vi.mock("@/design", () => ({
  radius: { row: 12, card: 16, tile: 14 },
  layout: { gutter: { compact: 16 }, hit: 44 },
  useTheme: () => ({ colors: new Proxy({}, { get: () => new Proxy({}, { get: () => "#000" }) }), elevation: { card: "none" } }),
}));
vi.mock("@/nav/frame", () => ({ PageFrame: ({ children }: { children?: unknown }) => children }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0 }));
vi.mock("@/nav/TabTitle", () => ({ TabTitle: () => null }));
vi.mock("../DriveBars", () => ({ addMenu: () => ({ label: "Add", hint: "", items: [] }) }));
vi.mock("../drive-tree", () => ({ buildTree: () => ({ path: () => [] }) }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: ({ children }: { children?: unknown }) => h("span", null, children as never),
    Button: ({ label }: { label: string }) => h("button", null, label),
    PressableScale: ({ children }: { children?: unknown }) => h("div", null, children as never),
    DetailSheet: () => null,
  };
});
vi.mock("../DriveFolders", () => ({ Glyph: () => null, BackButton: () => null, FolderRow: () => null, PathLine: () => null }));
vi.mock("../Face", () => ({ faceCorner: () => 10 }));
vi.mock("../DriveSheets", () => ({ DeleteSheet: () => null, NameSheet: () => null }));
vi.mock("../pick-files", () => ({ pickFiles: async () => [], pickPhotos: async () => [], CAN_PICK_PHOTOS: false }));
vi.mock("./LockedParts", () => ({ PasswordOpenSheet: () => null, PasswordSettingsSheet: () => null, SetupSheet: () => null, LockedCard: () => null }));
vi.mock("./LockedViewer", () => ({ LockedViewer: () => null }));
vi.mock("./download-locked", () => ({ canDownload: () => false, downloadLocked: async () => undefined }));
vi.mock("./upload-into-locked", () => ({ uploadIntoLocked: async () => ({ ok: true }) }));

/** Draws the screen, then runs the effects whose dependencies differ from the draw before, as React does (the first draw runs all). */
function screen(draw: () => void) {
  let last: Array<readonly unknown[] | undefined> | undefined;
  return () => {
    effects.length = 0;
    draw();
    const now = [...effects];
    now.forEach((effect, at) => {
      const before = last?.[at];
      const same =
        before !== undefined && effect.deps !== undefined && effect.deps.length === before.length && effect.deps.every((d, i) => Object.is(d, before[i]));
      if (!same) effect.run();
    });
    last = now.map((effect) => effect.deps);
  };
}

async function front(check: "passed" | "cancelled" | "failed", options: { check?: boolean; password?: string } = {}) {
  vi.resetModules();
  const store = await import("./locked-store");
  const { sampleWorld } = await import("./sample-world");
  const { LockedScreen } = await import("./LockedScreen");
  const world = sampleWorld(options);
  store.setLockedWorld(options.check === false ? world : { ...world, check: async () => check });
  let markup = "";
  // one mounted screen: the second draw is the same instance's, with the refs the first left
  const mounted = () => {
    markup = renderToStaticMarkup(createElement(LockedScreen));
  };
  return { store, draw: screen(mounted), html: () => markup };
}

describe("Locked asks for the check as it comes to the front", () => {
  beforeEach(() => {
    went.length = 0;
  });

  it("asks at once, opens on a pass, and a view about to ask draws no closed card", async () => {
    const { store, draw, html } = await front("passed");
    draw();
    expect(html()).not.toContain("Use ");
    expect(store.lockSession().phase).toBe("checking");
    await vi.waitFor(() => expect(store.lockSession().phase).toBe("open"));
    expect(went).toEqual([]);
  });

  it("goes back when the check is cancelled", async () => {
    const { store, draw } = await front("cancelled");
    draw();
    await vi.waitFor(() => expect(went).toEqual(["back"]));
    expect(store.lockSession().phase).toBe("closed");
  });

  it("stays when the check fails, so its words and the way to try again show", async () => {
    const { store, draw } = await front("failed");
    draw();
    await vi.waitFor(() => expect(store.lockSession().why).toBe("failed"));
    expect(went).toEqual([]);
  });
});
