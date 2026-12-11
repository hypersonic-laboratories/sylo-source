// Every connection of a person's Sylo closed, as the server sees it: the keys stay while any device or host is connected, and go the idle tail after the last one is gone.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { syloStub } from "./sylo.ts";
import type { Device } from "./test-device.ts";

/** Closes `devices` and waits until the object holds no open connection of the person's `name`. */
export async function disconnect(name: string, devices: readonly Device[], timeout = 15_000): Promise<void> {
  for (const device of devices) {
    device.close();
  }
  await Promise.all(devices.map((device) => device.closed));
  await vi.waitFor(
    async () => {
      const open = await runInDurableObject(
        syloStub(env, name),
        (_instance, state) => state.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).length,
      );
      if (open !== 0) {
        throw new Error(`${open} connection(s) still open`);
      }
    },
    { timeout },
  );
}

/** The object closes every connection it holds for `name` itself (a device that went away without a word), and waits until none is open. */
export async function disconnectAll(name: string, timeout = 15_000): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => {
    for (const socket of state.getWebSockets()) {
      socket.close(1000, "away");
    }
  });
  await vi.waitFor(
    async () => {
      const open = await runInDurableObject(
        syloStub(env, name),
        (_instance, state) => state.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).length,
      );
      if (open !== 0) {
        throw new Error(`${open} connection(s) still open`);
      }
    },
    { timeout },
  );
}
