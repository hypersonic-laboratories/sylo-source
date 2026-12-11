/**
 * The composer over a session that is only the kept list (./listKept.ts): drawn, but it takes no words. The field keeps the draft, the port is disabled so the send
 * is off, and nothing reaches the source; the source's own first list opens it. Rendered by the screens' own CodeComposer (react-dom/server over
 * react-native-web, the chat's Composer replaced by a probe of the port it is given).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ComposerPort } from "@/features/chat/Composer";

const probe = vi.hoisted(() => ({ port: undefined as unknown, placeholder: undefined as unknown }));

vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardController: { isVisible: () => false } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("zustand", async () => {
  const { createStore } = await vi.importActual<typeof import("zustand/vanilla")>("zustand/vanilla");
  const { useSyncExternalStore } = await import("react");
  const make = (init: unknown) => {
    const api = (createStore as unknown as (init: unknown) => { subscribe: (l: () => void) => () => void; getState: () => unknown })(init);
    const hook = (select: (state: unknown) => unknown = (state) => state) =>
      useSyncExternalStore(
        api.subscribe,
        () => select(api.getState()),
        () => select(api.getState()),
      );
    return Object.assign(hook, api);
  };
  return { create: (init?: unknown) => (init ? make(init) : make) };
});
vi.mock("@/design", () => ({ useReducedMotion: () => false, useTheme: () => ({ colors: {} }) }));
vi.mock("@/ui", () => ({ Text: () => null }));
vi.mock("@/features/chat/approval/ApprovalDock", () => ({ DockFrame: () => null, Slot: () => null, useDockRoom: () => ({ columnPad: 0, room: 0, words: 0 }) }));
vi.mock("@/features/chat/Composer", () => ({
  Composer: (props: { port: unknown; placeholder: unknown }) => {
    probe.port = props.port;
    probe.placeholder = props.placeholder;
    return null;
  },
}));
vi.mock("./ComposerTools", () => ({ nameOfModel: () => "" }));
// the model and permissions are the header's circle (./SessionSettings.tsx), not part of the composer: what the composer reads from them is the note's words
vi.mock("./SessionSettings", async () => {
  const { harnessOf } = await import("./harness");
  return { useSessionSettings: () => ({ settings: { kind: "closed", modes: [] }, models: [], program: harnessOf("claude"), closed: true }) };
});
vi.mock("./useClock", () => ({ useClock: () => 0 }));

import type { Session } from "./model";

const NOW = Date.now();
const session: Session = { key: "a", hostId: "h1", run: undefined, session: "a", folder: "~/work", title: "Fix", state: "waiting", at: NOW, harness: "claude" };

async function mount() {
  vi.resetModules();
  const { useListKept } = await import("./listKept");
  useListKept.getState().keep({ hosts: [{ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] }], sessions: [session] });
  const [{ CodeComposer }, store] = await Promise.all([import("./CodeComposer"), import("./store")]);
  const draw = () => {
    const shown = store.useCode.getState().snapshot.sessions[0] ?? session;
    renderToStaticMarkup(
      createElement(CodeComposer, {
        sessionKey: "a",
        session: shown,
        hostName: "Bison",
        state: shown.state,
        canStop: false,
        field: { current: null },
        toLatest: () => {},
        onOpen: () => {},
      }),
    );
    return { port: probe.port as ComposerPort, placeholder: probe.placeholder };
  };
  return { store, draw };
}

describe("the composer over the kept list", () => {
  it("stays open: words written over it wait for the computer (the thread's top bar says so), and it never carries chips or pictures over the field", async () => {
    const { store, draw } = await mount();
    expect(store.isKeptView(store.useCode.getState().snapshot)).toBe(true);
    const { port, placeholder } = draw();
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(port.tools).toBeUndefined();
    expect(placeholder).toBe("Message Claude Code");
  });

  it("opens with the source's own first list", async () => {
    const { store, draw } = await mount();
    store.useCode.setState({ snapshot: { ...store.useCode.getState().snapshot, loaded: true, unavailable: false, sessions: [session] } });
    // that snapshot is not the kept view
    expect(store.isKeptView(store.useCode.getState().snapshot)).toBe(false);
    const { port, placeholder } = draw();
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("Message Claude Code");
  });
});
