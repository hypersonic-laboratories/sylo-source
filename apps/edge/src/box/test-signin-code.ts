// The rig the one-time code tests share: a broker that offers a code's group, a fake Gmail, and the checks that no code leaks.
// Split from signin-code.test.ts so each test file reports inside the harness' per-file time.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { FakeProviderServer } from "@sylo/connectors/testing";
import { type FillKey, SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ClientFrame, type ServerFrame, SIGNIN_CODE_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { expect, onTestFinished, vi } from "vitest";
import worker from "../main.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, type TestBackend } from "../test-backend.ts";
import { connect, type Device } from "../test-device.ts";
import { restart } from "../test-package.ts";
import { notShownLine, verifiedLine } from "./signin-flow.ts";
import { CODE_WINDOW_KEY } from "./signin-keeper.ts";
import { type Answer, dumpOf, type FakeBroker, type Mocked, readByTask, WAIT_MS, type World } from "./test-signin.ts";

export const callbackUrl = (): string => String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
/** Google's addresses the fake answers in place of the network. */
export const GOOGLE = ["https://accounts.google.com/", "https://oauth2.googleapis.com/", "https://gmail.googleapis.com/"] as const;
/** The code the phone or the mail holds: a canary nothing but the broker's opened seal may hold. */
export const CODE = "482913";
// The code as a code appears, not as six digits inside a longer number: frames carry millisecond clocks, and one of them can hold these digits.
export const codeAsCode = (): RegExp => new RegExp(`(?<!\\d)${CODE}(?!\\d)`, "u");
export const START = "AAAAAAAAAAAAAAAAAAAAAA";
/** The task's last message is the attempt's end: signed in, checked on the site, or the site not showing it (the fake box's page shows no sign of the person after the fill). */
export const endedBy = (world: World): boolean => {
  const last = readByTask(world.task).at(-1) ?? "";
  return last.startsWith(verifiedLine("example.com")) || last.startsWith(notShownLine("example.com"));
};
export const cryptoCore = (): SyloCrypto => SyloCrypto.instantiate(cryptoModule, { environment: "production" });

/** A broker that offers the refused field as a group of six for a code, to a fill key the core made for the task, and opens what it's sent. */
export function codeBroker(opened: string[], options: { readonly badKey?: boolean } = {}): (broker: FakeBroker) => void {
  return (broker) => {
    let key: FillKey | undefined;
    const fill = new Uint8Array(16).fill(9);
    broker.offerAnswer = (args) => {
      const made = cryptoCore().createFillKey({ run: String(args.run), start: START });
      if (!made.ok) {
        throw new Error(`no fill key: ${made.code}`);
      }
      key = made.fillKey;
      // a key the core refuses to seal to: the typed code cannot go in
      const offered = options.badKey === true ? new Uint8Array(key.key.length).fill(7) : key.key;
      const offer = { fill: encodeBase64url(fill), key: encodeBase64url(offered), origin: "https://login.example.com", top: "https://www.example.com" };
      return { outcome: "done", text: JSON.stringify({ ...offer, field: "code", username: false, parts: 6 }) };
    };
    broker.fillAnswer = (sealed): Answer => {
      const bytes = decodeBase64url(String(sealed));
      const place = { fill, field: "code", origin: "https://login.example.com", top: "https://www.example.com", now: Date.now() } as const;
      const open = key === undefined || bytes === undefined ? undefined : key.openFill({ ...place, sealed: bytes });
      if (open?.ok !== true || open.kind !== "code") {
        return { outcome: "refused", code: "bad_seal" };
      }
      opened.push(open.code);
      return { outcome: "done", text: JSON.stringify({ filled: 6 }) };
    };
  };
}

/** The backend's answers and a fake Google's in place of the network, and what the Worker logged, which the list it returns holds. */
export function serving(server: FakeProviderServer): (backend: TestBackend) => readonly string[] {
  return (backend) => {
    const logged: string[] = [];
    const real = globalThis.fetch;
    // biome-ignore lint/plugin: the spy on this isolate's own fetch, put back by the test file's restoreAllMocks
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
        return backend.handle(new Request(input, init));
      }
      return GOOGLE.some((origin: string) => url.startsWith(origin)) ? google(server, url, init) : real(input, init);
    });
    // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
    const log = console.log;
    vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
      logged.push(lines.map(String).join(" "));
      log(...lines);
    });
    return logged;
  };
}

/** A request for Google, as the fake answers it. */
export async function google(server: FakeProviderServer, url: string, init: RequestInit | undefined): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = typeof init?.body === "string" ? init.body : undefined;
  const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
}

/** The phone connects the person's Google account at `read`, as the app does: the sub-intent, the provider's consent, then the callback. */
export async function connectGmail(world: World, server: FakeProviderServer): Promise<void> {
  world.phone.send(world.connectorsIntent, { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "web" });
  const consent = await world.phone.until((frame) => frame.type === "account_consent", WAIT_MS);
  const { query } = await server.consent(consent.frame.type === "account_consent" ? consent.frame.url : "", {
    kind: "allow",
    email: "me@example.com",
    subject: "google-me",
  });
  expect((await worker.fetch(new Request(`${callbackUrl()}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
  const result = await world.phone.until((frame) => frame.type === "account_result", WAIT_MS);
  expect(result.frame).toMatchObject({ outcome: "connected", level: "read" });
}

/** What a phone seals for a code's request: the code, to the request's fill key for its fill, for its origins, as its core seals it. */
export function phoneSeals(request: SigninFrame, code: string): string {
  const key = decodeBase64url(request.key ?? "") ?? new Uint8Array();
  const fill = decodeBase64url(request.fill ?? "") ?? new Uint8Array();
  expect(cryptoCore().checkFillKey({ key, run: request.runId })).toMatchObject({ ok: true, run: request.runId });
  const now = Date.now();
  const contents = { kind: "code", origins: [request.origin], top: request.top, exp: now + 5 * 60_000, code } as const;
  const sealed = cryptoCore().sealFill({ key, run: request.runId, fill, contents, now });
  if (!sealed.ok) {
    throw new Error(`the phone sealed nothing: ${sealed.code}`);
  }
  return encodeBase64url(sealed.sealed);
}

export const mailFrames = (frames: readonly { readonly frame: ServerFrame }[]): ServerFrame[] =>
  frames.flatMap(({ frame }) => (frame.type === "signin_mail" ? [frame] : []));

export async function holdsNoCode(world: World): Promise<void> {
  const told = JSON.stringify([...world.phone.arrivals, ...world.laptop.arrivals, ...world.older.arrivals]);
  for (const text of [told, world.logged.join("\n"), JSON.stringify(world.task.calls.map((call) => call.messages)), await dumpOf(world.person.name)]) {
    expect(text).not.toMatch(codeAsCode());
  }
}

/** What a message judged a code that no request takes is told. */
export const NOT_SENT = "That looked like a sign-in code, so it wasn't sent. To send a number as a message, add a word to it.";

/** The window in which a code is awaited, as the object keeps it in the clear. */
export function windowOf(name: string): Promise<{ until: number; ids: [string, number][] } | undefined> {
  return runInDurableObject(
    syloStub(env, name),
    (_instance, state) => state.storage.kv.get(CODE_WINDOW_KEY) as { until: number; ids: [string, number][] } | undefined,
  );
}

/** The window shut, as the tail passing leaves it, with the ids judged kept (an id outlasts it). */
export async function shutWindow(name: string): Promise<void> {
  const kept = await windowOf(name);
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.kv.put(CODE_WINDOW_KEY, { until: 0, ids: kept?.ids ?? [] }));
}

/** A reply that is only a code, as the app sends one: the quote it opens with, and the message it answers. */
export const REPLY = { text: `> Sign me in at Example\n\n${CODE}`, replyTo: { messageId: "m-1", quote: "Sign me in at Example" } } as const;

/** What the person's devices, the models, the log and the record hold of the code after a try: nothing. */
export async function holdsNoDigit(world: World, phones: readonly Device[], modelSaw: readonly string[]): Promise<void> {
  expect(modelSaw.join("\n")).not.toMatch(codeAsCode());
  expect(JSON.stringify(phones.map((phone) => phone.arrivals))).not.toMatch(codeAsCode());
  expect(world.logged.join("\n")).not.toMatch(codeAsCode());
  expect(await dumpOf(world.person.name)).not.toMatch(codeAsCode());
}

/** The object restarts (a deploy or an eviction) and the phone connects again with no session: the session it sends once it should unlock. */
export async function reconnect(world: World): Promise<{ readonly phone: Device; readonly session: ClientFrame }> {
  await restart(syloStub(env, world.person.name));
  const phone = await connect(world.person.name, env);
  const welcome = await phone.open(0, SIGNIN_CODE_MINOR);
  const key = welcome.find((frame) => frame.type === "welcome");
  if (key?.type !== "welcome" || key.activationKey === undefined) {
    throw new Error("no welcome");
  }
  const { id: _, ...session } = world.person.session(key.activationKey);
  return { phone, session };
}

/** What the models were asked from now on, as text: every message of every call, so a digit anywhere in it shows. */
export function spyOnModel(mocked: Mocked): string[] {
  const saw: string[] = [];
  const real = mocked.streamFn;
  if (real === undefined) {
    throw new Error("no model to watch");
  }
  mocked.streamFn = (scripted, context, call) => {
    saw.push(JSON.stringify(context.messages));
    return real(scripted, context, call);
  };
  // not a vitest mock, so `restoreAllMocks` does not undo it: the spy takes itself off when its test ends
  onTestFinished(() => {
    mocked.streamFn = real;
  });
  return saw;
}

/**
 * A task that acts on the page, then types into the code's field, which the box refuses: the sign-in that opens holds the task, so it has made
 * three calls (the page, the click, the type) while the request waits, and its next call reads how the sign-in ended.
 */
export const CODE_TASK = [
  { commands: ["sylo browser click --ref e3"] },
  { commands: ['sylo browser type --ref e2 --text "1"'] },
  { text: ["You're signed in."] },
] as const;
