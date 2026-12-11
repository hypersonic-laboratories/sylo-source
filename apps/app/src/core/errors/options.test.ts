import { describe, expect, it } from "vitest";
import { beforeSend, PRODUCTION_GLITCHTIP_HOST, reportingConfig, reportingState, scrubbed } from "./options.ts";

const DSN = `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`;
const GENERATED = "https://testkey@example-1a2b.up.railway.app/7";
const DEBUG_ID = "8b095663-6074-48b9-98c7-355a231aa3c3";

describe("reportingState", () => {
  it("is off with no DSN", () => {
    expect(reportingState(undefined, "staging")).toBe("off");
    expect(reportingState("", "staging")).toBe("off");
  });

  it("sends only to our GlitchTip: production's host anywhere, Railway's generated address outside production", () => {
    expect(reportingState(DSN, "production")).toBe("on");
    expect(reportingState(GENERATED, "staging")).toBe("on");
    expect(reportingState(GENERATED, "production")).toBe("refused");
  });

  it.for([
    "https://testkey@o0.ingest.sentry.io/7",
    "https://testkey@evil.example.com/7",
    "https://testkey@up.railway.app/7",
    "https://testkey@a.example.up.railway.app/7",
    `http://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`,
    `https://${PRODUCTION_GLITCHTIP_HOST}/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}:8443/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7?x=1`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/projects`,
    "not a dsn",
  ])("refuses %s", (dsn) => {
    expect(reportingState(dsn, "staging")).toBe("refused");
  });
});

describe("scrubbed", () => {
  it("keeps only what can't hold content: no message, value, breadcrumb, user, request, extra or device data", () => {
    const event = {
      event_id: "a".repeat(32),
      timestamp: 1_700_000_000,
      level: "error",
      platform: "javascript",
      release: "abc1234",
      environment: "staging",
      message: "your Sylo said: meet at 7 with Sam",
      user: { id: "dev-me", email: "someone@example.com" },
      request: { url: "https://example.com/?token=secret" },
      breadcrumbs: [{ message: "typed hello" }],
      extra: { draft: "hello" },
      contexts: { device: { model: "Pixel" }, runtime: { name: "hermes", version: "1" } },
      tags: { component: "app", site: "auth.phone.send", platform: "web", error_code: "BILLING_NOT_ENABLED", http_status: 400, draft: "hello there" },
      exception: { values: [{ type: "TypeError", value: "Cannot read 'hello there'", stacktrace: { frames: [{ function: "send", lineno: 3 }] } }] },
      debug_meta: {
        images: [
          { type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: DEBUG_ID },
          { type: "macho", code_file: "hello there" },
        ],
      },
    };
    const out = scrubbed(event);
    expect(out).toEqual({
      event_id: "a".repeat(32),
      timestamp: 1_700_000_000,
      level: "error",
      platform: "javascript",
      release: "abc1234",
      environment: "staging",
      tags: { component: "app", site: "auth.phone.send", platform: "web", error_code: "BILLING_NOT_ENABLED", http_status: 400 },
      contexts: { runtime: { name: "hermes", version: "1" } },
      exception: { values: [{ type: "TypeError", stacktrace: { frames: [{ function: "send", lineno: 3 }] } }] },
      // The bundle's debug id, by which our GlitchTip finds the source map uploaded for it.
      debug_meta: { images: [{ type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: DEBUG_ID }] },
      type: undefined,
    });
    expect(JSON.stringify(out)).not.toMatch(/hello|Sam|someone|secret|Pixel|dev-me/);
  });

  it("tags every event as the app's, those the SDK's own handlers catch without tags included", () => {
    const uncaught = { level: "error", exception: { values: [{ type: "TypeError", mechanism: { type: "onerror", handled: false } }] } };
    expect(scrubbed(uncaught)).toEqual({
      level: "error",
      tags: { component: "app" },
      exception: { values: [{ type: "TypeError", mechanism: { type: "onerror", handled: false } }] },
      type: undefined,
    });
    expect(scrubbed({ tags: { component: "edge", site: "app.render" } }).tags).toEqual({ component: "app", site: "app.render" });
  });

  it("keeps an event the page reports for the desktop app's native side as the native side's", () => {
    expect(scrubbed({ tags: { component: "desktop-native", site: "desktop.panic", error_code: "hands", platform: "macos" } }).tags).toEqual({
      component: "desktop-native",
      site: "desktop.panic",
      error_code: "hands",
      platform: "macos",
    });
  });
});

describe("reportingConfig", () => {
  const config = reportingConfig({ dsn: DSN, env: "staging", release: "abc1234" });

  it("carries where events go and what they name, and nothing of a device or a person", () => {
    expect(config).toEqual({ dsn: DSN, environment: "staging", release: "abc1234" });
  });

  it("names the desktop app's page's release as its own reports do, so the scrubber keeps it", () => {
    const desktop = reportingConfig({ dsn: DSN, env: "staging", release: "desktop@0.0.0-staging.57" });
    expect(desktop.release).toBe("desktop-0.0.0-staging.57");
    // As the page's build named it, the release was refused whole and the event left without one.
    expect(scrubbed({ release: "desktop@0.0.0-staging.57" })).not.toHaveProperty("release");
    expect(reportingConfig({ dsn: DSN, env: "staging", release: "" })).not.toHaveProperty("release");
  });

  it("scrubs every event through beforeSend, which is the one scrubber", () => {
    expect(beforeSend({ type: undefined, message: "the person's words", exception: { values: [{ type: "Error", value: "words" }] } })).toEqual({
      tags: { component: "app" },
      exception: { values: [{ type: "Error" }] },
      type: undefined,
    });
  });
});
