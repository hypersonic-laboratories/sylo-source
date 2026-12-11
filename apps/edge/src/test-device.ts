// A device's connection to your Sylo for the tests, reading every frame through the codec as a real client would.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeServerFrame, encodeClientFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { onTestFinished, vi } from "vitest";
import {
  DEVICE_AGENT_HEADER,
  DEVICE_KIND_HEADER,
  DEVICE_PLATFORM_HEADER,
  type DesktopPlatform,
  type DeviceKind,
  GRANT_HEADER,
  PLACE_HEADER,
  placeHeaderOf,
  ROLE_HEADER,
  USER_ID_HEADER,
} from "./connect.ts";
import { syloStub } from "./sylo.ts";

// A ping the runtime doesn't answer by itself: it goes through the object's queue, so its pong comes after everything sent before it.
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
// How long to wait for frames: room for a machine busy with other work, since what the tests check is order and content, not speed.
const WAIT_MS = 5000;

/** How long the end of a test waits for the tasks it started to finish and for their results to be told, at the most. */
const DRAIN_MS = 3000;

/**
 * Waits until the object `name` has no task working, no task result waiting to be told and no turn telling one, or `timeout` has passed. A task
 * ends after the test that started it may have: its result turn then runs on the next test's model (the model a test file sets is one for all its
 * objects), and fails or misleads that test. Every test that connects a device ends with this (`connect`), so a test need not wait for the end of a
 * task it only started; one that checks the result waits for that itself, since this checks nothing about it.
 */
export async function drainTasks(name: string, via: Parameters<typeof syloStub>[0] = env, timeout = DRAIN_MS): Promise<void> {
  // Fake timers would never fire the pause below; nothing is waited on then.
  if (vi.isFakeTimers()) {
    return;
  }
  const end = performance.now() + timeout;
  while (performance.now() < end && (await going(name, via))) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function going(name: string, via: Parameters<typeof syloStub>[0]): Promise<boolean> {
  try {
    return await runInDurableObject(syloStub(via, name), (instance) => instance.tasksGoing());
  } catch {
    // An object that cannot be asked (it was reset, or a test's own stands in for it) has nothing to wait for.
    return false;
  }
}

/** Ends the running test with `drainTasks` for the object it connected to. A device connected outside a test (a `beforeAll`) is left to its file. */
export function drainAtEnd(name: string, via: Parameters<typeof syloStub>[0]): void {
  try {
    onTestFinished(() => drainTasks(name, via));
  } catch {
    // no test is running
  }
}

/** A frame and when it arrived. */
export interface Arrival {
  readonly frame: ServerFrame;
  readonly at: number;
}

export class Device {
  readonly #socket: WebSocket;
  readonly #frames: ServerFrame[] = [];
  /** Every frame received, never taken away. */
  readonly arrivals: Arrival[] = [];
  /** Every text received, exactly as it was sent: what a test of the wire itself compares. */
  readonly texts: string[] = [];
  readonly closed: Promise<CloseEvent>;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeServerFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the client refused a server frame: ${decoded.code}`);
      }
      this.#frames.push(decoded.frame);
      this.arrivals.push({ frame: decoded.frame, at: performance.now() });
      if (typeof event.data === "string") {
        this.texts.push(event.data);
      }
    });
    this.closed = new Promise((resolve) => {
      socket.addEventListener("close", resolve, { once: true });
    });
    socket.accept();
  }

  send(...frames: ClientFrame[]): void {
    for (const frame of frames) {
      this.#socket.send(encodeClientFrame(frame));
    }
  }

  sendText(text: string): void {
    this.#socket.send(text);
  }

  close(code?: number): void {
    this.#socket.close(code);
  }

  /** The next `count` frames, waiting for them to arrive. */
  async take(count: number): Promise<ServerFrame[]> {
    await vi.waitFor(
      () => {
        if (this.#frames.length < count) {
          throw new Error(`${this.#frames.length} of ${count} frames so far`);
        }
      },
      { timeout: WAIT_MS },
    );
    return this.#frames.splice(0, count);
  }

  /** Every frame sent before a queued ping's pong: what the object sent in answer to everything before it. */
  async drain(timeout = WAIT_MS): Promise<ServerFrame[]> {
    this.sendText(QUEUED_PING);
    await vi.waitFor(
      () => {
        if (!this.#frames.some((frame) => frame.type === "pong")) {
          throw new Error("no pong yet");
        }
      },
      { timeout },
    );
    const pong = this.#frames.findIndex((frame) => frame.type === "pong");
    return this.#frames.splice(0, pong + 1).slice(0, pong);
  }

  /** Every frame sent before a queued ping's pong, or before the object closed the connection: what it answered everything before with. */
  async answered(): Promise<ServerFrame[]> {
    let closed = false;
    void this.closed.then(() => {
      closed = true;
    });
    try {
      this.sendText(QUEUED_PING);
    } catch {
      // Closed already: everything it was sent came before.
    }
    await vi.waitFor(
      () => {
        if (!closed && !this.#frames.some((frame) => frame.type === "pong")) {
          throw new Error("no pong or close yet");
        }
      },
      { timeout: WAIT_MS },
    );
    const pong = this.#frames.findIndex((frame) => frame.type === "pong");
    return pong < 0 ? this.#frames.splice(0) : this.#frames.splice(0, pong + 1).slice(0, pong);
  }

  /** Sends `hello`, as a client of `minor`, and returns the welcome and the sync. */
  async open(afterSeq = 0, minor = 0, client = "test/1.0", caps?: readonly string[]): Promise<ServerFrame[]> {
    this.send({ type: "hello", minor, afterSeq, client, ...(caps === undefined ? {} : { caps: [...caps] }) });
    return this.drain();
  }

  /** Waits for the first frame ever received that `matches`, and returns it with its arrival. */
  async until(matches: (frame: ServerFrame) => boolean, timeout = WAIT_MS): Promise<Arrival> {
    return vi.waitFor(
      () => {
        const found = this.arrivals.find((arrival) => matches(arrival.frame));
        if (found === undefined) {
          throw new Error("not arrived yet");
        }
        return found;
      },
      { timeout },
    );
  }
}

/**
 * A client's connection, as the edge Worker opens one; `kind`, the kind of device the Worker read from its `Origin`, when it names one, `desktop` the system it
 * read a desktop app's `User-Agent` as, and `place` the network's.
 */
export async function connect(
  userId: string,
  via: Parameters<typeof syloStub>[0] = env,
  kind?: DeviceKind,
  desktop?: DesktopPlatform,
  place?: string,
): Promise<Device> {
  const placed = placeHeaderOf(place);
  const headers = {
    upgrade: "websocket",
    [USER_ID_HEADER]: userId,
    ...(kind === undefined ? {} : { [DEVICE_KIND_HEADER]: kind }),
    ...(desktop === undefined ? {} : { [DEVICE_PLATFORM_HEADER]: desktop }),
    ...(placed === undefined ? {} : { [PLACE_HEADER]: placed }),
  };
  const response = await syloStub(via, userId).fetch("https://sylo.invalid/connect", { headers });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  drainAtEnd(userId, via);
  return new Device(response.webSocket);
}

/** A browser's connection, as the edge Worker opens one for a companion session's token naming `grant` (client protocol, rule 250). */
export async function connectCompanion(userId: string, grant: string, agent?: string, via: Parameters<typeof syloStub>[0] = env): Promise<Device> {
  const headers = {
    upgrade: "websocket",
    [USER_ID_HEADER]: userId,
    [ROLE_HEADER]: "companion",
    [GRANT_HEADER]: grant,
    ...(agent === undefined ? {} : { [DEVICE_AGENT_HEADER]: agent }),
  };
  const response = await syloStub(via, userId).fetch("https://sylo.invalid/connect", { headers });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  drainAtEnd(userId, via);
  return new Device(response.webSocket);
}
