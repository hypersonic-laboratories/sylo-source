// The event a failed phone check sends, from Google's answer to what leaves for our error tracker: the SDK is stood in for, so its options
// and the exception and tags it is handed are the app's own, and the event it would build goes through the app's own scrubber.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { beforeSend, PRODUCTION_GLITCHTIP_HOST, type ReportingConfig } from "../errors/options.ts";
import { startErrorReporting } from "../errors/reporting.ts";
import { PhoneCheck } from "./phone-check.ts";
import { reportPhoneFailure } from "./phone-report.ts";

const sentry = vi.hoisted(() => ({
  options: undefined as ReportingConfig | undefined,
  captured: [] as [unknown, unknown][],
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

vi.mock("../errors/client.ts", () => ({
  init: (options: ReportingConfig): void => {
    sentry.options = options;
  },
  captureException: (error: unknown, hint: unknown): string => {
    sentry.captured.push([error, hint]);
    return "a".repeat(32);
  },
}));

const NUMBER = "+15555550123";
const TOKEN = "recaptcha-token-for-test";
const SESSION = "session-info-for-test";
const KEY = "public-web-key";
const SEND_URL = `https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${KEY}`;
const SECRETS = /5555550123|recaptcha-token|session-info|public-web-key/;

describe("reportPhoneFailure", () => {
  beforeAll(() => {
    expect(startErrorReporting(`https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`, "staging", "abc1234")).toBe("on");
  });

  it("sends Google's code and the HTTP status, and nothing of what was sent, through the scrubber", async () => {
    const billingOff = new Response(JSON.stringify({ error: { code: 400, message: "BILLING_NOT_ENABLED", status: "INVALID_ARGUMENT" } }), { status: 400 });
    const check = new PhoneCheck({ apiKey: KEY }, { fetch: async () => billingOff, report: reportPhoneFailure });
    expect(await check.sendCode(NUMBER, TOKEN)).toEqual({ ok: false, problem: "unavailable" });

    expect(sentry.captured).toHaveLength(1);
    const [error, hint] = sentry.captured[0] ?? [];
    const tags = { component: "app", site: "auth.phone.send", platform: "web", error_code: "BILLING_NOT_ENABLED", http_status: 400 };
    expect(hint).toEqual({ tags });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "PhoneCheckError", message: "" });

    // What an SDK could put around it: the request it saw, breadcrumbs and extra data, each holding what was sent. Only the tags survive.
    const event = {
      event_id: "b".repeat(32),
      level: "error",
      platform: "javascript",
      environment: "staging",
      release: "abc1234",
      tags: Reflect.get(Object(hint), "tags"),
      exception: { values: [{ type: "PhoneCheckError", value: `${NUMBER} ${TOKEN}`, mechanism: { type: "generic", handled: true } }] },
      request: { url: SEND_URL, data: { phoneNumber: NUMBER, recaptchaToken: TOKEN } },
      breadcrumbs: [{ category: "fetch", data: { url: SEND_URL, status_code: 400 } }],
      extra: { sessionInfo: SESSION },
      user: { id: NUMBER },
    };
    const sent = beforeSend({ ...event, type: undefined });
    expect(sent).toEqual({
      event_id: "b".repeat(32),
      level: "error",
      platform: "javascript",
      environment: "staging",
      release: "abc1234",
      tags,
      exception: { values: [{ type: "PhoneCheckError", mechanism: { type: "generic", handled: true } }] },
      type: undefined,
    });
    expect(JSON.stringify(sent)).not.toMatch(SECRETS);
  });

  it("keeps the code tag to a code: a stray value in its place is dropped", async () => {
    const sent = beforeSend({ type: undefined, tags: { site: "auth.phone.send", error_code: `${NUMBER} ${SESSION}`, http_status: 400 } });
    expect(sent).toEqual({ tags: { component: "app", site: "auth.phone.send", http_status: 400 }, type: undefined });
  });
});
