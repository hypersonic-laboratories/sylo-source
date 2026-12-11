import { describe, expect, it } from "vitest";
import { firebaseFor } from "../config/firebase.ts";
import { memoryStore } from "../platform/device-store.ts";
import { forgetPhoneChecked, handoffOf, loadPhoneChecked, type PhoneAsked, phoneGate, savePhoneChecked, statusOf } from "./phone-step.ts";
import { type FetchFn, SignInClient } from "./sign-in-client.ts";

const SESSION = { kind: "session", session: "s".repeat(43), user: "user-1" } as const;
const FIREBASE = firebaseFor("staging", { phoneStep: undefined, apiKey: "public-web-key" });
const ORIGIN = "https://api.example.com";

function gate(overrides: { readonly checkedFor?: string; readonly asked?: PhoneAsked; readonly platform?: string } = {}) {
  return phoneGate({
    credential: SESSION,
    checkedFor: overrides.checkedFor,
    firebase: FIREBASE,
    platform: overrides.platform ?? "web",
    asked: overrides.asked,
  });
}

describe("phoneGate", () => {
  it("asks the backend about a signed-in user once, waits for its answer, and shows the step only when it has no verified phone", () => {
    expect(gate()).toBe("ask");
    expect(gate({ asked: { user: "user-1", status: "asking" } })).toBe("wait");
    expect(gate({ asked: { user: "user-1", status: "needed" } })).toBe("step");
    expect(gate({ asked: { user: "user-1", status: "checked" } })).toBe("none");
    expect(gate({ asked: { user: "someone-else", status: "checked" } })).toBe("ask");
  });

  it("lets the person through when the backend gave no answer, to ask again next time", () => {
    expect(gate({ asked: { user: "user-1", status: "unknown" } })).toBe("none");
  });

  it("asks nothing for a user the device remembers as checked", () => {
    expect(gate({ checkedFor: "user-1" })).toBe("none");
    expect(gate({ checkedFor: "someone-else" })).toBe("ask");
  });

  it("is off without a Firebase project, on phones for now, and for dev tokens and the signed out", () => {
    expect(phoneGate({ credential: SESSION, checkedFor: undefined, firebase: undefined, platform: "web", asked: undefined })).toBe("none");
    expect(gate({ platform: "ios" })).toBe("none");
    expect(gate({ platform: "android" })).toBe("none");
    expect(gate({ platform: "desktop" })).toBe("none");
    expect(
      phoneGate({ credential: { kind: "dev", token: "d".repeat(32) }, checkedFor: undefined, firebase: FIREBASE, platform: "web", asked: undefined }),
    ).toBe("none");
    expect(phoneGate({ credential: undefined, checkedFor: undefined, firebase: FIREBASE, platform: "web", asked: undefined })).toBe("none");
  });
});

describe("the backend's answers", () => {
  it("reads whether the user has verified a phone", () => {
    expect(statusOf({ ok: true, value: 1_760_000_000_000 })).toBe("checked");
    expect(statusOf({ ok: true, value: null })).toBe("needed");
    expect(statusOf({ ok: false, problem: "network" })).toBe("unknown");
    expect(statusOf({ ok: false, problem: "unauthenticated" })).toBe("unknown");
  });

  it("says what became of the ID token", () => {
    expect(handoffOf({ ok: true, value: 1 })).toBe("taken");
    expect(handoffOf({ ok: false, problem: "phone_refused" })).toBe("refused");
    expect(handoffOf({ ok: false, problem: "phone_unavailable" })).toBe("unavailable");
    expect(handoffOf({ ok: false, problem: "network" })).toBe("network");
    expect(handoffOf({ ok: false, problem: "too_large" })).toBe("unexpected");
  });
});

interface Sent {
  readonly method: string | undefined;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

function backend(status: number, answer: unknown): { readonly fetch: FetchFn; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    sent.push({
      method: init.method,
      url,
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body === undefined ? undefined : String(init.body),
    });
    return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch: fetchFn, sent };
}

describe("SignInClient's phone routes", () => {
  it("asks with the backend token, and reads a time or null", async () => {
    const verified = backend(200, { phoneVerified: 1_760_000_000_000 });
    expect(await new SignInClient(ORIGIN, verified.fetch).phoneVerified("backend-token")).toEqual({ ok: true, value: 1_760_000_000_000 });
    expect(verified.sent).toEqual([{ method: "GET", url: `${ORIGIN}/auth/phone`, headers: { authorization: "Bearer backend-token" }, body: undefined }]);
    const never = backend(200, { phoneVerified: null });
    expect(await new SignInClient(ORIGIN, never.fetch).phoneVerified("backend-token")).toEqual({ ok: true, value: null });
  });

  it("hands over the ID token and nothing else", async () => {
    const taken = backend(200, { phoneVerified: 1_760_000_000_000 });
    expect(await new SignInClient(ORIGIN, taken.fetch).verifyPhone("backend-token", "a.b.c")).toEqual({ ok: true, value: 1_760_000_000_000 });
    expect(taken.sent).toEqual([
      {
        method: "POST",
        url: `${ORIGIN}/auth/phone`,
        headers: { "content-type": "application/json", authorization: "Bearer backend-token" },
        body: JSON.stringify({ idToken: "a.b.c" }),
      },
    ]);
  });

  it("maps the backend's refusals", async () => {
    const refused = backend(400, { error: "phone_refused" });
    expect(await new SignInClient(ORIGIN, refused.fetch).verifyPhone("t", "a.b.c")).toEqual({ ok: false, problem: "phone_refused" });
    const unavailable = backend(503, { error: "phone_unavailable" });
    expect(await new SignInClient(ORIGIN, unavailable.fetch).verifyPhone("t", "a.b.c")).toEqual({ ok: false, problem: "phone_unavailable" });
    const odd = backend(200, { phoneVerified: null });
    expect(await new SignInClient(ORIGIN, odd.fetch).verifyPhone("t", "a.b.c")).toEqual({ ok: false, problem: "unexpected" });
  });
});

describe("the stored check", () => {
  it("names the user it was passed for, until forgotten", async () => {
    const store = memoryStore();
    expect(await loadPhoneChecked(store)).toBeUndefined();
    await savePhoneChecked(store, "user-1");
    expect(await loadPhoneChecked(store)).toBe("user-1");
    await forgetPhoneChecked(store);
    expect(await loadPhoneChecked(store)).toBeUndefined();
  });
});
