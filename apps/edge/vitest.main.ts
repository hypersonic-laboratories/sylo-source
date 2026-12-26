// The Worker the edge's tests run: the edge's own, with the key-release Worker beside it in the same isolate, so the tests' backend stand-in
// (src/test-backend.ts) answers both and a test drives a routine end to end against the real per-person object. Never deployed: wrangler.jsonc's
// `main` is src/main.ts, and the two Workers stay apart everywhere else (key release spec, rules 1 and 25).
//
// The edge's `KEYRELEASE` binding reaches `TestKeyRelease`, which hands each request to the key-release Worker as its binding would. It keeps
// every request it was sent (its method, target and body), which tests read at `/test/sent` and clear at `/test/clear`, and it can be taken
// down at `/test/down`, every request then answered 503 `unavailable`, and brought back at `/test/up`. A redemption can be made to land late: after
// `/test/hold-redeems` every redemption is passed to the Worker, which answers it, but its answer is kept back until `/test/release-redeems`, so a test
// can seal the object, remove a device or cancel an intent while an answer is on its way; `/test/held` says how many answers are kept back. After `/test/older-worker`
// an answer lacks `logged`, as a Worker from before it logged its receipts itself answers (`/test/current-worker` undoes it).

import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import type { PhoneCallEvent } from "@sylo/call/contract";
import keyrelease from "../keyrelease/src/main.ts";
import { Chat } from "./src/chat/chat-object.ts";
import type { TestOwnObject } from "./src/chat/test-own-object.ts";
import { PhoneCall } from "./src/phone/call-object.ts";
import { fakePhoneEnv } from "./src/phone/fake-telnyx.ts";
import { Sylo } from "./src/sylo.ts";
import type { SyloEnv } from "./src/sylo-env.ts";

// biome-ignore lint/performance/noBarrelFile: the runtime finds the Durable Object classes and the entrypoint among the main module's exports.
export { PersonObject } from "../keyrelease/src/main.ts";
export { TestOwnObject } from "./src/chat/test-own-object.ts";
export { BoxHomeRoute, Chat, default, NewsPool, PhoneCall, Sylo } from "./src/main.ts";

/**
 * A per-person object with diagnostic traces configured, for the tests of its wiring (src/debug-wiring.test.ts): the global test bindings have no
 * trace key. The test puts the team's public key in `globalThis.debugTeamRecipient` and the accounts it keeps traces for in
 * `globalThis.debugAccounts` before it opens a connection; this object reads them as it starts, and takes the namespace it is bound under (`SYLO_DEBUG`) as its own `SYLO`.
 */
export class DebugSylo extends Sylo {
  constructor(ctx: DurableObjectState, env: SyloEnv) {
    const here = env as SyloEnv & { readonly SYLO_DEBUG: DurableObjectNamespace<Sylo> };
    const recipient = (globalThis as { debugTeamRecipient?: string }).debugTeamRecipient;
    const accounts = (globalThis as { debugAccounts?: string }).debugAccounts;
    super(ctx, {
      ...env,
      SYLO: here.SYLO_DEBUG,
      ...(recipient === undefined ? {} : { DEBUG_TEAM_RECIPIENT: recipient }),
      ...(accounts === undefined ? {} : { DEBUG_ACCOUNTS: accounts }),
      SYLO_ENV: "local",
    });
  }
}

/**
 * A per-person object whose bindings a test sets: `globalThis` values read each time the object starts, so a test can change them across a restart. Bound as
 * `SYLO_MODES`, which it takes as its own `SYLO`.
 */
export class ModesSylo extends Sylo {
  constructor(ctx: DurableObjectState, env: SyloEnv) {
    const here = env as SyloEnv & { readonly SYLO_MODES: DurableObjectNamespace<Sylo> };
    // `globalThis.speculateFirst` set: the first call is asked ahead of the intake plan (`SPECULATE_FIRST` is off in the tests' bindings).
    const ahead = (globalThis as { speculateFirst?: true }).speculateFirst === true;
    // `globalThis.uncensoredEnv` set: the Uncensored model's bindings (src/uncensored-wire.test.ts), read as the object starts.
    const uncensored = (globalThis as { uncensoredEnv?: Record<string, string> }).uncensoredEnv;
    // `globalThis.debugTeamRecipient` and `debugAccounts` set: the object keeps traces as `DebugSylo` does (src/requests-wire.test.ts).
    const { debugTeamRecipient: recipient, debugAccounts: traced } = globalThis as { debugTeamRecipient?: string; debugAccounts?: string };
    super(ctx, {
      ...env,
      ...uncensored,
      ...(recipient === undefined || traced === undefined ? {} : { DEBUG_TEAM_RECIPIENT: recipient, DEBUG_ACCOUNTS: traced }),
      SYLO: here.SYLO_MODES,
      // `globalThis.guestMarks` set: the object marks guests as dev does (src/guest.test.ts).
      ...((globalThis as { guestMarks?: string }).guestMarks === undefined ? {} : { GUEST_MARKS: (globalThis as { guestMarks?: string }).guestMarks }),
      ...(ahead ? { SPECULATE_FIRST: "on" } : {}),
      // `globalThis.clientSilence` set: a silent client connection is counted gone, as everywhere but the tests (`CLIENT_SILENCE` is off in their bindings).
      ...((globalThis as { clientSilence?: true }).clientSilence === true ? { CLIENT_SILENCE: "on" } : {}),
      SYLO_ENV: "local",
    });
  }
}

/**
 * A call's own object with bindings a test sets (src/phone/call-object.test.ts): the phone line's, against the fake line and SFU, and the
 * namespace it tells "the person's Sylo" through, in `globalThis.phoneCallEnv`, read as it starts. Bound as `PHONE_CALL` in the tests.
 */
export class TestCall extends PhoneCall {
  constructor(ctx: DurableObjectState, env: SyloEnv) {
    super(ctx, { ...env, ...(globalThis as { phoneCallEnv?: Partial<SyloEnv> }).phoneCallEnv });
  }
}

/**
 * A chat's object whose two people are the tests' stand-ins (src/chat/test-own-object.ts), or their real objects with `real`, with a deployment and a size, all
 * set by a test in `globalThis.chatWorld`: the size is read each time it is asked, the others as it starts. Bound as `CHAT` in the tests.
 */
export class TestChat extends Chat {
  constructor(ctx: DurableObjectState, env: SyloEnv) {
    const { CHAT_PEOPLE, SYLO_MODES } = env as SyloEnv & {
      readonly CHAT_PEOPLE: DurableObjectNamespace<TestOwnObject>;
      readonly SYLO_MODES: DurableObjectNamespace<Sylo>;
    };
    const { deployment = "local", real = false } = (globalThis as { chatWorld?: { readonly deployment?: string; readonly real?: boolean } }).chatWorld ?? {};
    super(ctx, { ...env, SYLO: real ? SYLO_MODES : (CHAT_PEOPLE as unknown as SyloEnv["SYLO"]), SYLO_ENV: deployment });
  }

  protected override storedBytes(): number {
    return (globalThis as { chatWorld?: { readonly storedBytes?: number } }).chatWorld?.storedBytes ?? super.storedBytes();
  }
}

/** Stands in for a person's Sylo to a call's object: keeps what it was told, in order. Bound as `PHONE_EVENTS` in the tests. */
export class PhoneEventSink extends DurableObject {
  readonly #told: PhoneCallEvent[] = [];

  phoneCallEvent(event: PhoneCallEvent): Promise<void> {
    this.#told.push(event);
    return Promise.resolve();
  }

  told(): readonly PhoneCallEvent[] {
    return this.#told;
  }
}

/**
 * A per-person object that places phone calls, against the fake line (src/phone/fake-telnyx.ts), for the tests of the calls desk
 * (src/calls.test.ts): the global test bindings have calls off. It takes the namespace it is bound under (`SYLO_CALLS`) as its own `SYLO`. Its
 * webhook key is any well-formed one: an object checks no webhook, the route in front of it does.
 */
export class CallsSylo extends Sylo {
  constructor(ctx: DurableObjectState, env: SyloEnv) {
    const here = env as SyloEnv & { readonly SYLO_CALLS: DurableObjectNamespace<Sylo> };
    // `globalThis.callsMode`: a test of calls for the testers alone sets `CALLS` and `CALL_TEST_ACCOUNTS` over the fake line's `on`.
    const callsMode = (globalThis as { callsMode?: { readonly CALLS: string; readonly CALL_TEST_ACCOUNTS?: string } }).callsMode;
    super(ctx, {
      ...env,
      ...fakePhoneEnv(btoa(String.fromCharCode(...new Uint8Array(32).fill(8)))),
      ...callsMode,
      SYLO: here.SYLO_CALLS,
      SYLO_ENV: "local",
    });
  }
}

interface Kept {
  readonly method: string;
  readonly target: string;
  readonly body: string;
}

const sent: Kept[] = [];
let down = false;
/** While true, a redemption's answer lacks `logged`: a Worker from before it put its receipts in the Unlock Log itself (key release spec, rule 31). */
let older = false;
let gate: { readonly open: Promise<void>; readonly release: () => void } | undefined;
/** The answers kept back, by the account whose redemption each is: a test counts its own person's, never one left over from another test. */
const parked = new Map<string, number>();

export class TestKeyRelease extends WorkerEntrypoint {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/test/sent":
        return Response.json(sent);
      case "/test/clear":
        sent.length = 0;
        return Response.json({});
      case "/test/down":
        down = true;
        return Response.json({});
      case "/test/up":
        down = false;
        return Response.json({});
      case "/test/older-worker":
        older = true;
        return Response.json({});
      case "/test/current-worker":
        older = false;
        return Response.json({});
      case "/test/hold-redeems": {
        // A gate still shut is let go first, so no answer is ever kept back by one nothing can open.
        gate?.release();
        const { promise, resolve } = Promise.withResolvers<void>();
        gate = { open: promise, release: resolve };
        return Response.json({});
      }
      case "/test/release-redeems":
        gate?.release();
        gate = undefined;
        return Response.json({});
      case "/test/held": {
        const account = url.searchParams.get("account");
        return Response.json({ parked: account === null ? [...parked.values()].reduce((sum, each) => sum + each, 0) : (parked.get(account) ?? 0) });
      }
      default:
        break;
    }
    const body = await request.text();
    sent.push({ method: request.method, target: `${url.pathname}${url.search}`, body });
    if (down) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    const forwarded = new Request(request.url, { method: request.method, ...(request.method === "GET" ? {} : { body }) });
    const answered = await keyrelease.fetch(forwarded, this.env as Parameters<typeof keyrelease.fetch>[1]);
    const held = gate;
    if (held !== undefined && url.pathname.startsWith("/v1/redeem/")) {
      const account = url.pathname.slice("/v1/redeem/".length);
      parked.set(account, (parked.get(account) ?? 0) + 1);
      try {
        await held.open;
      } finally {
        parked.set(account, (parked.get(account) ?? 1) - 1);
      }
    }
    if (older && url.pathname.startsWith("/v1/redeem/") && answered.status === 200) {
      const { logged: _logged, ...rest } = (await answered.json()) as Record<string, unknown>;
      return Response.json(rest);
    }
    return answered;
  }
}
