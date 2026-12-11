// The connection's word on the link comes round to the truth from any run of events: the network cut and restored in any rhythm, sockets closing
// or hanging, tokens and health checks answering late or never, the app sent to the back and brought to the front. However the events overlap,
// within a few seconds of the last of them the connection is open when the network is up, says the link is down when it is not, and says
// nothing is down while the app is away. Random runs of those events through a fake clock, a fake socket, a fake token and a fake health check,
// each run seeded so a failure names the run to replay. One world is the phone's own fault: after a cut, the HTTP client's pooled connections are dead
// and every request sent down one waits (a health check for its own give-up, a token for fifteen seconds) until the client frees them, which the
// app's native layer does within a moment of the network's return (plugins/with-sylo-android-network.js); the connection must come round from that too.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PONG_WIRE } from "@sylo/protocol/client/frames";
import { ChatSession, SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, type ConnectionStatus, type NetworkEvents, type ProbeResult, type SocketLike } from "./connection.ts";

const AT = 1_700_000_000_000;
// how long after the last event the connection must have come round, and how long a cut may take to be said (a health check that times out
// counts twice before the link is said down)
const COME_ROUND_MS = 3_000;
// (the first attempt after the app comes to the front is given three seconds before it is doubted, then two health checks that time out say it)
const SAY_DOWN_MS = 8_000;
// a close by your Sylo is opened again after the backoff, which is up to ten seconds after many failures (and an attempt that was begun just before the
// network came back may have to give up first)
const OPEN_AGAIN_MS = 20_000;
// a cut that closes nothing is found by the keepalive's ping, which a phone's radio is let rest between: seconds, not at once
const SILENT_MS = 45_000;
// how long a request begun on a dead pooled connection waits before the app's native layer frees the pool, after the network's return: at most this
const HEAL_MS = 1_500;
// a health check gives itself up after this (health.ts), a session token after this (auth/sign-in-client.ts: REQUEST_TIMEOUT_MS)
const PROBE_GIVE_UP_MS = 1_500;
const TOKEN_GIVE_UP_MS = 15_000;
// once the connection's word is right it stays right this long (no flicker back)
const HOLD_MS = 10_000;
// runs per world
const SEEDS = 300;
// what is wrong for this long is stuck, not slow
const STUCK_MS = 120_000;

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  /** The upgrade neither succeeded nor failed when the network was cut: it may yet, when the network is back. */
  hung: boolean = false;
  linkWorks: () => boolean = () => true;
  send(data: string): void {
    if (/"type":"ping"/.test(data)) {
      setTimeout(() => {
        if (this.readyState === 1 && this.linkWorks()) {
          this.onmessage?.({ data: PONG_WIRE });
        }
      }, 50);
    }
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    if (this.readyState !== 0) {
      return;
    }
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
    this.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0 }, SESSION_MINOR) });
  }
  drop(code = 1006): void {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

type Action =
  | { readonly kind: "cut" }
  | { readonly kind: "restore" }
  | { readonly kind: "background" }
  | { readonly kind: "foreground" }
  | { readonly kind: "serverClose"; readonly code: number };

/** A phone's world: a network that is up or not, and requests, upgrades and checks that follow it the way a phone's do, by chance. */
function world(seed: number, hasNetworkEvents: boolean, isPoisoned: boolean) {
  const rnd = random(seed);
  const between = (low: number, high: number) => Math.round(low + rnd() * (high - low));
  const net: { up: boolean } = { up: true };
  const sockets: FakeSocket[] = [];
  const log: string[] = [];
  const t0 = Date.now();
  const stamp = () => `${Date.now() - t0}ms`;
  let isDown = false;
  let lastCutSilent = false;
  let status: ConnectionStatus = { kind: "connecting", attempt: 1 };
  let isAway = false;
  // the client's pool is dead after a cut until the native layer frees it; what waits on it is let go then
  let poisoned = false;
  let healing: (() => void)[] = [];
  const heal = (): void => {
    poisoned = false;
    const waiting = healing;
    healing = [];
    for (const go of waiting) {
      go();
    }
  };
  let listener: ((isOnline: boolean) => void) | undefined;
  const network: NetworkEvents = {
    subscribe: (l) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    },
  };
  const session = new ChatSession({ afterSeq: 0, newId: () => "id" });
  const connection = new Connection({
    url: "wss://edge.example.com/connect",
    // a token asked while the network is cut fails at once or hangs until its own give-up (auth/sign-in-client.ts gives up after fifteen; the model is kinder); one asked on a working network may meet a cut on its way
    token: () =>
      new Promise<string>((resolve, reject) => {
        const wasUp = net.up;
        if (wasUp && poisoned) {
          // sent down a dead connection: answered once the pool is freed, or given up on
          const giveUp = setTimeout(() => reject(new Error("network")), TOKEN_GIVE_UP_MS);
          healing.push(() => {
            clearTimeout(giveUp);
            setTimeout(() => (net.up ? resolve("t".repeat(40)) : reject(new Error("network"))), between(20, 300));
          });
        } else if (wasUp) {
          setTimeout(() => (net.up || rnd() < 0.5 ? resolve("t".repeat(40)) : reject(new Error("network"))), between(20, 300));
        } else if (rnd() < 0.5) {
          setTimeout(() => reject(new Error("network")), between(0, 1500));
        } else {
          setTimeout(() => reject(new Error("network")), between(3_000, 5_000));
        }
      }),
    session,
    onStep: () => undefined,
    onStatus: (next) => {
      status = next;
    },
    onLink: (down) => {
      isDown = down;
      log.push(`${stamp()} link ${down ? "down" : "up"}`);
    },
    probe: () =>
      new Promise<ProbeResult>((resolve) => {
        const wasUp = net.up;
        if (wasUp && poisoned) {
          const giveUp = setTimeout(() => resolve("timeout"), PROBE_GIVE_UP_MS);
          healing.push(() => {
            clearTimeout(giveUp);
            setTimeout(() => resolve(net.up ? "reached" : "failed"), between(20, 200));
          });
        } else if (wasUp) {
          setTimeout(() => resolve(net.up || rnd() < 0.5 ? "reached" : "failed"), between(20, 200));
        } else if (rnd() < 0.5) {
          setTimeout(() => resolve("failed"), between(0, 50));
        } else {
          setTimeout(() => resolve("timeout"), PROBE_GIVE_UP_MS);
        }
      }),
    ...(hasNetworkEvents ? { network } : {}),
    socket: () => {
      const socket = new FakeSocket();
      socket.linkWorks = () => net.up;
      sockets.push(socket);
      if (net.up) {
        setTimeout(() => (net.up ? socket.accept() : socket.drop()), between(50, 400));
      } else if (rnd() < 0.5) {
        setTimeout(() => socket.drop(), between(0, 1000));
      } else {
        socket.hung = true;
      }
      return socket;
    },
  });
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the phone's world, one case for each event that can happen to it.
  const act = (action: Action): void => {
    log.push(`${stamp()} ${action.kind}${action.kind === "serverClose" ? ` ${action.code}` : ""}`);
    switch (action.kind) {
      case "cut": {
        if (!net.up) {
          return;
        }
        net.up = false;
        poisoned = isPoisoned;
        // the platform closes what the cut network carried, after a moment (airplane mode); an upgrade that was waiting goes on waiting
        const isSilent = rnd() < 0.3;
        lastCutSilent = isSilent;
        for (const socket of sockets) {
          if (socket.readyState === 1 && !isSilent) {
            setTimeout(() => socket.drop(), between(0, 800));
          }
        }
        listener?.(false);
        return;
      }
      case "restore":
        if (net.up) {
          return;
        }
        net.up = true;
        if (poisoned) {
          setTimeout(() => (net.up ? heal() : undefined), between(100, HEAL_MS));
        }
        // an upgrade that hung through the cut may still get through when the network is back
        for (const socket of sockets) {
          if (socket.hung && socket.readyState === 0 && rnd() < 0.3) {
            setTimeout(() => socket.accept(), between(0, 2000));
          }
        }
        listener?.(true);
        return;
      case "background":
        if (!isAway) {
          isAway = true;
          connection.stop();
        }
        return;
      case "foreground":
        if (isAway) {
          isAway = false;
          connection.start();
        } else {
          connection.retryNow();
        }
        return;
      case "serverClose": {
        const open = sockets.findLast((socket) => socket.readyState === 1);
        open?.drop(action.code);
      }
    }
  };
  return {
    net,
    connection,
    session,
    sockets,
    log,
    rnd,
    act,
    isDown: () => isDown,
    // what the header says (features/chat/thread-map.ts `isOffline`): the link said down, or a connection that has failed more than once
    isOffline: () =>
      isDown
        ? status.kind !== "stopped"
        : !session.isOpen && ((status.kind === "retrying" && status.attempt >= 2) || (status.kind === "connecting" && status.attempt >= 3)),
    isAway: () => isAway,
    lastCutSilent: () => lastCutSilent,
    hasOpenSocket: () => sockets.some((socket) => socket.readyState === 1) && session.isOpen,
  };
}

const GAPS_MS = [100, 300, 1_000, 2_000, 3_000, 5_000, 12_000, 30_000];

function sequence(rnd: () => number, length: number): { readonly action: Action; readonly gapMs: number }[] {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)] as T;
  const actions: Action[] = [
    { kind: "cut" },
    { kind: "restore" },
    { kind: "cut" },
    { kind: "restore" },
    { kind: "background" },
    { kind: "foreground" },
    { kind: "serverClose", code: 1006 },
    { kind: "serverClose", code: 1001 },
    { kind: "serverClose", code: 1000 },
  ];
  return Array.from({ length }, () => ({ action: pick(actions), gapMs: pick(GAPS_MS) }));
}

/** Runs one seeded sequence and says what was wrong with where it ended, if anything. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one run, read from its first event to the verdict.
async function run(seed: number, hasNetworkEvents: boolean, isPoisoned: boolean): Promise<string | undefined> {
  const w = world(seed, hasNetworkEvents, isPoisoned);
  w.connection.start();
  await vi.advanceTimersByTimeAsync(1_000);
  const steps = sequence(w.rnd, 3 + Math.floor(w.rnd() * 10));
  for (const step of steps) {
    w.act(step.action);
    if (step !== steps.at(-1)) {
      await vi.advanceTimersByTimeAsync(step.gapMs);
    }
  }
  // from the last event on, the first moment the connection's word is the truth (the header's flag) and the first its socket is open again
  const wrong = (): string | undefined => {
    if (w.isAway()) {
      return w.isDown() ? "app away but the link is said down" : undefined;
    }
    if (w.net.up) {
      return w.isDown() ? "network up, link said down" : undefined;
    }
    return w.isOffline() ? undefined : "network down, header not offline";
  };
  const isOpen = (): boolean => w.isAway() || !w.net.up || w.hasOpenSocket();
  let since = 0;
  let linkAt: number | undefined;
  let openAt: number | undefined;
  while (since <= STUCK_MS && (linkAt === undefined || openAt === undefined)) {
    if (linkAt === undefined && wrong() === undefined) {
      linkAt = since;
    }
    if (openAt === undefined && isOpen()) {
      openAt = since;
    }
    if (linkAt === undefined || openAt === undefined) {
      await vi.advanceTimersByTimeAsync(100);
      since += 100;
    }
  }
  const healMs = isPoisoned ? HEAL_MS : 0;
  let bound = SAY_DOWN_MS + healMs;
  if (w.net.up || w.isAway()) {
    bound = COME_ROUND_MS + healMs;
  } else if (w.lastCutSilent()) {
    bound = SILENT_MS;
  }
  // and it stays right
  let flickered: string | undefined;
  for (let held = 0; linkAt !== undefined && flickered === undefined && held < HOLD_MS; held += 100) {
    await vi.advanceTimersByTimeAsync(100);
    flickered = wrong();
  }
  const problem = ((): string | undefined => {
    if (flickered !== undefined) {
      return `${flickered}, after it was right`;
    }
    if (linkAt === undefined) {
      return `${wrong()} for ${STUCK_MS / 1000} s`;
    }
    if (linkAt > bound) {
      return `link right only ${linkAt} ms after the last event (${w.net.up ? "network up" : "network down"})`;
    }
    if (openAt === undefined) {
      return `network up, never open for ${STUCK_MS / 1000} s`;
    }
    return openAt > OPEN_AGAIN_MS ? `open only ${openAt} ms after the last event` : undefined;
  })();
  return problem === undefined ? undefined : `seed ${seed}: ${problem}\n${w.log.join("\n")}`;
}

describe("the connection comes round to the truth", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: AT });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const [hasNetworkEvents, isPoisoned] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    it(`from any run of cuts, closes and trips to the back (${hasNetworkEvents ? "with" : "without"} the platform's network events${isPoisoned ? ", a pooled connection that is dead after the cut until it is freed" : ""})`, async () => {
      const failures: string[] = [];
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const failure = await run(seed, hasNetworkEvents, isPoisoned);
        if (failure !== undefined) {
          failures.push(failure);
        }
        // each run ends on its own connection: the next starts a fresh clock
        vi.clearAllTimers();
        vi.setSystemTime(AT + seed * 3_600_000);
      }
      const kinds = new Map<string, string[]>();
      for (const failure of failures) {
        const kind = (failure.split("\n")[0]?.replace(/^seed \d+: /, "") ?? "").replace(/\d+ ms/, "N ms");
        kinds.set(kind, [...(kinds.get(kind) ?? []), failure]);
      }
      const summary = [...kinds].map(([kind, all]) => `${all.length} x ${kind}\n${all.slice(0, 2).join("\n\n")}`).join("\n\n");
      expect(failures.length, summary).toBe(0);
    }, 60_000);
  }
});
