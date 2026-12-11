/**
 * The composer stops at what the connection takes (capability `attach_eight`): a Remote composer offers 8 where the connection spoke it and 4 where it did not, and 4 for a
 * computer whose Sylo answered a send of more `unsupported` (attach_count). Rendered by the screens' own CodeComposer (react-dom/server over react-native-web, the chat's
 * Composer replaced by a probe of the port it is given).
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
import type { CodeSource } from "./source";

const NOW = Date.now();
const run: Session = {
  key: "a",
  hostId: "h1",
  run: "r0000000000000001",
  session: undefined,
  folder: "~/work",
  title: "Fix",
  state: "waiting",
  at: NOW,
  harness: "claude",
};

async function mount(attachMax: (hostId?: string) => number, plane?: Record<string, unknown>) {
  vi.resetModules();
  const { useListKept } = await import("./listKept");
  useListKept.getState().keep({ hosts: [{ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] }], sessions: [run] });
  const [{ CodeComposer }, store] = await Promise.all([import("./CodeComposer"), import("./store")]);
  const source = { kind: "live", takesAttachments: () => true, takesSessionAttachments: () => true, attachMax } as unknown as CodeSource;
  store.useCode.setState({ source, snapshot: { ...store.useCode.getState().snapshot, loaded: true, unavailable: false, sessions: [run] } });
  return () => {
    renderToStaticMarkup(
      createElement(CodeComposer, {
        sessionKey: "a",
        session: run,
        hostName: "Bison",
        state: run.state,
        canStop: false,
        field: { current: null },
        toLatest: () => {},
        onOpen: () => {},
        ...(plane === undefined ? {} : { plane: plane as never }),
      }),
    );
    return probe.port as ComposerPort;
  };
}

describe("the Remote composer's most pictures and files", () => {
  it("is what the connection says: 8 where it spoke attach_eight, 4 where it did not", async () => {
    expect((await (await mount(() => 8))()).attachMax).toBe(8);
    expect((await (await mount(() => 4))()).attachMax).toBe(4);
  });

  it("is asked for the session's computer", async () => {
    const asked: (string | undefined)[] = [];
    const draw = await mount((hostId) => {
      asked.push(hostId);
      return hostId === "h1" ? 4 : 8;
    });
    expect(draw().attachMax).toBe(4);
    expect(asked).toContain("h1");
  });
});

describe("the Remote composer's send with files on the new thread", () => {
  const plane = (send: (words: string, attached?: readonly string[]) => void, holds?: boolean) => ({
    send,
    stop: () => {},
    refusal: undefined,
    loaded: true,
    retrying: false,
    tasksRunning: 0,
    ...(holds === undefined ? {} : { holds }),
  });

  it("offers the files and hands their ids to the thread's send with the words", async () => {
    const sent: unknown[][] = [];
    const port = (
      await mount(
        () => 8,
        plane((words, attached) => void sent.push([words, attached])),
      )
    )();
    expect(port.attach).toBe(true);
    port.send("look", "look", [{ id: "pic-1" }, { id: "doc-2" }] as never);
    await vi.waitFor(() => expect(sent).toEqual([["look", ["pic-1", "doc-2"]]]));
    expect(port.holds).toBeUndefined();
  });

  it("holds the whole send, files included, on a computer that must be updated", async () => {
    const port = (
      await mount(
        () => 8,
        plane(() => {}, true),
      )
    )();
    expect(port.attach).toBe(true);
    expect(port.holds).toBe(true);
  });
});
