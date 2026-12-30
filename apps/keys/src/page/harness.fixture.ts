// For tests only: a key page wired to stand-ins: a memory store, the authenticator, a sheet that clicks at once, the relay and phone of
// relay.fixture.ts, and the core of core.fixture.ts. The crypto core is the real module (staging's), so the join, the unlock statement and the
// chain are the real objects.

import { randomBytes } from "node:crypto";
import { SyloCrypto } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { Authenticator, type AuthenticatorOptions } from "./authenticator.fixture.ts";
import { Ceremonies } from "./ceremony.ts";
import { fakeCore } from "./core.fixture.ts";
import type { WebDeviceCore, WebTalkCore } from "./core.ts";
import { realCore } from "./core.ts";
import { KeyPage, type KeyPageDeps } from "./key-page.ts";
import type { Clock, Timers } from "./lock.ts";
import { world as makeWorld, type World } from "./relay.fixture.ts";
import type { Button, Sheet, Status } from "./sheet.ts";
import { REPLACEABLE, type Store, type Value } from "./store.ts";
import { VisibilityGate } from "./visible.ts";

export class MemoryStore implements Store {
  readonly entries = new Map<string, Value>();
  readonly listeners: (() => void)[] = [];
  /** Names written, one list per transaction. */
  readonly writes: string[][] = [];
  failPut: boolean = false;
  async get(name: string): Promise<Uint8Array | undefined> {
    const value = this.entries.get(name);
    return value instanceof Uint8Array ? value.slice() : undefined;
  }
  async getKey(name: string): Promise<CryptoKey | undefined> {
    const value = this.entries.get(name);
    return value instanceof Uint8Array ? undefined : value;
  }
  async put(entries: Readonly<Record<string, Value>>): Promise<void> {
    if (this.failPut) {
      throw new Error("the store is full");
    }
    if (Object.keys(entries).some((name) => this.entries.has(name))) {
      throw new Error("ConstraintError");
    }
    this.writes.push(Object.keys(entries));
    for (const [name, value] of Object.entries(entries)) {
      this.entries.set(name, value instanceof Uint8Array ? value.slice() : value);
    }
  }
  async replace(entries: Readonly<Record<string, Uint8Array>>): Promise<void> {
    for (const [name, value] of Object.entries(entries)) {
      if (!REPLACEABLE.has(name)) {
        throw new Error("not replaceable");
      }
      this.entries.set(name, value.slice());
    }
  }
  async remove(names: readonly string[]): Promise<void> {
    if (names.some((name) => !REPLACEABLE.has(name))) {
      throw new Error("not replaceable");
    }
    for (const name of names) {
      this.entries.delete(name);
    }
  }
  async wipe(): Promise<void> {
    this.entries.clear();
    for (const listener of this.listeners) {
      listener();
    }
  }
  onLost(listener: () => void): void {
    this.listeners.push(listener);
  }
  lose(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** Timers a test runs by hand. */
export class ManualTimers implements Timers {
  readonly waits = new Map<number, { run: () => void; ms: number }>();
  #next = 0;
  setTimeout(run: () => void, ms: number): unknown {
    this.#next += 1;
    this.waits.set(this.#next, { run, ms });
    return this.#next;
  }
  clearTimeout(timer: unknown): void {
    this.waits.delete(timer as number);
  }
  fire(): void {
    for (const [timer, wait] of [...this.waits]) {
      this.waits.delete(timer);
      wait.run();
    }
  }
}

export class ManualClock implements Clock {
  wallMs = 1_790_000_000_000;
  monotonicMs = 1_000;
  wall(): number {
    return this.wallMs;
  }
  monotonic(): number {
    return this.monotonicMs;
  }
  pass(ms: number): void {
    this.wallMs += ms;
    this.monotonicMs += ms;
  }
}

/** A sheet that clicks at once (a trusted click 1 s after the page began), recording what it showed. */
export class FakeSheet implements Sheet {
  readonly shown: string[] = [];
  readonly buttons: Button[] = [];
  readonly details: (string | undefined)[] = [];
  readonly statuses: Status[] = [];
  /** When set, a button waits for `release()` instead of clicking. */
  hold: boolean = false;
  #pending: { resolve: (click: { timeStamp: number; isTrusted: boolean }) => void; reject: (error: Error) => void } | undefined;
  onCode: (display: string) => void = () => undefined;
  showCode(display: string): void {
    this.shown.push(display);
    this.onCode(display);
  }
  showStatus(status: Status): void {
    this.statuses.push(status);
  }
  askClick(button: Button, detail?: string): Promise<{ timeStamp: number; isTrusted: boolean }> {
    this.buttons.push(button);
    this.details.push(detail);
    return new Promise((resolve, reject) => {
      if (this.hold) {
        this.#pending = { resolve, reject };
      } else {
        resolve({ timeStamp: 1000, isTrusted: true });
      }
    });
  }
  release(): void {
    this.#pending?.resolve({ timeStamp: 1000, isTrusted: true });
    this.#pending = undefined;
  }
  clear(): void {
    this.#pending?.reject(Object.assign(new Error("cancelled"), { name: "NotAllowedError" }));
    this.#pending = undefined;
  }
}

export interface HarnessOptions {
  readonly authenticator?: AuthenticatorOptions;
  readonly environment?: KeyPageDeps["environment"];
  readonly signed?: boolean;
  /** No core (a module without PR7w's operations). */
  readonly core?: WebDeviceCore | "none" | "real";
  readonly store?: MemoryStore;
  /** The visibility gate: visible since 0 (a click at 500 or later may run in the frame), or unsupported (the window path). */
  readonly gate?: "visible" | "unsupported";
  readonly world?: World;
  /** With the real core: its talk calls as this gives them, from the real ones (a test's own wraps, say, with the core's own store seal). */
  readonly talk?: (real: WebTalkCore | undefined) => WebTalkCore;
}

export async function harness(options: HarnessOptions = {}) {
  const crypto = SyloCrypto.instantiate(await loadKeyPageModule(), { environment: "staging" });
  const world = options.world ?? (await makeWorld());
  const authenticator = new Authenticator(options.authenticator);
  const store = options.store ?? new MemoryStore();
  const sheet = new FakeSheet();
  sheet.onCode = (display) => {
    world.shown = display;
  };
  const timers = new ManualTimers();
  const clock = new ManualClock();
  const gate = new VisibilityGate(
    options.gate === "unsupported"
      ? undefined
      : (_element, listener) => {
          listener({ time: 0, intersectionRatio: 1, isVisible: true });
          return () => undefined;
        },
  );
  const windows: string[] = [];
  const ceremonies = new Ceremonies({
    passkeys: authenticator,
    gate,
    openWindow: (nonce) => {
      windows.push(nonce);
      return null;
    },
    channel: () => {
      throw new Error("no channel in this harness");
    },
    random: (n) => new Uint8Array(randomBytes(n)),
    setTimeout: (run, ms) => timers.setTimeout(run, ms),
    clearTimeout: (timer) => timers.clearTimeout(timer),
  });
  const chosen = options.core ?? fakeCore();
  let core: WebDeviceCore | undefined;
  if (chosen === "real") {
    core = realCore(crypto);
    if (core !== undefined && options.talk !== undefined) {
      core = { ...core, talk: options.talk(core.talk) };
    }
  } else if (chosen !== "none") {
    core = chosen;
  }
  const page = new KeyPage({
    crypto,
    core,
    store,
    relay: world.relay,
    sheet,
    ceremonies,
    random: (n) => new Uint8Array(randomBytes(n)),
    rpId: STAGING_PASSKEY_DOMAIN,
    timers,
    clock,
    now: world.clock,
    wait: world.wait,
    environment: options.environment ?? "local",
    signed: options.signed ?? false,
    platformAvailable: async () => true,
  });
  gate.watch(undefined);
  return { page, crypto, world, authenticator, store, sheet, timers, clock, gate, windows, core };
}
