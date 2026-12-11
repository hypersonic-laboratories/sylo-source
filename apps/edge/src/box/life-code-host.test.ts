// The box's life and its code host (the browser-box spec, rules 167 and 168): each start makes a code host secret of its own and gives it, with
// the id your Sylo lists the host by, in the start's environment; the endpoint reaches the code host's port with it; the hooks say when a box
// came up and when it went; and only the runtime's container offers a code host.
import { BOX_PORT, SECRET_ENV } from "@sylo/protocol/box/ops";
import { CODE_HOST_ID_ENV, CODE_HOST_PATH, CODE_HOST_PORT, CODE_HOST_SECRET_ENV, CODE_HOST_SUBPROTOCOL } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { type BoxHost, BoxLife } from "./life.ts";
import type { BoxIdentity, BoxPlatform, StartRequest } from "./platform.ts";
import type { BoxReach } from "./reach.ts";

const IMAGE = "registry.example.invalid/acct/box@sha256:aaaa";
const HOST_ID = "box-AAAAAAAAAAAAAAAA";

interface Asked {
  readonly port: number;
  readonly path: string;
  readonly headers: Headers;
}

/** A container whose broker answers at once, as far as the box's life asks it. */
class Container implements BoxPlatform {
  kind: "container" | "docker" = "container";
  given: BoxIdentity | undefined;
  readonly started: StartRequest[] = [];
  readonly asked: Asked[] = [];
  #running: boolean = false;

  image(): string | undefined {
    return IMAGE;
  }

  running(): boolean {
    return this.#running;
  }

  identity(): BoxIdentity | undefined {
    return this.given;
  }

  start(request: StartRequest): void {
    this.#running = true;
    this.started.push(request);
  }

  async inspect(): Promise<string | undefined> {
    return this.#running ? IMAGE : undefined;
  }

  monitor(): Promise<void> {
    return new Promise(() => undefined);
  }

  async destroy(): Promise<void> {
    this.#running = false;
  }

  async setInactivityTimeout(): Promise<void> {}

  async fetch(port: number, path: string, init?: RequestInit): Promise<Response> {
    this.asked.push({ port, path, headers: new Headers(init?.headers) });
    if (port === BOX_PORT) {
      return new Response(null, { status: 400 });
    }
    if (port === CODE_HOST_PORT) {
      return new Response(null, { status: 401 });
    }
    throw new Error("connection refused");
  }
}

function life(box: Container, reach: () => BoxReach = () => ({ platform: box })): { readonly life: BoxLife; readonly said: string[] } {
  const kept = new Map<string, unknown>();
  const said: string[] = [];
  let now = Date.UTC(2026, 9, 25, 12);
  const host: BoxHost = {
    reach,
    kept: { get: (key) => kept.get(key), put: (key, value) => kept.set(key, structuredClone(value)), delete: (key) => kept.delete(key) },
    log: () => undefined,
    hooks: {
      afterStart: async () => undefined,
      beforeStop: async () => undefined,
      lost: () => undefined,
      ready: () => void said.push("ready"),
      ended: () => void said.push("ended"),
    },
    now: () => now,
    wait: async (ms) => {
      now += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    timeout: () => new Promise((resolve) => setTimeout(resolve, 0)),
    wakeAt: () => undefined,
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    zone: () => "UTC",
    revoke: async () => undefined,
    failed: (error) => {
      throw error;
    },
    codeHostId: () => HOST_ID,
  };
  return { life: new BoxLife(host), said };
}

describe("the box's code host in its life", () => {
  it("gets a secret of each start's own and your Sylo's id for it in the start's environment, reached on its own port with that secret", async () => {
    const box = new Container();
    const { life: boxLife, said } = life(box);
    expect(boxLife.codeHost()).toBeUndefined();
    expect(await boxLife.takeHold("code", "r00000000000000aa")).toMatchObject({ state: "running" });
    const env = box.started[0]?.env ?? {};
    expect(env[CODE_HOST_SECRET_ENV]).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(env[CODE_HOST_SECRET_ENV]).not.toBe(env[SECRET_ENV]);
    expect(env[CODE_HOST_ID_ENV]).toBe(HOST_ID);
    expect(said).toEqual(["ready"]);
    const endpoint = boxLife.codeHost();
    expect(endpoint?.secret).toBe(env[CODE_HOST_SECRET_ENV]);
    await endpoint?.upgrade();
    const upgrade = box.asked.at(-1);
    expect([upgrade?.port, upgrade?.path]).toEqual([CODE_HOST_PORT, CODE_HOST_PATH]);
    expect(upgrade?.headers.get("upgrade")).toBe("websocket");
    expect(upgrade?.headers.get("sec-websocket-protocol")).toBe(CODE_HOST_SUBPROTOCOL);
    expect(upgrade?.headers.get("authorization")).toBe(`Bearer ${env[CODE_HOST_SECRET_ENV]}`);
    expect(upgrade?.headers.has("origin")).toBe(false);
    // Each start has a secret of its own.
    await boxLife.dropHold("code", "r00000000000000aa");
    await boxLife.stop();
    expect(said).toEqual(["ready", "ended"]);
    expect(boxLife.codeHost()).toBeUndefined();
    await boxLife.takeHold("code", "r00000000000000bb");
    expect(box.started[1]?.env[CODE_HOST_SECRET_ENV]).not.toBe(env[CODE_HOST_SECRET_ENV]);
  });

  it("gives a box in Docker's code host the start's own secret, which its runner made, and offers a code host only in the runtime's container", async () => {
    const box = new Container();
    box.kind = "docker";
    box.given = { start: "A".repeat(22), secret: "b".repeat(43) };
    const { life: boxLife } = life(box);
    expect(boxLife.hasCodeHost()).toBe(false);
    await boxLife.takeHold("code", "r00000000000000aa");
    expect(boxLife.codeHost()?.secret).toBe("b".repeat(43));
    expect(life(new Container()).life.hasCodeHost()).toBe(true);
    expect(life(new Container(), () => ({ unavailable: "not_yet" })).life.hasCodeHost()).toBe(true);
    expect(life(new Container(), () => ({ unavailable: "not_configured" })).life.hasCodeHost()).toBe(false);
  });
});
