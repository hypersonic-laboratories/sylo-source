/**
 * The line over the composer of a session whose computer is not answering: "<Mac> isn’t answering", and none while it is there or off (the top bar says off). The composer stays open in both
 * (a send waits in the outbox). Rendered by the screens' own CodeComposer (react-dom/server over react-native-web, the chat's Composer replaced by a probe of its port).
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

const NOW = Date.now();
const session: Session = { key: "a", hostId: "h1", run: undefined, session: "a", folder: "~/work", title: "Fix", state: "waiting", at: NOW, harness: "claude" };
const host = (patch: Partial<Host> = {}): Host => ({ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }], ...patch });

async function draw(
  h: Host,
  thread?: { problem?: { code: string; detail?: string }; refusal?: { code: string }; loaded?: boolean; sent?: { id: string; state: { kind: string } }[] },
  of: Session = session,
  fresh = true,
  elsewhere: Record<string, { program?: "claude_app" | "terminal" | "rs" }> = {},
  snap: Record<string, unknown> = {},
  key = "a",
  more: Record<string, unknown> = {},
) {
  if (fresh) vi.resetModules();
  const [{ CodeComposer }, store] = await Promise.all([import("./CodeComposer"), import("./store")]);
  store.useCode.setState({
    snapshot: { hosts: [h], sessions: [of], asks: [], loaded: true, unavailable: false, ...snap },
    elsewhere,
    ...more,
    threads: thread ? ({ a: { ...store.useCode.getState().threads.a, ...thread } } as never) : {},
  });
  const html = renderToStaticMarkup(
    createElement(CodeComposer, {
      sessionKey: key,
      session: of,
      hostName: "Bison",
      state: session.state,
      canStop: false,
      field: { current: null },
      toLatest: () => {},
      onOpen: () => {},
    }),
  );
  return { html, port: probe.port as ComposerPort, placeholder: probe.placeholder };
}

describe("the line over the composer of a session whose computer is away", { timeout: 30_000 }, () => {
  it("says nothing under the composer for a computer that is off (the thread's top bar says it), and leaves the composer open", async () => {
    const { html, port } = await draw(host({ online: false }));
    expect(html).not.toContain("Bison is off");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
  });

  it("says the computer is not answering when it is up and the list could not hear from it", async () => {
    const { html } = await draw(host({ away: "no_answer" }));
    expect(html).toContain("Bison isn’t answering");
  });

  it("says nothing while the computer is there", async () => {
    const { html } = await draw(host());
    expect(html).not.toContain("Bison is off");
    expect(html).not.toContain("isn’t answering");
  });

  it("leaves the line to the note of a send that waits for the computer, so the two never say it twice", async () => {
    const { html } = await draw(host({ online: false }), { problem: { code: "offline" } });
    expect(html).not.toContain("Bison is off");
  });

  it("does not say the computer is idle over the away line, which already says it is off", async () => {
    const { html } = await draw(host({ online: false }), { refusal: { code: "offline" }, loaded: true });
    expect(html).not.toContain("is idle");
  });

  it("leaves an offline refusal to the row that already offers Retry", async () => {
    const { html } = await draw(host({ online: false }), {
      problem: { code: "offline" },
      sent: [{ id: "m1", state: { kind: "not_sent" } }],
    });
    expect(html).not.toContain("is idle");
    expect(html).not.toContain("Bison is off");
  });

  it("tells a refusal that waiting mends on the row alone, and one that waiting does not mend under the composer as well, since the row has no reason to give", async () => {
    const online = host();
    for (const code of ["no_answer", "unavailable"]) {
      const bare = await draw(online, { problem: { code } });
      const withRow = await draw(online, { problem: { code }, sent: [{ id: "m1", state: { kind: "not_sent" } }] });
      // the note is there with no row to tell it, and gone once a row carries it
      expect(bare.html).toMatch(/couldn’t be reached|Try again/);
      expect(withRow.html).not.toMatch(/couldn’t be reached|Try again/);
    }
    // a session another program runs: the row says Not sent, and the composer says why, so the person is never left with a Retry and no word of it
    const running = { problem: { code: "not_allowed", detail: "running_elsewhere" }, sent: [{ id: "m1", state: { kind: "not_sent" as const } }] };
    expect((await draw(online, running)).html).toContain("Stop it there to carry on here");
  });
});

describe("a session another program on the computer is writing", { timeout: 30_000 }, () => {
  it("reads along and writes nothing while it runs there, saying where and why", async () => {
    const { html, port, placeholder } = await draw(host(), undefined, { ...session, elsewhere: { program: "terminal" } });
    expect(html).toContain("Running in Terminal on Bison");
    expect(html).toContain("Stop it there to carry on here.");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("Read only while it runs there");
  });

  it("carries on here with no tap once it stopped after it was seen running: the card says so and offers nothing to press, and words go again", async () => {
    const seen = { ...session, key: "b", session: "b" };
    // what the store learned of the session from the list is kept as the list changes under it
    const { html, port, placeholder } = await draw(host(), undefined, seen, true, { b: { program: "claude_app" } });
    expect(html).toContain("It stopped in the Claude app on Bison");
    expect(html).toContain("It carries on here, where it left off.");
    expect(html).not.toContain("Continue here");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).not.toBe("Read only while it runs there");
  });

  // switching between sessions: the card is the computer's word for the session on show, and nothing is said while that word is not in
  const running = (key: string): Session => ({ ...session, key, session: key, elsewhere: { program: "terminal" } });
  const ended = (key: string): Session => ({ ...session, key, session: key });
  const seen = { a: { program: "terminal" as const }, b: { program: "terminal" as const } };

  it("shows no Continue here for a session seen running while the computer's list is not in, then the running card once it is", async () => {
    for (const snap of [{ unavailable: true }, { loaded: false }]) {
      const quiet = await draw(host(), undefined, ended("b"), true, seen, snap, "b");
      expect(quiet.html).not.toContain("Continue here");
      expect(quiet.html).not.toContain("It stopped in");
      expect(Reflect.get(quiet.port, "disabled")).toBeUndefined();
    }
    const there = await draw(host(), undefined, running("b"), true, seen, {}, "b");
    expect(there.html).toContain("Running in Terminal on Bison");
    expect(there.html).not.toContain("Continue here");
    expect(Reflect.get(there.port, "disabled")).toBeUndefined();
  });

  it("goes A (running) to B (ended) to A and to B (running) without a stale card or a wrong one", async () => {
    const frames = [
      { of: running("a"), key: "a", card: "Running in Terminal", action: false },
      { of: ended("b"), key: "b", card: "It stopped in Terminal", action: false },
      { of: running("a"), key: "a", card: "Running in Terminal", action: false },
      { of: running("b"), key: "b", card: "Running in Terminal", action: false },
    ];
    for (const f of frames) {
      const { html } = await draw(host(), undefined, f.of, false, seen, {}, f.key);
      expect(html).toContain(f.card);
      expect(html.includes("Continue here")).toBe(f.action);
    }
  });

  // there is no copy: a session that runs there says so and that it carries on here once it stops, whatever the connection can fork
  it("offers no copy on a session that runs there, and says it carries on here once it stops there", async () => {
    const forks = { source: { kind: "live", takesFork: () => true } };
    const there = await draw(host(), undefined, running("b"), true, seen, {}, "b", forks);
    expect(there.html).toContain("Running in Terminal on Bison");
    expect(there.html).toContain("Stop it there to carry on here.");
    expect(there.html).not.toContain("Copy to a new session");
    expect(Reflect.get(there.port, "disabled")).toBeUndefined();
  });

  it("is an ordinary session when it never ran elsewhere", async () => {
    const { html, port } = await draw(host());
    expect(html).not.toContain("Running in");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
  });
});

describe("a session another program owns and the computer takes words for (deliver)", { timeout: 30_000 }, () => {
  const owned: Session = { ...session, elsewhere: { program: "rs" }, deliver: true };

  it("keeps the composer open with no read-only card and no Continue here, and says where the words go", async () => {
    const { html, port, placeholder } = await draw(host(), undefined, owned);
    expect(html).not.toContain("Running in");
    expect(html).not.toContain("Continue here");
    expect(html).not.toContain("holding your message");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).not.toBe("Read only while it runs there");
    expect(port.attach).toBeUndefined();
  });

  it("keeps the composer when it has ended, and never says it stopped there", async () => {
    const done: Session = { ...owned, state: "ended" };
    const { html, port, placeholder } = await draw(host(), undefined, done, true, { a: { program: "rs" } });
    expect(html).not.toContain("It stopped in");
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).not.toBe("This session has finished");
  });

  it("says that the owner queued or holds the last words, while their row is still there, and nothing once it took them", async () => {
    const row = (owner?: "queued" | "held") => ({ sent: [{ id: "m1", state: { kind: "delivered", ...(owner ? { owner } : {}) } }] });
    const held = await draw(host(), row("held") as never, owned);
    expect(held.html).toContain("Sylo RS on Bison is holding your message until you approve it there.");
    const queued = await draw(host(), row("queued") as never, owned);
    expect(queued.html).toContain("Queued: Sylo RS on Bison takes your message when it finishes what it’s doing.");
    expect((await draw(host(), row() as never, owned)).html).not.toMatch(/holding your message|Queued:/);
    // a session without deliver says nothing of an owner
    expect((await draw(host(), row("held") as never, { ...owned, deliver: undefined })).html).not.toContain("holding your message");
  });

  it("says a declined message in plain words under the composer", async () => {
    const { html } = await draw(host(), { problem: { code: "not_allowed", detail: "declined" } }, owned);
    expect(html).toContain("Sylo RS on Bison declined your message. Nothing was sent.");
  });

  it("keeps the field open, with the read-only placeholder, on a session another program runs when the computer does not say deliver", async () => {
    const { port, placeholder } = await draw(host(), undefined, { ...owned, deliver: undefined });
    expect(Reflect.get(port, "disabled")).toBeUndefined();
    expect(placeholder).toBe("Read only while it runs there");
  });
});
