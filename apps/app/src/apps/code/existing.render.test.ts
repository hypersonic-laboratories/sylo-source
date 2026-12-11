/**
 * What the composer says of a session of the person's own: the Move card over a live one another program of Sylo can release, and the note that sending to an ended one resumes it here. Rendered by the screens' own CodeComposer, as ./presence.composer.render.test.ts does.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
vi.mock("./MoveBanner", async () => {
  const { createElement: h } = await import("react");
  return { MoveBanner: (props: { line: string; action: string }) => h("div", { id: "banner" }, props.line, "|", props.action) };
});
vi.mock("./LiveCard", async () => {
  const { createElement: h } = await import("react");
  return {
    LiveCard: (props: { title: string; line: string; action?: string; or?: string }) =>
      h("div", null, props.title, "|", props.line, "|", props.action, "|", props.or),
  };
});

import type { Host, Session } from "./model";

const NOW = Date.now();
const mine: Session = { key: "a", hostId: "h1", run: undefined, session: "a", folder: "~/work", title: "Fix", state: "waiting", at: NOW, harness: "claude" };
const host: Host = { id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] };

async function draw(of: Session, opts: { moves?: boolean; also?: readonly Session[]; key?: string } = {}) {
  vi.resetModules();
  const [{ CodeComposer }, store] = await Promise.all([import("./CodeComposer"), import("./store")]);
  store.useCode.setState({
    snapshot: { hosts: [host], sessions: [of, ...(opts.also ?? [])], asks: [], loaded: true, unavailable: false },
    source: { kind: "live", takesMove: () => opts.moves ?? false } as never,
    elsewhere: {},
    threads: {},
  });
  return renderToStaticMarkup(
    createElement(CodeComposer, {
      sessionKey: opts.key ?? "a",
      session: of,
      hostName: "Bison",
      state: of.state,
      canStop: false,
      field: { current: null },
      toLatest: () => {},
      onOpen: () => {},
    }),
  );
}

const owned: Session = { ...mine, elsewhere: { program: "terminal" }, deliver: true };

describe("the card over the composer of a live session another program owns", { timeout: 30_000 }, () => {
  it("offers a move, with no banner and no copy, for a session its owner can release", async () => {
    const html = await draw({ ...owned, elsewhere: { program: "rs" }, release: true }, { moves: true });
    expect(html).not.toContain('id="banner"');
    expect(html).toContain("Running in Sylo RS on Bison|");
    expect(html).toContain("|Move here|");
    expect(html).not.toContain("Copy to a new session");
  });

  it("offers nothing to tap where the connection cannot move, and never a copy", async () => {
    const html = await draw({ ...owned, elsewhere: { program: "rs" }, release: true }, { moves: false });
    expect(html).not.toContain("|Move here");
    expect(html).not.toContain("Copy to a new session");
  });

  it("says where a session that takes words through its owner runs, with no banner over its composer", async () => {
    const html = await draw(owned);
    expect(html).not.toContain('id="banner"');
    expect(html).not.toContain("Copy it to a new session");
  });
});

describe("the note over the composer of an ended session of the person's own", { timeout: 30_000 }, () => {
  it("says that sending resumes it here", async () => {
    expect(await draw({ ...mine, state: "ended" })).toContain("This session has ended. Sending a message resumes it here.");
  });

  it("is not there for a session that runs, or one a run of Sylo's carries", async () => {
    expect(await draw(mine)).not.toContain("resumes it here");
    expect(await draw({ ...mine, state: "ended", run: "r1" })).not.toContain("resumes it here");
  });
});
