// An open Locked relocks after 5 minutes with no touch, whatever the store does meanwhile (spec 2.3.3): the screen is drawn as React draws it, and its effects run
// when their dependencies change, the way React runs them (server rendering runs none).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOCK_IDLE_MS } from "./lock-rules";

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
  useNavigation: () => ({ addListener: () => () => undefined, getState: () => ({ index: 1 }), goBack: () => undefined }),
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

async function openLocked() {
  vi.resetModules();
  const store = await import("./locked-store");
  const { sampleWorld } = await import("./sample-world");
  const { LockedScreen } = await import("./LockedScreen");
  store.setLockedWorld(sampleWorld());
  await store.lockSession().open();
  expect(store.lockSession().phase).toBe("open");
  return { store, draw: screen(() => void renderToStaticMarkup(createElement(LockedScreen))) };
}

describe("Locked's idle lock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("relocks 5 minutes after the last touch though the store changes every 15 seconds", async () => {
    const { store, draw } = await openLocked();
    draw();
    for (let at = 15_000; at < LOCK_IDLE_MS; at += 15_000) {
      vi.advanceTimersByTime(15_000);
      // a refresh, a retry or an update: the store changes and the screen is drawn again
      store.askLockedSetup();
      draw();
      expect(store.lockSession().phase).toBe("open");
    }
    vi.advanceTimersByTime(15_000);
    expect(store.lockSession().phase).toBe("closed");
  });

  it("a touch starts the 5 minutes again", async () => {
    const { store, draw } = await openLocked();
    draw();
    vi.advanceTimersByTime(LOCK_IDLE_MS - 1000);
    store.lockSession().touch();
    vi.advanceTimersByTime(LOCK_IDLE_MS - 1000);
    store.askLockedSetup();
    draw();
    expect(store.lockSession().phase).toBe("open");
    vi.advanceTimersByTime(1000);
    expect(store.lockSession().phase).toBe("closed");
  });
});
