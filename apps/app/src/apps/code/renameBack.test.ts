/**
 * Android's Back during an Archive or Unarchive row's hand-off. The row closes the menu's window and, a beat later, runs the action; between the two no window of ours
 * existed, so a Back there went to the navigator and left Remote, a root, for the launcher. One handler now answers Back from the row's tap until the action has run
 * (./holdBack.ts): it is consumed and the action still runs. Rename and Delete are dialogs inside the menu's own window and hand nothing off.
 */
import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const seen = vi.hoisted(() => ({
  os: "android",
  listeners: [] as (() => boolean)[],
  modal: null as null | { onRequestClose?: () => void },
  presses: {} as Record<string, () => void>,
}));

vi.mock("react-native", () => {
  const passthrough = (props: { children?: unknown }) => props.children ?? null;
  return {
    Platform: {
      get OS() {
        return seen.os;
      },
    },
    BackHandler: {
      addEventListener: (_event: string, run: () => boolean) => {
        seen.listeners.push(run);
        return {
          remove: () => {
            seen.listeners = seen.listeners.filter((l) => l !== run);
          },
        };
      },
    },
    Modal: (props: { onRequestClose?: () => void; children?: unknown }) => {
      seen.modal = props;
      return props.children ?? null;
    },
    Pressable: passthrough,
    TextInput: passthrough,
    StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} },
    useWindowDimensions: () => ({ width: 390, height: 800 }),
  };
});
vi.mock("react-native-reanimated", () => ({ default: { View: (props: { children?: unknown }) => props.children ?? null } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-symbols", () => ({}));
vi.mock("@/design", () => ({
  announce: () => () => undefined,
  FloatScope: (props: { children?: unknown }) => props.children ?? null,
  haptic: () => undefined,
  layout: { hit: 44 },
  ms: (n: number) => n,
  radius: { panel: 12, row: 10 },
  typeScale: { body: { lineHeight: 20 }, input: { fontSize: 16 } },
  useReducedMotion: () => true,
  useTheme: () => ({ elevation: { lift: "" } }),
}));
vi.mock("@/features/chat/hold-motion", () => ({ CLOSE_MS: 110, grow: () => undefined, shrink: () => undefined }));
vi.mock("@/features/chat/MenuRow", () => ({
  menuKeys: () => undefined,
  useFirstItemFocus: () => undefined,
  MenuRow: (props: { label: string; onPress: () => void }) => {
    seen.presses[props.label] = props.onPress;
    return null;
  },
}));
vi.mock("@/features/sidechats/menu-place", () => ({ CARD_PAD: 6, CARD_W: 240, itemHeight: () => 44 }));
vi.mock("@/features/sidechats/ThreadMenu", () => ({ Dialog: () => null }));
vi.mock("@/ui", () => ({ Backdrop: () => null, Glass: (props: { children?: unknown }) => props.children ?? null }));
vi.mock("@/ui/useFontScale", () => ({ useFontScale: () => 1 }));

const { SessionMenu } = await import("./SessionMenu");
const { holdBack } = await import("./holdBack");

const CLOSE_MS = 110;
const calls = { rename: 0, archive: 0 };

function Host(props: { onArchive?: () => void }) {
  // the parent lets go of the menu when it asks to be closed, as useSessionMenu does
  const [hang, setHang] = useState<{ top: number; end: number } | null>({ top: 100, end: 16 });
  return createElement(SessionMenu, {
    hang,
    name: "Fix the sync bug",
    needsYou: false,
    program: "Claude Code",
    computer: "Bison",
    onRename: () => {
      calls.rename += 1;
    },
    onArchive:
      props.onArchive ??
      (() => {
        calls.archive += 1;
      }),
    onUnarchive: () => undefined,
    onDelete: () => undefined,
    onClose: () => setHang(null),
  });
}

/** Android's Back as the activity delivers it: the newest listener first; true when one of ours answered. */
const emitBack = () => {
  for (const run of [...seen.listeners].reverse()) if (run()) return true;
  return false;
};

let root: ReturnType<typeof hookRoot>;
const advance = (ms: number) => {
  vi.advanceTimersByTime(ms);
  root.flush();
};

beforeEach(() => {
  vi.useFakeTimers();
  seen.os = "android";
  seen.listeners = [];
  seen.modal = null;
  seen.presses = {};
  calls.rename = 0;
  calls.archive = 0;
  root = hookRoot();
  root.render(createElement(Host));
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("Back during an Archive row's hand-off", () => {
  it("Rename is a dialog in the menu's own window: it hands nothing off and holds no Back", () => {
    seen.presses.Rename?.();
    root.flush();
    expect(seen.listeners).toHaveLength(0);
    advance(1000);
    expect(calls.rename).toBe(0);
    expect(emitBack()).toBe(false);
  });

  it("lets go of the hold even when the next step throws: Back reaches the navigator again", () => {
    // the next step fails; the timer's error is the test's to see, the hold must still be gone
    const boom = vi.fn(() => {
      throw new Error("boom");
    });
    root.unmount();
    seen.listeners = [];
    root = hookRoot();
    root.render(createElement(Host, { onArchive: boom }));
    seen.presses.Archive?.();
    root.flush();
    expect(seen.listeners).toHaveLength(1);
    expect(() => advance(CLOSE_MS * 2)).toThrow("boom");
    expect(boom).toHaveBeenCalledTimes(1);
    expect(seen.listeners).toHaveLength(0);
    expect(emitBack()).toBe(false);
  });

  it("an Archive hand-off consumes Back and the archive still runs", () => {
    seen.presses.Archive?.();
    root.flush();
    advance(150);
    expect(emitBack()).toBe(true);
    advance(1000);
    expect(calls.archive).toBe(1);
    expect(seen.listeners).toHaveLength(0);
  });

  it("a Back while an Archive's menu window is still closing does not drop the archive", () => {
    seen.presses.Archive?.();
    root.flush();
    advance(50);
    seen.modal?.onRequestClose?.();
    advance(1000);
    expect(calls.archive).toBe(1);
  });

  it("a menu closed with nothing following holds no Back", () => {
    seen.modal?.onRequestClose?.();
    root.flush();
    expect(seen.listeners).toHaveLength(0);
    advance(1000);
    expect(emitBack()).toBe(false);
  });
});

describe("holdBack", () => {
  it("adds no listener off Android", () => {
    for (const os of ["ios", "web"]) {
      seen.os = os;
      const release = holdBack(() => undefined);
      expect(seen.listeners).toHaveLength(0);
      release();
    }
  });

  it("answers Back until released, and releases only once", () => {
    const onBack = vi.fn();
    const release = holdBack(onBack);
    expect(emitBack()).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);
    release();
    release();
    expect(seen.listeners).toHaveLength(0);
    expect(emitBack()).toBe(false);
  });
});
