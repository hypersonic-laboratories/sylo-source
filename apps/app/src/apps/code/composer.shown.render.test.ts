/**
 * The composer judges "finished" and "resume" on the state the thread shows (the data plane's), not the list row's: a Claude Code run the stream says ended while its
 * row still says Working takes words ("Continue this session") and offers the "+" on the same terms.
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
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children?: unknown }) => h("span", null, children as never) };
});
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
vi.mock("./LiveCard", async () => {
  const { createElement: h } = await import("react");
  return {
    LiveCard: (props: { title: string; line: string; action?: string; or?: string }) =>
      h("div", null, props.title, "|", props.line, "|", props.action, "|", props.or),
  };
});

import type { Host, Session } from "./model";

const run: Session = { key: "r", hostId: "h1", run: "r1", session: "s1", folder: "~/work", title: "Fix", state: "working", at: Date.now(), harness: "claude" };
const host: Host = { id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] };

async function draw(of: Session, state: "working" | "ended") {
  vi.resetModules();
  const [{ CodeComposer }, store] = await Promise.all([import("./CodeComposer"), import("./store")]);
  store.useCode.setState({
    snapshot: { hosts: [host], sessions: [of], asks: [], loaded: true, unavailable: false },
    elsewhere: {},
    threads: {},
    source: { kind: "live", takesAttachments: () => true, takesSessionAttachments: () => true } as never,
  });
  renderToStaticMarkup(
    createElement(CodeComposer, {
      sessionKey: of.key,
      session: of,
      hostName: "Bison",
      state,
      canStop: false,
      field: { current: null },
      toLatest: () => {},
      onOpen: () => {},
    }),
  );
  return { port: probe.port as ComposerPort, placeholder: probe.placeholder };
}

describe("the composer of a run the stream says ended while its row says Working", { timeout: 30_000 }, () => {
  it("takes words, says Continue this session and offers the +", async () => {
    const { port, placeholder } = await draw(run, "ended");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("Continue this session");
    expect(port.attach).toBe(true);
  });

  it("stays closed for a run of the other program, with no +", async () => {
    const { port, placeholder } = await draw({ ...run, harness: "codex" }, "ended");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("This session has finished");
    expect(port.attach).toBeUndefined();
  });

  it("says Message while the stream says it works", async () => {
    const { port, placeholder } = await draw(run, "working");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("Message Claude Code");
    expect(port.attach).toBe(true);
  });
});
