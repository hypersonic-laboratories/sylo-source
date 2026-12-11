// The wiring around ./cards/browser/vault-step.ts that its own tests stand in for: the chat store re-reads its asks when a
// payment begins to wait on the phone (./store.ts onVaultChange), and ./cards/browser/vault-bind.ts tells vault-step when a payment starts or stops waiting.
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

import type { ChatRequest } from "@/mock/cards/types";
import { bindVault, payWaitingOn } from "./cards/browser/vault-bind";
import { bindVaultSource, onVaultChange } from "./cards/browser/vault-step";
import { type AssistantItem, useChat } from "./store";

const AT = Date.UTC(2026, 10, 6, 12, 0, 0);
const paying = new Set<string>();
const nobody = new Set<string>();
let moved: (() => void) | undefined;
const bind = () =>
  bindVaultSource({
    companion: () => true,
    payWaiting: (run) => paying.has(run),
    noHolder: (run) => nobody.has(run),
    onChange: (listener) => {
      moved = listener;
      return () => {
        moved = undefined;
      };
    },
  });
const vault: ChatRequest = { kind: "handoff", id: "handover-run-1-1", reason: "The next step uses your Vault.", site: { domain: "etsy.com" }, vault: true };
const row = (): AssistantItem =>
  ({
    kind: "assistant",
    id: "t1",
    browser: { session: { id: "s", site: { domain: "etsy.com" }, title: "t", url: "etsy.com" }, at: AT, log: [], control: null, run: "run-1" },
    requests: [{ request: vault, at: AT }],
  }) as unknown as AssistantItem;

beforeEach(() => {
  paying.clear();
  nobody.clear();
});
afterEach(() => {
  bindVaultSource(undefined);
  useChat.setState({ items: [] });
});

describe("the chat store's asks while a Vault step is quiet", () => {
  it("counts it at once when a payment of the same run begins to wait on the phone", () => {
    bind();
    useChat.setState({ items: [row()] });
    expect(useChat.getState().asks).toBe(0);
    paying.add("run-1");
    moved?.();
    expect(useChat.getState().asks).toBe(1);
  });
});

describe("the chat store's asks when your Sylo says no device can answer a Vault step", () => {
  it("counts none: nothing asks there, and the edge ends the step", () => {
    bind();
    useChat.setState({ items: [row()] });
    nobody.add("run-1");
    moved?.();
    expect(useChat.getState().asks).toBe(0);
  });
});

describe("the binding of payments waiting on the phone", () => {
  it("reads a run as paying while any of its payment requests waits, and not once it is gone", () => {
    const waits = new Map<string, { runId: string; state: string }>([["pay-1", { runId: "run-1", state: "open" }]]);
    expect(payWaitingOn({ payWaits: waits }, "run-1")).toBe(true);
    expect(payWaitingOn({ payWaits: waits }, "run-2")).toBe(false);
    waits.delete("pay-1");
    expect(payWaitingOn({ payWaits: waits }, "run-1")).toBe(false);
  });

  it("tells every reader of a Vault step when a payment starts or stops waiting", () => {
    let heard: (() => void) | undefined;
    const off = bindVault({
      payWaits: new Map(),
      noHolder: () => false,
      onRuns: () => () => {},
      onPayWaits: (listener) => {
        heard = listener as () => void;
        return () => {
          heard = undefined;
        };
      },
    });
    const told = vi.fn();
    const stop = onVaultChange(told);
    expect(heard).toBeDefined();
    heard?.();
    expect(told).toHaveBeenCalledTimes(1);
    off();
    expect(heard).toBeUndefined();
    stop();
  });
});

describe("the run book's readers and the Vault step", () => {
  it("are drawn again only when the step words a waiting task otherwise: with none waiting, or the same line, the book stays the one held", async () => {
    const { useRuns } = await import("@/features/things/run-link");
    let heard: ((event: { kind: string }) => void) | undefined;
    const off = bindVault({
      payWaits: new Map(),
      onPayWaits: () => () => {},
      noHolder: () => false,
      onRuns: (listener) => {
        heard = listener as (event: { kind: string }) => void;
        return () => undefined;
      },
    });
    const quiet = { going: [{ runId: "r1", state: "running" }], ended: [] } as unknown as ReturnType<typeof useRuns.getState>["book"];
    useRuns.setState({ book: quiet });
    let told = 0;
    const stop = useRuns.subscribe(() => {
      told += 1;
    });
    // a sync replays every run's update: none of them is a step's line while nothing waits
    for (let frame = 0; frame < 50; frame += 1) heard?.({ kind: "run_update" });
    expect(told).toBe(0);
    expect(useRuns.getState().book).toBe(quiet);
    // a task that waits may be worded by the step, and is read again only when the step words it otherwise: a sync that replays every update of a
    // waiting task with its line as it was leaves the book the one held (each new book drew the transcript's task cards and the Tasks button again)
    const { setQuietWait } = await import("../../core/browser/tasks");
    let line: string | undefined;
    setQuietWait(() => line);
    const waiting = { going: [{ runId: "r1", state: "waiting" }], ended: [] } as unknown as typeof quiet;
    useRuns.setState({ book: waiting });
    told = 0;
    for (let frame = 0; frame < 50; frame += 1) heard?.({ kind: "run_update" });
    expect(told).toBe(0);
    expect(useRuns.getState().book).toBe(waiting);
    // the step goes quiet: the task's line is the step's now, and the book's readers read it again, once
    line = "Signing in to example.com";
    for (let frame = 0; frame < 50; frame += 1) heard?.({ kind: "run_update" });
    expect(told).toBe(1);
    const reread = useRuns.getState().book;
    expect(reread).not.toBe(waiting);
    expect(reread).toEqual(waiting);
    // and again when the quiet step ends
    line = undefined;
    heard?.({ kind: "run_update" });
    expect(told).toBe(2);
    stop();
    off();
    useRuns.setState({ book: { going: [], ended: [] } });
  });
});

describe("the binding of which runs have no device to answer", () => {
  it("tells every reader of a Vault step when a run's update comes (a device came or went), reads the chat's word, and stops with the binding", () => {
    let heard: ((event: { kind: string }) => void) | undefined;
    const holders = new Set<string>();
    const off = bindVault({
      payWaits: new Map(),
      onPayWaits: () => () => {},
      noHolder: (run) => holders.has(run),
      onRuns: (listener) => {
        heard = listener as (event: { kind: string }) => void;
        return () => {
          heard = undefined;
        };
      },
    });
    const told = vi.fn();
    const stop = onVaultChange(told);
    expect(heard).toBeDefined();
    heard?.({ kind: "run_update" });
    expect(told).toHaveBeenCalledTimes(1);
    // a run's start or end changes nothing about who can answer
    heard?.({ kind: "run_end" });
    expect(told).toHaveBeenCalledTimes(1);
    off();
    expect(heard).toBeUndefined();
    stop();
  });
});
