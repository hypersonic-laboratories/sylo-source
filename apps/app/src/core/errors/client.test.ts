// The sender's guard: one error the app reports reaches our error tracker as one envelope, holding only the allowlisted fields, with the debug
// id its source map was uploaded under and none of what the error was about. The backend itself is stood in for: the request is the assertion.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const DSN = "https://testkey@errors.sylo.im/7";
const DEBUG_ID = "8b095663-6074-48b9-98c7-355a231aa3c3";
const CANARY = "canary-0c4e7a91-app";
const ENVELOPE_URL = "https://errors.sylo.im/api/7/envelope/?sentry_key=testkey&sentry_version=7&sentry_client=sylo-app";

interface Sent {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

const sent = vi.hoisted(() => ({ requests: [] as Sent[], failing: false }));

/** React Native's global handler slot: what the client installed, and what the handler in place before it still receives. */
const handlers = vi.hoisted(() => ({
  installed: undefined as ((error: unknown, isFatal?: boolean) => void) | undefined,
  previous: [] as (readonly [unknown, boolean | undefined])[],
}));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

const { reportError, startErrorReporting } = await import("./reporting.ts");

const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.requests.push({ url, init });
    if (sent.failing) {
      throw new TypeError("the network is not there");
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  // What the build's debug-id plugin puts in every exported bundle (metro.config.js, scripts/sourcemaps.mts).
  Reflect.set(globalThis, "_sentryDebugIds", { "Error\n    at __debugid__ (app:///index.android.bundle:1:2)": DEBUG_ID });
  Reflect.set(globalThis, "ErrorUtils", {
    getGlobalHandler: () => (error: unknown, isFatal?: boolean) => {
      handlers.previous.push([error, isFatal]);
    },
    setGlobalHandler: (handler: (error: unknown, isFatal?: boolean) => void) => {
      handlers.installed = handler;
    },
  });
  expect(startErrorReporting(DSN, "staging", "abc1234")).toBe("on");
});

afterAll(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis, "_sentryDebugIds");
  Reflect.deleteProperty(globalThis, "ErrorUtils");
});

beforeEach(() => {
  sent.requests.length = 0;
  sent.failing = false;
  handlers.previous.length = 0;
});

/** The envelope's three documents: the header, the event item's, and the event. */
function envelope(index = 0): { header: Record<string, unknown>; item: Record<string, unknown>; event: Record<string, unknown> } {
  const request = sent.requests[index];
  expect(request).toBeDefined();
  const body = String(request?.init?.body);
  const [header = "", item = "", event = ""] = body.split("\n");
  return { header: JSON.parse(header), item: JSON.parse(item), event: JSON.parse(event) };
}

describe("captureException", () => {
  it("posts one envelope to the DSN's project address, holding the event's allowlisted fields and nothing of its message", () => {
    function failing(): Error {
      return new TypeError(`could not open ${CANARY}`);
    }
    reportError(failing(), "device.open", { httpStatus: 400 });

    expect(sent.requests).toHaveLength(1);
    const request = sent.requests[0];
    expect(request?.url).toBe(ENVELOPE_URL);
    expect(request?.init?.method).toBe("POST");
    expect(new Headers(request?.init?.headers).get("Content-Type")).toBe("application/x-sentry-envelope");

    const { header, item, event } = envelope();
    expect(header).toMatchObject({ dsn: DSN, event_id: event.event_id });
    expect(String(header.event_id)).toMatch(/^[0-9a-f]{32}$/);
    expect(item).toMatchObject({ type: "event", content_type: "application/x-sentry-envelope", length: expect.any(Number) });

    // Exactly the allowlist: a field no person's words fit in. Anything else added here is a leak the scrubber no longer covers.
    expect(event).toEqual({
      event_id: event.event_id,
      timestamp: expect.any(Number),
      level: "error",
      platform: "javascript",
      release: "abc1234",
      environment: "staging",
      sdk: { name: "sylo.app" },
      tags: { component: "app", site: "device.open", platform: "android", http_status: 400 },
      exception: {
        values: [
          {
            type: "TypeError",
            mechanism: { type: "generic", handled: true },
            stacktrace: { frames: expect.any(Array) },
          },
        ],
      },
      debug_meta: { images: [{ type: "sourcemap", code_file: "app:///index.android.bundle", debug_id: DEBUG_ID }] },
    });
    const frames = (event.exception as { values: { stacktrace: { frames: { filename?: string }[] } }[] }).values[0]?.stacktrace.frames ?? [];
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((frame) => frame.filename === "app:///index.android.bundle")).toBe(true);
    expect(String(request?.init?.body)).not.toContain(CANARY);
    expect(String(request?.init?.body)).not.toMatch(/"message"|"value"|"breadcrumbs"|"user"/);
  });

  it("keeps only the allowlisted tags, and the component every event carries", () => {
    reportError(new Error(), "device.move", {});
    const { event } = envelope();
    expect(event.tags).toEqual({ component: "app", site: "device.move", platform: "android" });
  });

  it("sends nothing when reporting is off or refused", () => {
    expect(startErrorReporting(undefined, "staging", "abc1234")).toBe("off");
    reportError(new Error(), "device.move");
    expect(sent.requests).toHaveLength(0);
    expect(startErrorReporting(DSN, "staging", "abc1234")).toBe("on");
  });

  it("never throws when the send itself fails, so a report cannot end the work that made it", () => {
    sent.failing = true;
    expect(() => reportError(new Error(), "device.move")).not.toThrow();
    expect(sent.requests).toHaveLength(1);
  });
});

describe("what nothing caught", () => {
  it("sends a fatal uncaught error as fatal and unhandled, so the tracker's crash rate and unhandled count survive", () => {
    const error = new TypeError(`crashed ${CANARY}`);
    handlers.installed?.(error, true);

    expect(sent.requests).toHaveLength(1);
    const { event } = envelope();
    expect(event.level).toBe("fatal");
    expect(event.tags).toEqual({ component: "app", site: "app.unhandled", platform: "android" });
    const values = (event.exception as { values: { mechanism: unknown }[] }).values;
    expect(values.at(-1)?.mechanism).toEqual({ type: "onerror", handled: false });
    expect(String(sent.requests[0]?.init?.body)).not.toContain(CANARY);
    // The handler the app put in place first still sees the crash, and whether it was fatal.
    expect(handlers.previous).toEqual([[error, true]]);
  });

  it("keeps the platform's non-fatal uncaught error an ordinary handled one, as the SDK did", () => {
    handlers.installed?.(new TypeError("uncaught but not fatal"), false);

    const { event } = envelope();
    expect(event.level).toBe("error");
    const values = (event.exception as { values: { mechanism: unknown }[] }).values;
    expect(values.at(-1)?.mechanism).toEqual({ type: "generic", handled: true });
  });
});
