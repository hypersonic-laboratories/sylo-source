// Error reporting in the backend: what an event carries and where it may go. Events are read at the transport, as GlitchTip would receive them.
import { getGlobalScope } from "@sentry/core";
import { REPORTED_FROM, REPORTED_FROM_TEXT } from "@sylo/diagnostics/error-event";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { ErrorReports, glitchtipHost, PRODUCTION_GLITCHTIP_HOST, reportingState, type SendFn } from "./error-reports.ts";
import { createLogger } from "./log.ts";

const DSN = `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/3`;
const CANARY = "canary-5b2e8c1d-api";
const RELEASE = "ab".repeat(20);

/** A send that records each envelope and answers as GlitchTip does. */
function recorder(): { readonly send: SendFn; readonly envelopes: string[]; readonly urls: string[] } {
  const envelopes: string[] = [];
  const urls: string[] = [];
  const send: SendFn = async (url, init) => {
    urls.push(url);
    envelopes.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body));
    return new Response("{}", { status: 200 });
  };
  return { send, envelopes, urls };
}

/** The event item of an envelope: its third line, after the envelope's header and the item's. */
function eventOf(envelope: string | undefined): Record<string, unknown> {
  const line = envelope?.split("\n")[2];
  const value: unknown = line === undefined ? undefined : JSON.parse(line);
  if (typeof value !== "object" || value === null) {
    throw new Error("the envelope holds no event");
  }
  return { ...value };
}

/** An error with the canary in its message, in a frame its message forges, in its cause and in a property. */
function plantedError(): Error {
  const error = new Error(`write failed for ${CANARY}\n    at ${CANARY} (${CANARY}.js:1:1)`, { cause: new Error(CANARY) });
  return Object.assign(error, { canary: CANARY, code: "store.write_failed" });
}

afterEach(() => {
  const scope = getGlobalScope();
  scope.setUser(null);
  scope.setTags({ note: undefined, site: undefined });
  scope.setExtra("note", undefined);
  scope.setContext("person", null);
});

describe("ErrorReports", () => {
  it("sends nothing where no DSN is set", async () => {
    const { send, envelopes } = recorder();
    const reports = new ErrorReports({ dsn: undefined, release: RELEASE, environment: "staging", send });
    expect(reports.state).toBe("off");
    expect(reports.report(plantedError(), "request")).toBeUndefined();
    expect(await reports.flush()).toBe(true);
    expect(envelopes).toEqual([]);
  });

  it.each([
    "https://testkey@o1.ingest.sentry.io/3",
    `http://testkey@${PRODUCTION_GLITCHTIP_HOST}/3`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}:8443/3`,
    `https://${PRODUCTION_GLITCHTIP_HOST}/3`,
    `https://testkey:secret@${PRODUCTION_GLITCHTIP_HOST}/3`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/project`,
    "not a url",
  ])("refuses %s, so a mistyped variable can't send events elsewhere", (dsn) => {
    expect(reportingState(dsn, PRODUCTION_GLITCHTIP_HOST)).toBe("refused");
  });

  it("keeps production to exactly our GlitchTip, and elsewhere to exactly the configured host", () => {
    const staging = "example-1a2b.up.railway.app";
    const state = (environment: string, dsn: string, configured?: string) =>
      new ErrorReports({ dsn, glitchtipHost: configured, release: RELEASE, environment, send: recorder().send }).state;
    expect(glitchtipHost("production", staging)).toBe(PRODUCTION_GLITCHTIP_HOST);
    expect(state("production", DSN, staging)).toBe("on");
    expect(state("production", `https://testkey@${staging}/3`, staging)).toBe("refused");
    expect(state("staging", `https://testkey@${staging}/3`, staging)).toBe("on");
    expect(state("staging", `https://testkey@example-9z8y.up.railway.app/3`, staging)).toBe("refused");
    expect(state("staging", DSN, staging)).toBe("refused");
    expect(state("staging", `https://testkey@${staging}/3`)).toBe("refused");
    expect(state("staging", DSN)).toBe("on");
  });

  it("sends one content-free event to our GlitchTip, with its id, the release, the environment, the tags and the frames", async () => {
    const { send, envelopes, urls } = recorder();
    const reports = new ErrorReports({ dsn: DSN, release: RELEASE, environment: "staging", send });
    expect(reports.state).toBe("on");
    // What a stray call to the SDK's global API would add to every event: the allowlist must drop it.
    getGlobalScope().setUser({ email: `${CANARY}@example.com` });
    getGlobalScope().setTags({ note: CANARY, site: CANARY });
    getGlobalScope().setExtra("note", CANARY);
    getGlobalScope().setContext("person", { name: CANARY });
    const eventId = reports.report(plantedError(), "migrate");
    expect(await reports.flush()).toBe(true);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).not.toContain(CANARY);
    expect(urls[0]).toBe(`https://${PRODUCTION_GLITCHTIP_HOST}/api/3/envelope/?sentry_version=7&sentry_key=testkey`);
    const event = eventOf(envelopes[0]);
    expect(event).toMatchObject({
      event_id: eventId,
      release: RELEASE,
      environment: "staging",
      platform: "node",
      tags: { component: "api", site: "migrate", error_code: "store.write_failed" },
    });
    const allowed = ["event_id", "timestamp", "level", "platform", "release", "environment", "sdk", "tags", "contexts", "exception"];
    expect(Object.keys(event).filter((key) => !allowed.includes(key))).toEqual([]);
    // Found by its function, not its file: a checkout's path may hold a space, and a frame's file never keeps one.
    expect(JSON.stringify(event)).toContain('"function":"plantedError"');
  });

  it("shows a value that isn't an Error, which has no frames, with the frames of where it was reported, marked as theirs", async () => {
    const { send, envelopes } = recorder();
    const reports = new ErrorReports({ dsn: DSN, release: RELEASE, environment: "staging", send });
    function reportingSite(): void {
      reports.report(`write failed for ${CANARY}`, "migrate");
    }
    reportingSite();
    expect(await reports.flush()).toBe(true);
    expect(envelopes[0]).not.toContain(CANARY);
    const values = (eventOf(envelopes[0]).exception as { values: { type: string; stacktrace?: { frames: { function?: string }[] } }[] }).values;
    expect(values.map((value) => value.type)).toEqual([REPORTED_FROM, "NonError"]);
    expect(values[0]).toMatchObject({ value: REPORTED_FROM_TEXT });
    expect(values[0]?.stacktrace?.frames.map((frame) => frame.function)).toContain("reportingSite");
    expect(values[1]).toEqual({ type: "NonError", mechanism: { type: "generic", handled: false } });
    // An error with frames of its own keeps them alone.
    reports.report(plantedError(), "migrate");
    expect(await reports.flush()).toBe(true);
    expect(envelopes[1]).not.toContain(REPORTED_FROM);
  });

  it("keeps a failed request's body, query, headers and the error's text out of its event", async () => {
    const { send, envelopes } = recorder();
    const reports = new ErrorReports({ dsn: DSN, release: RELEASE, environment: "staging", send });
    const app = createApp({ health: async () => undefined, log: createLogger(() => undefined), report: (error) => reports.report(error, "request") });
    app.post("/records", async (c) => {
      const body = await c.req.text();
      throw new Error(`could not store ${body}`);
    });
    const response = await app.request(`/records?q=${CANARY}`, {
      method: "POST",
      body: JSON.stringify({ note: CANARY }),
      headers: { authorization: `Bearer ${CANARY}`, cookie: `c=${CANARY}`, "content-type": "application/json" },
    });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(CANARY);
    expect(await reports.flush()).toBe(true);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).not.toContain(CANARY);
    expect(eventOf(envelopes[0])).toMatchObject({ tags: { component: "api", site: "request" }, exception: { values: [{ type: "Error" }] } });
  });
});
