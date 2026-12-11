// A link straight to Locked (spec 2.3.10): the route mounts first, before Drive and before the device's host has registered, and must neither offer set-up nor hang.
// Rendered as the screen draws it; the store is imported fresh, and the connection is a stand-in whose Locked reads the test answers.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FilesEvent } from "@/core/chat/store";
import type { LockHost } from "./real-world";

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

type Sent = { requestId: string };

/** A connection that takes Locked or not at the test's word, tells its subscribers when it changes, and keeps each `locked_list` it is asked. */
function fakeChat() {
  const subscribers = new Set<() => void>();
  const heard = new Set<(event: FilesEvent) => void>();
  const listed: Sent[] = [];
  const chat = {
    takesLocked: false,
    takesLockedPassword: true,
    takesLockedWrites: true,
    subscribe: (listener: () => void) => {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    onFiles: (listener: (event: FilesEvent) => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    abandonFiles: () => undefined,
    locked: { list: (requestId: string) => listed.push({ requestId }), abandon: () => undefined },
  };
  return {
    chat,
    listed,
    open: () => {
      chat.takesLocked = true;
      for (const listener of [...subscribers]) listener();
    },
    answer: (requestId: string) =>
      heard.forEach((listener) =>
        listener({
          kind: "locked_page",
          requestId,
          outcome: "answered",
          page: { type: "locked_page", requestId, items: [] },
        } as unknown as FilesEvent),
      ),
  };
}

/** A phone whose keys are in software: it cannot sign for Locked, and says why at once. */
const softwareHost = (): LockHost =>
  ({
    crypto: {},
    account: new Uint8Array(32),
    platform: "phone",
    workerPk: undefined,
    device: { hasCheck: () => false, checkWhy: () => "no_hardware", checkName: () => "your passcode", forget: async () => undefined },
  }) as unknown as LockHost;

async function rig() {
  vi.resetModules();
  const live = await import("@/features/chat/live-chat");
  const store = await import("./locked-store");
  const { LockedScreen } = await import("./LockedScreen");
  const connection = fakeChat();
  live.attach(connection.chat as never, () => undefined, "test");
  const html = () => renderToStaticMarkup(createElement(LockedScreen));
  return { connection, store, html };
}

const WRONG = "Set up Locked folder";

/** What a mounted screen is handed on each draw: the compiler keeps a screen's work while what it was handed is the same object. */
function probe(store: typeof import("./locked-store")) {
  const seen: Array<ReturnType<typeof store.useLocked>> = [];
  const Probe = () => {
    seen.push(store.useLocked());
    return null;
  };
  return { seen, draw: () => renderToStaticMarkup(createElement(Probe)) };
}

describe("a link into Locked", () => {
  beforeEach(() => vi.resetModules());

  it("mounted first, with no host and a connection not yet taking Locked (airplane mode), offers no set-up and waits for the connection, then checks once it opens", async () => {
    const { connection, html, store } = await rig();
    const shown = html();
    expect(shown).not.toContain(WRONG);
    expect(shown).toContain("Waiting for the connection…");
    expect(shown).not.toContain("Checking Locked…");
    const { seen, draw } = probe(store);
    draw();
    const before = seen.at(-1)?.face;
    connection.open();
    // the host still has not registered: the connection opening alone moves the face on, and tells a mounted screen
    expect(html()).toContain("Checking Locked…");
    expect(before).toBe("waiting");
    expect(store.currentLockedFace()).toBe("starting");
  });

  it("hears the connection start taking Locked by itself, reads once, and then says why this phone can't, with no set-up anywhere", async () => {
    const { connection, store, html } = await rig();
    html();
    store.registerLockHost(softwareHost());
    expect(html()).not.toContain(WRONG);
    expect(connection.listed).toHaveLength(0);
    // nothing re-renders from here: the store alone sees the connection open and asks for the record
    connection.open();
    expect(connection.listed).toHaveLength(1);
    const before = html();
    expect(before).toContain("Checking Locked…");
    expect(before).not.toContain(WRONG);
    connection.answer(connection.listed[0]?.requestId ?? "");
    await vi.waitFor(() => expect(html()).toContain("can’t keep Locked’s keys in secure hardware"));
    expect(html()).not.toContain(WRONG);
    expect(connection.listed).toHaveLength(1);
  });

  it("waits for the connection in its own words while it does not take Locked, never offers set-up, and a device with no host is told so", async () => {
    const { connection, store, html } = await rig();
    store.registerLockHost(softwareHost());
    expect(connection.chat.takesLocked).toBe(false);
    expect(html()).toContain("Waiting for the connection…");
    expect(html()).not.toContain(WRONG);
    store.noLockHost();
    expect(html()).toContain("Locked isn’t available here.");
    expect(html()).not.toContain(WRONG);
  });

  it("a browser with no key page is a password-only host: it reads once and ends in a known state, never Checking", async () => {
    const { connection, store, html } = await rig();
    const { passwordOnlyKeys, webLockHost } = await import("./web-lock-host");
    store.registerLockHost(
      webLockHost({ crypto: {} as never, account: new Uint8Array(32), keys: passwordOnlyKeys, workerPk: undefined, activationKey: () => undefined }),
    );
    connection.open();
    expect(connection.listed).toHaveLength(1);
    connection.answer(connection.listed[0]?.requestId ?? "");
    await vi.waitFor(() => expect(html()).toContain("Locked isn’t set up yet."));
    expect(html()).not.toContain("Checking Locked…");
    expect(html()).not.toContain(WRONG);
  });

  it("a companion whose lock host can never be built says Locked isn't available instead of checking for ever", async () => {
    const { connection, store, html } = await rig();
    connection.open();
    expect(html()).toContain("Checking Locked…");
    // what the session bridge does when a browser has no login to read or its core cannot build the lock's crypto
    store.noLockHost();
    expect(html()).toContain("Locked isn’t available here.");
    expect(html()).not.toContain("Checking Locked…");
  });

  it("hands a mounted screen a new world, session and face when the connection starts taking Locked, so nothing it worked out stays as it was", async () => {
    const { connection, store } = await rig();
    store.registerLockHost(softwareHost());
    const { seen, draw } = probe(store);
    draw();
    draw();
    expect(seen[0]?.face).toBe("waiting");
    // no change in between: the same objects, as useSyncExternalStore needs
    expect(seen[1]?.world).toBe(seen[0]?.world);
    connection.open();
    draw();
    const [before, after] = [seen[0], seen[2]];
    expect(after?.face).toBe("checking");
    expect(after?.world).not.toBe(before?.world);
    expect(after?.world.available()).toBe(true);
    expect(before?.world.available()).toBe(true);
    connection.answer(connection.listed[0]?.requestId ?? "");
    await vi.waitFor(() => expect((draw(), seen.at(-1)?.face)).toBe("why"));
    expect(seen.at(-1)?.world).not.toBe(after?.world);
  });

  it("the compiled hook keeps nothing of the store's reads in the work it keeps between draws", async () => {
    const { compiledCode } = await import("@/features/chat/test-compiler");
    const code = compiledCode(new URL("./locked-store.ts", import.meta.url));
    const hook = code.slice(code.indexOf("function useLocked"), code.indexOf("// The set-up sheet"));
    expect(hook).toContain("useSyncExternalStore");
    for (const read of ["lockedFace", "lockSession()", "resolveWorld", "noWorld"])
      expect(hook.replace(/lockSession\(\)\.(appState|leave)/g, "")).not.toContain(read);
  });
});
