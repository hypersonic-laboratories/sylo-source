import { describe, expect, it } from "vitest";
import { type FetchFn, PhoneCheck, type PhoneFailure, phoneNumberFrom } from "./phone-check.ts";

interface Call {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
}

function google(answers: Record<string, () => Response>): { readonly fetch: FetchFn; readonly calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ method: String(init.method), url: parsed, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const answer = answers[parsed.pathname];
    if (answer === undefined) {
      throw new TypeError("offline");
    }
    return answer();
  };
  return { fetch: fetchFn, calls };
}

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const settings = { apiKey: "public-web-key" };
// biome-ignore lint/security/noSecrets: an Identity Toolkit method name, not a secret.
const CONFIRM = "/v1/accounts:signInWithPhoneNumber";
const SEND = "/v1/accounts:sendVerificationCode";
const NUMBER = "+15555550123";
const TOKEN = "recaptcha-token-for-test";

/** A check against `answers` that keeps what it reports. */
function checkWith(answers: Record<string, () => Response>): { readonly check: PhoneCheck; readonly reports: PhoneFailure[] } {
  const reports: PhoneFailure[] = [];
  return { check: new PhoneCheck(settings, { fetch: google(answers).fetch, report: (failure) => reports.push(failure) }), reports };
}

/** Google's error body: Identity Toolkit's code in `message`, or the API front door's sentence there and its code in an ErrorInfo detail. */
const googleError = (status: number, message: string, reason?: string) =>
  json(status, {
    error: {
      code: status,
      message,
      ...(reason === undefined ? {} : { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com" }] }),
    },
  });

describe("phoneNumberFrom", () => {
  it("takes an international number however it's spaced, and nothing else", () => {
    expect(phoneNumberFrom("+44 7700 900123")).toBe("+447700900123");
    expect(phoneNumberFrom("+1 (555) 010-0199")).toBe("+15550100199");
    expect(phoneNumberFrom("07700 900123")).toBeUndefined();
    expect(phoneNumberFrom("+0 123 456 789")).toBeUndefined();
    expect(phoneNumberFrom("+44 7700 900123 ext 4")).toBeUndefined();
  });
});

describe("PhoneCheck", () => {
  it("gets the site key, texts a code and confirms it, through Identity Toolkit with the project's key", async () => {
    const { fetch, calls } = google({
      "/v1/recaptchaParams": json(200, { recaptchaSiteKey: "site-key" }),
      [SEND]: json(200, { sessionInfo: "session-info" }),
      [CONFIRM]: json(200, { idToken: "id-token", refreshToken: "dropped", phoneNumber: "+447700900123", localId: "x" }),
    });
    const reports: PhoneFailure[] = [];
    const check = new PhoneCheck(settings, { fetch, report: (failure) => reports.push(failure) });
    expect(await check.recaptchaSiteKey()).toEqual({ ok: true, value: "site-key" });
    expect(await check.sendCode("+447700900123", "captcha-token")).toEqual({ ok: true, value: "session-info" });
    expect(await check.confirmCode("session-info", " 123456 ")).toEqual({ ok: true, value: { idToken: "id-token", phoneNumber: "+447700900123" } });
    expect(calls.map((call) => [call.method, call.url.host, call.url.pathname, call.url.searchParams.get("key"), call.body])).toEqual([
      ["GET", "identitytoolkit.googleapis.com", "/v1/recaptchaParams", "public-web-key", undefined],
      ["POST", "identitytoolkit.googleapis.com", SEND, "public-web-key", { phoneNumber: "+447700900123", recaptchaToken: "captcha-token" }],
      ["POST", "identitytoolkit.googleapis.com", CONFIRM, "public-web-key", { sessionInfo: "session-info", code: "123456" }],
    ]);
    expect(reports).toEqual([]);
  });

  it("turns the person's own faults into what they can act on, and reports none of them", async () => {
    const failing = (message: string) => checkWith({ [CONFIRM]: json(400, { error: { message } }) });
    const cases = [
      ["INVALID_CODE", "invalid_code"],
      ["SESSION_EXPIRED", "code_expired"],
      ["TOO_MANY_ATTEMPTS_TRY_LATER : Try again later.", "too_many_attempts"],
      ["INVALID_PHONE_NUMBER : Invalid format.", "invalid_number"],
      ["CAPTCHA_CHECK_FAILED", "captcha_failed"],
    ] as const;
    for (const [message, problem] of cases) {
      const { check, reports } = failing(message);
      expect(await check.confirmCode("s", "1")).toEqual({ ok: false, problem });
      expect(reports).toEqual([]);
    }
    const offline = checkWith({});
    expect(await offline.check.recaptchaSiteKey()).toEqual({ ok: false, problem: "network" });
    expect(offline.reports).toEqual([]);
  });

  it.for([
    ["billing off", googleError(400, "BILLING_NOT_ENABLED"), 400, "BILLING_NOT_ENABLED"],
    ["phone sign-in off", googleError(400, "OPERATION_NOT_ALLOWED"), 400, "OPERATION_NOT_ALLOWED"],
    [
      "a region the project doesn't text",
      googleError(400, "OPERATION_NOT_ALLOWED : SMS unable to be sent until this region enabled by the app developer."),
      400,
      "OPERATION_NOT_ALLOWED",
    ],
    ["the project's SMS quota", googleError(400, "QUOTA_EXCEEDED : Exceeded quota for verifying phone numbers."), 400, "QUOTA_EXCEEDED"],
    ["no Authentication set up", googleError(400, "CONFIGURATION_NOT_FOUND"), 400, "CONFIGURATION_NOT_FOUND"],
    ["a bad key", googleError(400, "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), 400, "API_KEY_INVALID"],
    [
      "a key that refuses this page",
      googleError(403, "Requests from referer https://app.example.com/ are blocked.", "API_KEY_HTTP_REFERRER_BLOCKED"),
      403,
      "API_KEY_HTTP_REFERRER_BLOCKED",
    ],
    [
      "the API turned off",
      googleError(403, "Identity Toolkit API has not been used in project 0 before or it is disabled.", "SERVICE_DISABLED"),
      403,
      "SERVICE_DISABLED",
    ],
  ] as const)("names a fault on our side as unavailable and reports Google's code and status: %s", async ([, answer, status, code]) => {
    const { check, reports } = checkWith({ [SEND]: answer });
    expect(await check.sendCode(NUMBER, TOKEN)).toEqual({ ok: false, problem: "unavailable" });
    expect(reports).toEqual([{ call: "send", problem: "unavailable", code, status }]);
  });

  it("reports what it can't place: an unknown code, an answer that isn't Google's, a success without what it promised", async () => {
    const unknown = checkWith({ "/v1/recaptchaParams": googleError(400, "SOMETHING_NEW : with a detail") });
    expect(await unknown.check.recaptchaSiteKey()).toEqual({ ok: false, problem: "unexpected" });
    expect(unknown.reports).toEqual([{ call: "site_key", problem: "unexpected", code: "SOMETHING_NEW", status: 400 }]);

    const gateway = checkWith({ [SEND]: () => new Response("<html>Bad gateway</html>", { status: 502 }) });
    expect(await gateway.check.sendCode(NUMBER, TOKEN)).toEqual({ ok: false, problem: "unexpected" });
    expect(gateway.reports).toEqual([{ call: "send", problem: "unexpected", code: undefined, status: 502 }]);

    const empty = checkWith({ [CONFIRM]: json(200, { refreshToken: "dropped" }) });
    expect(await empty.check.confirmCode("session-info", "123456")).toEqual({ ok: false, problem: "unexpected" });
    expect(empty.reports).toEqual([{ call: "confirm", problem: "unexpected", code: undefined, status: 200 }]);
  });

  it("takes only a code's shape from Google's answer, so the number, the token, the session info and the key never reach a report", async () => {
    const { check, reports } = checkWith({
      [SEND]: googleError(400, `${NUMBER.slice(1)} ${TOKEN} public-web-key`, `${NUMBER} session-info`),
      [CONFIRM]: googleError(400, `+${NUMBER.slice(1)} : not valid`),
    });
    expect(await check.sendCode(NUMBER, TOKEN)).toEqual({ ok: false, problem: "unexpected" });
    expect(await check.confirmCode("session-info", "123456")).toEqual({ ok: false, problem: "unexpected" });
    expect(reports).toEqual([
      { call: "send", problem: "unexpected", code: undefined, status: 400 },
      { call: "confirm", problem: "unexpected", code: undefined, status: 400 },
    ]);
    expect(JSON.stringify(reports)).not.toMatch(/5555550123|recaptcha-token|session-info|public-web-key/);
  });
});
