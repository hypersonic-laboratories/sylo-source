// A phone that signed up before it could make its device, as the app holds it: this device built as on a phone (the crypto core's binding
// stood in for by the WebAssembly module, the key module by Node's keys), its session's tokens, and a backend that starts an account only
// under the identity the sign-in named (backend API spec, rule 22). It is sent back to sign in once, and one sign-in starts its account; a
// phone that can't make its device is told why and never sent back.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoCredentials } from "../chat/connection.ts";
import type { FetchFn } from "../device/enroll.ts";
import type { KeyPurpose } from "../device/key-store.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { thisDevice } from "../device/this-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { asOnPhone, withWebCrypto } from "../platform/test-hermes.ts";
import { accountOf, SessionTokenSource } from "./session-tokens.ts";
import { enrollOrSignInAgain } from "./sign-in-again.ts";
import { SignInClient } from "./sign-in-client.ts";

const phone = vi.hoisted(() => ({ module: undefined as object | undefined, native: undefined as object | undefined }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));
// As Metro builds the app for a phone: the native seams, not the web build's.
vi.mock("../device/crypto", () => import("../device/crypto.native.ts"));
vi.mock("../device/platform-keys", () => import("../device/platform-keys.native.ts"));
vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, options)),
}));
vi.mock("../../../modules/sylo-keys/index.ts", () => ({
  // biome-ignore lint/style/useNamingConvention: the key module's own export.
  get SyloKeys() {
    return phone.native;
  },
}));

const ORIGIN = "https://api.example.com";
phone.module = await loadModule();

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The key module as a phone answers it; `refused` makes the purposes it throws for, with a native code, as a phone with no screen lock does. */
function keyModule(refused: { readonly purposes: readonly KeyPurpose[]; readonly code: string } = { purposes: [], code: "" }) {
  const keys = fakeKeys({ biometrics: refused.purposes.length > 0 ? "unavailable" : "available" });
  return {
    generate: async (alias: string, purpose: KeyPurpose) => {
      if (refused.purposes.includes(purpose)) {
        throw Object.assign(new Error("no check this key needs is set up on this phone"), { code: refused.code });
      }
      return keys.generate(alias, purpose);
    },
    publicKey: (alias: string) => keys.publicKey(alias) ?? null,
    signNow: (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    sign: async (alias: string, message: Uint8Array) => keys.signNow(alias, message),
    agree: (alias: string, point: Uint8Array) => keys.agree(alias, point),
    remove: (alias: string) => keys.remove(alias),
    store: (name: string, bytes: Uint8Array) => keys.store(name, bytes),
    load: (name: string) => keys.load(name) ?? null,
    erase: (name: string) => keys.erase(name),
    biometrics: () => keys.biometrics(),
    softwareFallback: () => false,
  };
}

/** A backend that signs people in, issues their tokens, and starts the account from the first genesis posted under a session naming its identity. */
function backend() {
  const checker = withWebCrypto(() => SyloCrypto.instantiate(phone.module ?? {}, { environment: "staging" }));
  const sessions = new Map<string, string | null>();
  const heads: Uint8Array[] = [];
  const registered: string[] = [];
  let account: string | undefined;
  // The backend tokens issued, each to its session, which a request's bearer names.
  const issued = new Map<string, string>();
  const token = (session: string, aud: "backend" | "edge") => {
    const now = Date.now();
    const sid = encodeBase64url(new TextEncoder().encode(session.padEnd(16, "_").slice(0, 16)));
    const claims = { sid, sub: "user", aud, env: "staging", iat: now, exp: now + 600_000 };
    return joinSessionToken("k", encodeSessionClaims(account === undefined ? claims : { ...claims, acct: account, slot: "main" }), new Uint8Array(64));
  };
  const genesis = (session: string, head: Uint8Array): Response => {
    const opened = checker.openChain({ heads: [head], pinned: null });
    if (!opened.ok) {
      return Response.json({ error: "bundle_refused", detail: opened.code }, { status: 400 });
    }
    // Rule 22, step 6: a genesis is taken only under a session whose sign-in named its identity.
    if (sessions.get(session) !== encodeBase64url(opened.chain.last().identity)) {
      return Response.json({ error: "bundle_refused", detail: "key_mismatch" }, { status: 400 });
    }
    heads.push(head);
    account = encodeBase64url(opened.chain.last().account);
    return Response.json({ seq: 0, id: "x" });
  };
  const tokens = (body: string): Response => {
    const session = String(JSON.parse(body).session);
    if (!sessions.has(session)) {
      return Response.json({ error: "unauthenticated" }, { status: 401 });
    }
    const backendToken = token(session, "backend");
    issued.set(backendToken, session);
    return Response.json({ backendToken, edgeToken: token(session, "edge"), expires: Date.now() + 600_000 });
  };
  const postHead = (bearer: string, body: string): Response =>
    heads.length > 0
      ? Response.json({ error: "head_conflict" }, { status: 409 })
      : genesis(issued.get(bearer.replace("Bearer ", "")) ?? "", decodeBase64url(JSON.parse(body).head) ?? new Uint8Array());
  const fetch: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    const body = String(init.body ?? "{}");
    if (pathname === "/auth/token") {
      return tokens(body);
    }
    if (pathname === "/v1/bundle" && init.method === "POST") {
      return postHead(new Headers(init.headers).get("authorization") ?? "", body);
    }
    if (pathname.startsWith("/v1/devices/") && init.method === "PUT") {
      registered.push(pathname.split("/").at(-1) ?? "");
      return Response.json({});
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  /** A sign-in naming `identity`, or none: the session it starts. */
  const signIn = (identity: string | undefined): string => {
    const session = `session-${sessions.size + 1}`;
    sessions.set(session, identity ?? null);
    return session;
  };
  return { fetch, signIn, heads, registered, account: () => account };
}

/** A launch of the app on this phone: its device, and a session's tokens enrolling it as SessionBridge wires them. */
function launch(store: ReturnType<typeof memoryStore>, server: ReturnType<typeof backend>, session: string, signInAgain: () => void) {
  vi.stubGlobal("fetch", server.fetch);
  const device = thisDevice(store, "staging", ORIGIN);
  const enroll = enrollOrSignInAgain(device.enroll, { store, identity: () => device.identity(), signInAgain });
  return { device, tokens: new SessionTokenSource(new SignInClient(ORIGIN, server.fetch), session, { enroll }) };
}

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => (error instanceof NoCredentials ? error.reason : error),
  );

describe("a phone that signed up before it could make its device", () => {
  it("makes it at the next launch, is sent back to sign in once, and starts its account with one sign-in", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule();
    // The launch it signed up on: no secure random bytes yet, so no device, and a sign-in naming none.
    vi.stubGlobal("crypto", undefined);
    vi.stubGlobal("expo", undefined);
    const before = launch(store, server, "", () => undefined);
    expect(await before.device.identity()).toBeUndefined();
    vi.unstubAllGlobals();
    const session = server.signIn(undefined);

    // The next launch, with the update: it makes its device, and its enrollment under that session is refused, which sends it back once.
    asOnPhone();
    const sentBack = vi.fn();
    const after = launch(store, server, session, sentBack);
    const [first, second] = await Promise.all([refusal(after.tokens.edgeToken()), refusal(after.tokens.edgeToken())]);
    expect([first, second]).toEqual(["sign_in_again", "sign_in_again"]);
    expect(await refusal(after.tokens.edgeToken())).toBe("sign_in_again");
    expect(sentBack).toHaveBeenCalledOnce();
    expect(server.heads).toHaveLength(0);

    // A launch with that old session still kept doesn't send it back again for the same device.
    const relaunchedBack = vi.fn();
    expect(await refusal(launch(store, server, session, relaunchedBack).tokens.edgeToken())).toBe("sign_in_again");
    expect(relaunchedBack).not.toHaveBeenCalled();

    // One sign-in, naming the device it has now: the account starts with this phone, and its recovery words can be made.
    const identity = await after.device.identity();
    const again = launch(store, server, server.signIn(identity), () => undefined);
    const token = await again.tokens.edgeToken();
    expect(accountOf(token)).toBe(server.account());
    expect(server.heads).toHaveLength(1);
    expect(server.registered).toHaveLength(1);
    const recovery = again.device.recovery(
      () => again.tokens.backendToken(),
      () => undefined,
    );
    expect(await recovery?.deviceProblem?.()).toBeUndefined();
    expect((await recovery?.show())?.words).toHaveLength(24);
  });
});

describe("a phone that can't make its device", () => {
  it("is told to set a screen lock, at every launch, and never sent back to sign in", async () => {
    const store = memoryStore();
    const server = backend();
    phone.native = keyModule({ purposes: ["biometric", "passcode"], code: "ERR_UNAVAILABLE" });
    asOnPhone();
    const sentBack = vi.fn();
    const session = server.signIn(undefined);
    for (let launches = 0; launches < 2; launches += 1) {
      const { device, tokens } = launch(store, server, session, sentBack);
      expect(await device.identity()).toBeUndefined();
      expect(await refusal(tokens.edgeToken())).toBe("no_screen_lock");
      expect(await refusal(tokens.edgeToken())).toBe("no_screen_lock");
      expect(
        await device
          .recovery(
            () => tokens.backendToken(),
            () => undefined,
          )
          ?.deviceProblem?.(),
      ).toBe("no_screen_lock");
    }
    expect(sentBack).not.toHaveBeenCalled();
    expect(server.heads).toHaveLength(0);
  });

  it("is told it can't be set up when the key module fails otherwise", async () => {
    phone.native = keyModule({ purposes: ["background"], code: "ERR_KEY_FAILURE" });
    asOnPhone();
    const server = backend();
    const sentBack = vi.fn();
    const { tokens } = launch(memoryStore(), server, server.signIn(undefined), sentBack);
    expect(await refusal(tokens.edgeToken())).toBe("no_keys");
    expect(sentBack).not.toHaveBeenCalled();
  });

  // GlitchTip 9: an Android phone before 12, or one with no TEE, refuses every key it would have to hold in software (APP-04's custody,
  // launch check 124), and was told only that it "can't be set up yet"
  it("is told the phone can't hold Sylo's keys when it has no secure hardware for them", async () => {
    phone.native = keyModule({ purposes: ["background"], code: "ERR_NO_SECURE_HARDWARE" });
    asOnPhone();
    const server = backend();
    const sentBack = vi.fn();
    const { tokens } = launch(memoryStore(), server, server.signIn(undefined), sentBack);
    expect(await refusal(tokens.edgeToken())).toBe("no_secure_hardware");
    expect(sentBack).not.toHaveBeenCalled();
    expect(server.heads).toHaveLength(0);
  });
});
