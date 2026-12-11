// The move back runs once for the app, not for a page: the press starts it, Pod and its window read it, and it is followed to the keeper's word
// whichever page shows. The person's no on the computer's sheet is told apart from a stop, which keeps its reason. It is the signed-in account's:
// a change of account ends its follow and clears it, and the next account's press starts afresh.
import { describe, expect, it } from "vitest";

import type { HomeLeave, HomeStatus, LeaveAnswer, LeaveAsk, TakeInSource } from "../../../core/desktop/home-commands.ts";
import { accountOf, followAccount, type LeaveRun, leaveRunner } from "./to-cloud-run.ts";

const HOME = { place: "home", done: [] } as const;
const at = (step: HomeLeave["step"]): HomeStatus => ({ ok: true, where: HOME, leave: { step, back: false } });

const source: TakeInSource = {
  who: async () => ({ tag: "tag-1", heads: [new Uint8Array([9])] }),
  post: async () => "stored",
};

/** A computer whose `home_leave` answers `answer` (then each of `more`) once `release` is called, and whose status says `statuses` in turn. */
function computer(answer: LeaveAnswer, statuses: HomeStatus[] = [at("left")], more: LeaveAnswer[] = []) {
  const asked: LeaveAsk[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  return {
    asked,
    release: () => release(),
    home: {
      leave: async (ask: LeaveAsk) => {
        asked.push(ask);
        await held;
        return asked.length === 1 ? answer : (more.shift() ?? answer);
      },
      status: async () => (statuses.length > 1 ? (statuses.shift() as HomeStatus) : (statuses[0] ?? { ok: false })),
    },
  };
}

const wait = async () => {};
const IDLE: LeaveRun = { busy: false, left: false, declined: false };
/** Lets every promise already settled run on. */
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("the app's run of the move back", () => {
  it("is busy from the press, told to every reader, and has left once the keeper verified its head", async () => {
    const mac = computer({ ok: false, code: "commit", head: new Uint8Array([1]) }, [at("commit"), at("commit"), at("left")]);
    const run = leaveRunner({ home: mac.home, source: () => source, wait });
    let told = 0;
    run.subscribe(() => {
      told += 1;
    });
    const going = run.start();
    expect(run.snapshot()).toEqual({ busy: true, left: false, declined: false });
    // a second press while the computer's sheet asks is the same move
    void run.start();
    mac.release();
    await going;
    expect(mac.asked).toHaveLength(1);
    expect(run.snapshot()).toEqual({ busy: false, left: true, declined: false });
    expect(told).toBe(2);
  });

  it("tells the person's no apart from a stop: the no says nothing, a stop keeps its reason, and a press again starts afresh", async () => {
    const no = computer({ ok: false, code: "declined" });
    const declined = leaveRunner({ home: no.home, source: () => source, wait });
    no.release();
    await declined.start();
    expect(declined.snapshot()).toEqual({ busy: false, left: false, declined: true });

    const big = computer({ ok: false, code: "refused", reason: "too_big" });
    const stopped = leaveRunner({ home: big.home, source: () => source, wait });
    big.release();
    await stopped.start();
    expect(stopped.snapshot()).toEqual({ busy: false, left: false, declined: false, refused: "too_big" });
    const again = stopped.start();
    expect(stopped.snapshot()).toEqual({ busy: true, left: false, declined: false });
    await again;
  });

  it("ends its follow and says nothing more of a move when the account changes, and the next account's press starts afresh", async () => {
    const mac = computer({ ok: false, code: "commit", head: new Uint8Array([1]) }, [at("commit")], [{ ok: false, code: "declined" }]);
    const looks: (() => void)[] = [];
    const run = leaveRunner({ home: mac.home, source: () => source, wait: () => new Promise<void>((next) => looks.push(next)) });
    const going = run.start();
    mac.release();
    await flush();
    // past the head posted, following the keeper's word
    expect(looks).toHaveLength(1);
    run.reset();
    expect(run.snapshot()).toEqual(IDLE);
    looks.shift()?.();
    await going;
    // the follow ended at its next look, and its end said nothing over the next account's state
    await flush();
    expect(looks).toHaveLength(0);
    expect(run.snapshot()).toEqual(IDLE);
    const next = run.start();
    expect(run.snapshot()).toEqual({ busy: true, left: false, declined: false });
    await next;
    expect(mac.asked).toHaveLength(2);
    expect(run.snapshot()).toEqual({ busy: false, left: false, declined: true });
    // the person's no closes the window that heard it, and no later one
    run.settled();
    expect(run.snapshot()).toEqual(IDLE);
  });

  it("is cleared on a sign-out or another account's sign-in, never on the same account told again", () => {
    let listener: ((now: { credential?: Parameters<typeof accountOf>[0] }, before: { credential?: Parameters<typeof accountOf>[0] }) => void) | undefined;
    let resets = 0;
    const runner = { ...leaveRunner({ home: computer({ ok: true }).home, source: () => source, wait }), reset: () => (resets += 1) };
    followAccount((next) => {
      listener = next;
      return () => {};
    }, runner);
    const a = { kind: "session", session: "c2VjcmV0LWE", user: "user-a" } as const;
    const b = { kind: "session", session: "c2VjcmV0LWI", user: "user-b" } as const;
    listener?.({ credential: { ...a } }, { credential: a });
    listener?.({ credential: a }, { credential: a });
    expect(resets).toBe(0);
    listener?.({ credential: undefined }, { credential: a });
    expect(resets).toBe(1);
    listener?.({ credential: b }, { credential: undefined });
    listener?.({ credential: a }, { credential: b });
    expect(resets).toBe(3);
    expect(accountOf(undefined)).toBeUndefined();
  });

  it("can't run without this device's source, and never stays busy when the computer's side throws", async () => {
    const mac = computer({ ok: true });
    const none = leaveRunner({ home: mac.home, source: () => undefined, wait });
    await none.start();
    expect(none.snapshot()).toEqual({ busy: false, left: false, declined: false, refused: "unavailable" });

    const broken = leaveRunner({
      home: {
        leave: async () => {
          throw new Error("gone");
        },
        status: async () => ({ ok: false }),
      },
      source: () => source,
      wait,
    });
    await broken.start();
    expect(broken.snapshot()).toEqual({ busy: false, left: false, declined: false, refused: "unavailable" });

    const thrown = leaveRunner({
      home: mac.home,
      source: () => {
        throw new Error("no session");
      },
      wait,
    });
    await thrown.start();
    expect(thrown.snapshot()).toEqual({ busy: false, left: false, declined: false, refused: "unavailable" });
  });
});
