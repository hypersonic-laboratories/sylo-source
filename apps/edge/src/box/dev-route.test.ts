import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { BOX_PORT, SECRET_ENV, START_ENV } from "@sylo/protocol/box/ops";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { syloStub } from "../sylo.ts";
import { KEEPALIVE_MS } from "./life.ts";
import type { BoxIdentity, BoxPlatform, StartRequest } from "./platform.ts";
import type { BoxReach } from "./reach.ts";

// The test pool runs no container, so each Sylo here reaches the fake below, which answers as a box whose broker is up.
const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));

class FakeBox implements BoxPlatform {
  readonly kind = "container";
  isRunning: boolean = false;
  readonly started: StartRequest[] = [];
  destroyed = 0;
  image(): string {
    return "registry.example.invalid/acct/box@sha256:dddd";
  }
  running(): boolean {
    return this.isRunning;
  }
  identity(): BoxIdentity | undefined {
    return undefined;
  }
  start(request: StartRequest): void {
    this.isRunning = true;
    this.started.push(request);
  }
  async inspect(): Promise<string | undefined> {
    return this.isRunning ? this.image() : undefined;
  }
  monitor(): Promise<void> {
    return new Promise(() => undefined);
  }
  async destroy(): Promise<void> {
    this.destroyed += 1;
    this.isRunning = false;
  }
  async setInactivityTimeout(): Promise<void> {}
  async fetch(port: number): Promise<Response> {
    if (!this.isRunning || port !== BOX_PORT) {
      throw new Error("connection refused");
    }
    return new Response(null, { status: 400 });
  }
}

const USERS = ["box-ana", "box-ben", "box-cal", "box-dee", "box-eve"] as const;
type User = (typeof USERS)[number];

function tokenOf(user: User): string {
  return `${user}-box-route-token`.padEnd(40, "0");
}

const DEV_TOKENS = JSON.stringify(Object.fromEntries(USERS.map((user) => [tokenOf(user), user])));

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS, ...overrides };
}

function ask(user: User | undefined, path: string, method: string, overrides: Partial<EdgeEnv> = {}): Promise<Response> {
  const headers: Record<string, string> = user === undefined ? {} : { authorization: `Bearer ${tokenOf(user)}` };
  return worker.fetch(new Request(`https://edge.example.com${path}`, { method, headers }), edgeEnv(overrides));
}

let box: FakeBox;

beforeEach(() => {
  box = new FakeBox();
  held.reach = { platform: box };
});

describe("the developer route's box", () => {
  it("starts the caller's box on its idle tail, checks it and stops it", async () => {
    const started = await ask("box-ana", "/dev/box/start", "POST");
    expect(started.status).toBe(200);
    const text = await started.text();
    expect(JSON.parse(text)).toMatchObject({
      box: { state: "running", platform: "container", held: "idle", health: "broker", image: "sha256:dddd" },
      meter: { [new Date().toISOString().slice(0, 7)]: { starts: 1, ms: 0 } },
    });
    expect(box.started).toHaveLength(1);
    // The start's id and secret go in no answer.
    expect(text).not.toContain(box.started[0]?.env[SECRET_ENV]);
    expect(text).not.toContain(box.started[0]?.env[START_ENV]);

    const alarm = await runInDurableObject(syloStub(env, "box-ana"), (_instance, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(alarm ?? 0).toBeLessThanOrEqual(Date.now() + KEEPALIVE_MS);

    const checked = await ask("box-ana", "/dev/box", "GET");
    expect(await checked.json()).toMatchObject({ box: { state: "running", probe: { broker: "up", display: false } } });

    const again = await ask("box-ana", "/dev/box/start", "POST");
    expect(await again.json()).toMatchObject({ box: { state: "running" } });
    expect(box.started).toHaveLength(1);

    const stopped = await ask("box-ana", "/dev/box/stop", "POST");
    expect(await stopped.json()).toMatchObject({ box: { state: "none" } });
    expect(box.destroyed).toBe(1);
    expect(await (await ask("box-ana", "/dev/box", "GET")).json()).toMatchObject({ box: { state: "none" } });
  });

  it("answers that the box isn't available yet while the object has no container", async () => {
    held.reach = { unavailable: "not_yet" };
    const started = await ask("box-ben", "/dev/box/start", "POST");
    expect(await started.json()).toEqual({ box: { state: "unavailable", reason: "not_yet" }, meter: {} });
    expect(await (await ask("box-ben", "/dev/box", "GET")).json()).toMatchObject({ box: { state: "unavailable", reason: "not_yet" } });
  });

  it("starts only the caller's own box", async () => {
    await ask("box-cal", "/dev/box/start", "POST");
    expect(await (await ask("box-dee", "/dev/box", "GET")).json()).toMatchObject({ box: { state: "none" } });
  });

  it("refuses a missing token, the wrong method and a path it doesn't name, and doesn't exist in production", async () => {
    expect((await ask(undefined, "/dev/box/start", "POST")).status).toBe(401);
    expect((await ask("box-eve", "/dev/box/start", "GET")).status).toBe(405);
    expect((await ask("box-eve", "/dev/box", "POST")).status).toBe(405);
    expect((await ask("box-eve", "/dev/box/restart", "POST")).status).toBe(404);
    for (const [path, method] of [
      ["/dev/box", "GET"],
      ["/dev/box/start", "POST"],
      ["/dev/box/stop", "POST"],
    ] as const) {
      expect((await ask("box-eve", path, method, { SYLO_ENV: "production" })).status).toBe(404);
    }
    expect(box.started).toEqual([]);
  });
});
