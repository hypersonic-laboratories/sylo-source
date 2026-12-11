// For the leave's tests only (runtime-leave*.test.ts): a home with the phone's session open, held for a leave to the cloud whose statement ends a
// few seconds on, and what its runtime said of it. Its tunnel waits a fixed time between tries (`HOME_TUNNEL_WAIT_MS`), so a test's reconnect comes
// when it expects.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { type buildOnce, type Home, ok, Phone, startHome } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** How long the leave's statement lasts: long enough to be taken, short enough for its end to come within the test. */
const STATEMENT_MS = 6000;

export interface Leaving {
  readonly home: Home;
  /** The statement's end. */
  readonly ends: number;
  /** The agent's `POST /move` with `body`: its status. */
  readonly move: (body: Record<string, unknown>) => Promise<number>;
}

/** A home started in `root`, kept in `homes` for the test's end, with the phone's session open and held for a leave. */
export async function leaving(root: string, built: ReturnType<typeof buildOnce>, homes: Home[]): Promise<Leaving> {
  const home = await startHome(root, built, 2000, { HOME_TUNNEL_WAIT_MS: "200" }, { minor: 28 });
  homes.push(home);
  const { world, relay, keeper } = home;
  const phone = await Phone.open(world, relay);
  await phone.connect();
  await until(() => home.logs().some((line) => line.event === "session.opened"), 10_000, "the session");
  const at = Date.now() - 1000;
  const ends = at + STATEMENT_MS + 1000;
  const nonce = new Uint8Array(16).fill(4);
  const statement = ok(
    world.mac.sign("home-move", { account: world.account, bundle: world.chain.last().head, to: "cloud", nonce, at, exp: ends }, "passcode"),
  ).signed;
  const move = async (body: Record<string, unknown>) => {
    const answer = await fetch(`http://127.0.0.1:${home.workerd.port}/move`, {
      method: "POST",
      headers: { "Sylo-Agent": encodeBase64url(keeper.agent) },
      body: JSON.stringify({ account: world.accountText, ...body }),
    });
    return answer.status;
  };
  const left = await move({ step: "leave", statement: encodeBase64url(statement) });
  if (left !== 200) {
    throw new Error(`the leave was answered ${left}`);
  }
  await until(() => relay.of("home_state_set").some((frame) => frame.state === "leaving"), 10_000, "leaving");
  return { home, ends, move };
}

/** The runtime's log lines of `event` at `step`. */
export function logged(home: Home, event: string, step: string): readonly Record<string, unknown>[] {
  return home.logs().filter((line) => line.event === event && line.step === step);
}

/** Whether the runtime said `ready` after it said `leaving`: the hold ended. */
export function readyAfterLeaving(home: Home): boolean {
  const states = home.relay.of("home_state_set").map((frame) => frame.state);
  return states.slice(states.indexOf("leaving")).includes("ready");
}

/** Waits until a moment past `at`, by `margin`. */
export function past(at: number, margin = 2500): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now()) + margin));
}
