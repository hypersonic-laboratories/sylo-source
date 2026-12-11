// A second message is never held back while the first one's picture is still going up (the composer's own send, the real `useChat.send`): the picture's message
// leaves the composer at the tap, the next words are taken and cleared at once, and both reach the chat in the order they were written once the picture is up.
// The native modules a screen reaches are stood in for as in ./held-sends.test.ts, and the app is a release build.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the app is a release build here (the code behind `__DEV__`, the sample data, stays off), and the pictures it `require`s are stand-ins
await vi.hoisted(async () => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  (await import("./asset-requires.fixtures.ts")).stubAssetRequires();
});
vi.mock("@legendapp/list/keyboard", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@legendapp/list/react-native", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@shopify/react-native-skia", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-application", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-asset", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-audio", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-blur", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-camera", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-clipboard", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-constants", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-device", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-document-picker", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-file-system", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-font", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-localization", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-glass-effect", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-haptics", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-image", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-image-manipulator", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-linear-gradient", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-linking", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-local-authentication", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-notifications", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/fork/getStateFromPath-forks", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/routeInfoCache", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/routing", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/store", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/react-navigation/routers/TabRouter", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/ui", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/unstable-native-tabs", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-screen-orientation", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-secure-store", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-sharing", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-splash-screen", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-status-bar", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-symbols", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-updates", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-video", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-web-browser", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo/dom", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-gesture-handler", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-keyboard-controller", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-reanimated", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-safe-area-context", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-screens", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-svg", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-web", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-webrtc", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-worklets", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@/features/mepedia/mock", async () => (await import("./native-stand-in.fixtures.ts")).any);
// every call of the hook that reads a store, kept so a test can run the read a client render makes (renderToStaticMarkup runs only the server's)
const externalStoreCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const useSyncExternalStore = ((...args: Parameters<typeof actual.useSyncExternalStore>) => {
    externalStoreCalls.push(args);
    return actual.useSyncExternalStore(...args);
  }) as typeof actual.useSyncExternalStore;
  return { ...actual, default: { ...actual, useSyncExternalStore }, useSyncExternalStore };
});

// a picture's bytes are ready at once: the upload itself is what this test holds back
vi.mock("./attachments/prepare", () => ({
  prepare: async (chip: { name: string; mime: string }) => ({ bytes: new Uint8Array(100).fill(1), name: chip.name, mime: chip.mime }),
}));

import type { AttachPart, ChatStore as CoreChat } from "../../core/chat/store.ts";
import { staging } from "./attachments/state";
import { getDraft, setDraft } from "./draft";
import { attach, endLive, sendLine } from "./live-chat.ts";
import { useChat } from "./store";

function linked() {
  const went: { how: "send" | "sendAttached"; text: string; ids?: readonly string[]; id?: string }[] = [];
  const parts: AttachPart[] = [];
  const live = {
    send: (text: string, where: { clientMessageId?: string }) => went.push({ how: "send", text, id: where.clientMessageId }),
    sendAttached: (text: string, ids: readonly string[], where: { clientMessageId?: string }) =>
      went.push({ how: "sendAttached", text, ids, id: where.clientMessageId }),
    steer: vi.fn(),
    putAttachment: (part: AttachPart) => parts.push(part),
    takesAttachments: true,
    getSnapshot: () => ({ items: [], cards: [], runs: [] }),
  } as unknown as CoreChat;
  attach(live, vi.fn(), "user-1");
  return { went, parts };
}

function say(text: string) {
  setDraft(text);
  useChat.getState().send();
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  endLive();
  staging.reset();
  setDraft("");
  useChat.setState({ items: [], activeTurnId: null, queue: [] });
});
afterEach(() => {
  endLive();
  staging.reset();
});

describe("a send while a picture is still going up", () => {
  it("is taken at once, and goes after the picture's message once the picture is up", async () => {
    const chat = linked();
    staging.add([{ name: "a.jpg", mime: "image/jpeg", size: 100, kind: "image", source: "a.jpg", preview: "blob:a" }]);
    await flush();
    expect(chat.parts).toHaveLength(1);
    say("look at this");
    // the picture left the composer with its message: the field and the chips are free
    expect(getDraft()).toBe("");
    expect(staging.getSnapshot().chips).toEqual([]);
    say("what is it?");
    // the second send is the person's too: taken and cleared at once, never ignored behind the upload
    expect(getDraft()).toBe("");
    expect(sendLine.inChat(null).map((row) => [row.text, row.delivery, row.attachments.length])).toEqual([
      ["look at this", "sending", 1],
      ["what is it?", "sending", 0],
    ]);
    // and it waits behind the picture, as your Sylo commits messages in the order they arrive
    expect(chat.went).toEqual([]);
    const part = chat.parts[0] as AttachPart;
    staging.hear({ kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "done", what: "image", mime: part.mime, size: part.total });
    await flush();
    expect(chat.went.map((each) => [each.how, each.text, each.ids])).toEqual([
      ["sendAttached", "look at this", [part.attach]],
      ["send", "what is it?", undefined],
    ]);
    // each goes under the id its row was drawn with, so the chat's own row takes its place
    const rows = chat.went.map((each) => `p:${each.id}`);
    expect(new Set(rows).size).toBe(2);
    expect(sendLine.inChat(null)).toEqual([]);
  });
});
