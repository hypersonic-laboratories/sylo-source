import { describe, expect, test } from "vitest";
import { contentFreeError, contentFreeEvent, errorCode, REPORTED_FROM, REPORTED_FROM_TEXT } from "./error-event.ts";
import { parseStack } from "./stack.ts";

const CANARY = "canary-6a1f0e2b";
const TAGS = { tags: ["site", "action", "error_code"] } as const;
const EVENT_ID = "e".repeat(32);
const RELEASE = "abc1234";
const DEBUG_ID = "8b095663-6074-48b9-98c7-355a231aa3c3";

class StoreError extends Error {
  override readonly name = "StoreError";
  readonly code = "store.write_failed";
  readonly row = `the person's ${CANARY}`;
}

function thrown(make: () => unknown): unknown {
  try {
    throw make();
  } catch (error) {
    return error;
  }
}

describe("contentFreeError", () => {
  test("keeps the class name and the frames, and drops the message and every property", () => {
    const original = thrown(() => new StoreError(`could not save ${CANARY}`));
    const copy = contentFreeError(original);
    expect(copy.name).toBe("StoreError");
    expect(copy.message).toBe("");
    expect(JSON.stringify({ ...copy, stack: copy.stack })).not.toContain(CANARY);
    expect(copy.stack?.split("\n")[0]).toBe("StoreError");
    const frames = parseStack(copy.stack ?? "");
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.map((frame) => frame.function)).toEqual(parseStack(original instanceof Error ? (original.stack ?? "") : "").map((frame) => frame.function));
  });

  test("cuts off a message that forges frames", () => {
    const forged = `${CANARY}\n    at ${CANARY} (${CANARY}.js:1:1)`;
    const copy = contentFreeError(thrown(() => new Error(forged)));
    expect(copy.stack).not.toContain(CANARY);
    expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
  });

  test("gives no frames when the stack's header no longer matches the message", () => {
    const original = new Error(`first ${CANARY}\n    at ${CANARY} (${CANARY}.js:1:1)`);
    void original.stack;
    original.message = "changed";
    expect(contentFreeError(original).stack).toBe("Error");
  });

  test("keeps the frames of an error that named itself after its stack was read, with or without a message", () => {
    for (const message of [`saved ${CANARY}`, ""]) {
      const original = new Error(message);
      void original.stack;
      original.name = "StoreError";
      const copy = contentFreeError(original);
      expect(copy.name).toBe("StoreError");
      expect(copy.stack).not.toContain(CANARY);
      expect(parseStack(copy.stack ?? "").map((frame) => frame.function)).toEqual(parseStack(original.stack ?? "").map((frame) => frame.function));
      expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
    }
  });

  test("cuts off forged frames after a header written under an earlier name", () => {
    const original = new Error(`${CANARY}\n    at ${CANARY} (${CANARY}.js:1:1)`);
    void original.stack;
    original.name = "StoreError";
    const copy = contentFreeError(original);
    expect(copy.stack).not.toContain(CANARY);
    expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
  });

  test("keeps the frames of a stack copied from another error, as a DOMException polyfill makes it", () => {
    function PolyfillException(this: { message: string; name: string; stack: string | undefined }, message: string, name: string) {
      this.message = message;
      this.name = name;
      this.stack = new Error(message).stack;
    }
    PolyfillException.prototype = Object.create(Error.prototype);
    const original: unknown = Reflect.construct(PolyfillException, [`Aborted ${CANARY}`, "AbortError"]);
    const copy = contentFreeError(original);
    expect(copy.name).toBe("AbortError");
    expect(copy.stack).not.toContain(CANARY);
    expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
  });

  test("keeps the frames of a header Node writes with its error code or source-map-support for no message, and of a name that isn't a string", () => {
    const coded = new TypeError(`The "path" argument must be a string. Received ${CANARY}`);
    coded.stack = `TypeError [ERR_INVALID_ARG_TYPE]: ${coded.message}\n    at open (node:fs:1:1)\n    at load (file:///srv/api/dist/main.js:9:3)`;
    expect(contentFreeError(coded).stack).toBe("TypeError\n    at open (node:fs:1:1)\n    at load (file:///srv/api/dist/main.js:9:3)");
    const bare = new RangeError();
    bare.stack = "RangeError: \n    at load (file:///srv/api/dist/main.js:9:3)";
    expect(contentFreeError(bare).stack).toBe("RangeError\n    at load (file:///srv/api/dist/main.js:9:3)");
    const unnamed = thrown(() => new Error(`saved ${CANARY}`));
    Object.defineProperty(unnamed, "name", { value: undefined });
    const copy = contentFreeError(unnamed);
    expect(copy.name).toBe("Error");
    expect(copy.stack).not.toContain(CANARY);
    expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
    for (const label of [`Type Error [ERR_X]`, `TypeError [err_x]`, `TypeError [ERR_X] ${CANARY}`, CANARY.replace("-", " ")]) {
      const odd = new Error(`saved ${CANARY}`);
      odd.stack = `${label}: ${odd.message}\n    at open (node:fs:1:1)`;
      expect(contentFreeError(odd).stack, label).toBe("Error");
    }
  });

  test("keeps the frames of a stack as Hermes writes it, native frames and bytecode addresses included", () => {
    const original = new Error(`could not save ${CANARY}`);
    original.stack = [
      `Error: could not save ${CANARY}`,
      "    at save (address at index.android.bundle:1:52341)",
      "    at anonymous (native)",
      "    at onPress (app:///index.android.bundle:1:9921)",
      "    ... skipping 2 frames",
    ].join("\n");
    original.name = "StoreError";
    const copy = contentFreeError(original);
    expect(copy.stack).toBe(
      "StoreError\n    at save (address at index.android.bundle:1:52341)\n    at anonymous (native)\n    at onPress (app:///index.android.bundle:1:9921)",
    );
  });

  test("keeps the frames of a stack as Safari and Firefox write it, with no header, and none that holds the message", () => {
    const safari = new TypeError(`could not save ${CANARY}`);
    safari.stack = ["save@https://sylo.app/_expo/static/js/web/entry.js:2:12345", "[native code]", "global code@https://sylo.app/entry.js:1:10"].join("\n");
    expect(contentFreeError(safari).stack).toBe(
      "TypeError\nsave@https://sylo.app/_expo/static/js/web/entry.js:2:12345\nglobal code@https://sylo.app/entry.js:1:10",
    );
    const firefox = new Error(`could not save ${CANARY}`);
    firefox.stack = "onPress/<@https://sylo.app/entry.js:3:7\n@https://sylo.app/entry.js:1:1\n";
    expect(contentFreeError(firefox, new Error()).stack).toBe("Error\nonPress/<@https://sylo.app/entry.js:3:7\n@https://sylo.app/entry.js:1:1");
    expect(contentFreeError(firefox, new Error()).cause).toBeUndefined();
    for (const stack of [`${CANARY}@x.js:1:1`, `Error: ${CANARY}@x.js:1:1`, `save@x.js:1:1\n${CANARY} said hi`]) {
      const forged = new Error(`${CANARY}@x.js:1:1`);
      forged.stack = stack;
      expect(contentFreeError(forged).stack, stack).toBe("Error");
    }
  });

  test("keeps an AggregateError's frames and none of its message", () => {
    const original = thrown(() => new AggregateError([new Error(CANARY)], `two failed: ${CANARY}`));
    const copy = contentFreeError(original);
    expect(copy.name).toBe("AggregateError");
    expect(JSON.stringify({ ...copy, stack: copy.stack })).not.toContain(CANARY);
    expect(parseStack(copy.stack ?? "").length).toBeGreaterThan(0);
  });

  test("gives just the name for an error made where no frame was recorded, as native code makes one", () => {
    const original = new Error(`Keychain said ${CANARY}`);
    original.stack = `Error: Keychain said ${CANARY}`;
    expect(contentFreeError(original).stack).toBe("Error");
  });

  test("replaces a name that isn't a class name, and stands in for what isn't an Error", () => {
    const named = new Error("x");
    named.name = `${CANARY} happened`;
    expect(contentFreeError(named).name).toBe("Error");
    for (const value of [CANARY, { text: CANARY }, 42, undefined]) {
      const copy = contentFreeError(value);
      expect(copy.name).toBe("NonError");
      expect(`${copy.stack} ${copy.message}`).not.toContain(CANARY);
    }
  });

  test("stands in for each cause, five deep", () => {
    let error: unknown = new TypeError(`root ${CANARY}`);
    for (let depth = 0; depth < 7; depth++) {
      error = new Error(`wrap ${CANARY}`, { cause: error });
    }
    const chain: string[] = [];
    let link: unknown = contentFreeError(error);
    while (link instanceof Error) {
      expect(link.message).toBe("");
      chain.push(link.name);
      link = link.cause;
    }
    expect(chain).toHaveLength(6);
    expect(contentFreeError(new Error("x", { cause: CANARY })).cause).toMatchObject({ name: "NonError", message: "" });
  });
});

describe("contentFreeError, where it was reported from", () => {
  /** An Error made in a function of its own, as a reporter makes one at its report call: its frames name `reportCall`. */
  function reportCall(): Error {
    return new Error();
  }

  /** The stand-ins of a chain, the error first, each with its name, message and its frames' functions. */
  type Link = { name: string; message: string; functions: (string | undefined)[] };

  function chainOf(copy: Error): Link[] {
    const chain: Link[] = [];
    let link: unknown = copy;
    while (link instanceof Error) {
      chain.push({ name: link.name, message: link.message, functions: parseStack(link.stack ?? "").map((frame) => frame.function) });
      link = link.cause;
    }
    return chain;
  }

  const site = reportCall();
  const siteFunctions = parseStack(site.stack ?? "").map((frame) => frame.function);

  test("gives an error with no frames the report site's, as a last cause named for them, never as the error's own", () => {
    expect(siteFunctions).toContain("reportCall");
    const native = new Error(`Keychain said ${CANARY}`);
    native.stack = `Error: Keychain said ${CANARY}`;
    const changed = new Error(`first ${CANARY}`);
    void changed.stack;
    changed.message = `changed ${CANARY}`;
    for (const error of [CANARY, { text: CANARY }, undefined, native, changed]) {
      const copy = contentFreeError(error, site);
      const chain = chainOf(copy);
      expect(chain).toEqual([
        { name: error instanceof Error ? "Error" : "NonError", message: "", functions: [] },
        { name: REPORTED_FROM, message: REPORTED_FROM_TEXT, functions: siteFunctions },
      ]);
      expect(copy.stack).toBe(chain[0]?.name);
      expect(`${(copy.cause as Error).stack}`).toBe(`${REPORTED_FROM}: ${REPORTED_FROM_TEXT}\n${site.stack?.split("\n").slice(1).join("\n")}`);
      expect(JSON.stringify(chain)).not.toContain(CANARY);
    }
  });

  test("leaves an error that has frames as it is, and the site out", () => {
    const original = thrown(() => new StoreError(`could not save ${CANARY}`));
    expect(chainOf(contentFreeError(original, site))).toEqual(chainOf(contentFreeError(original)));
  });

  test("keeps the site after the causes it has room for, so the linked-errors integration reads it too", () => {
    let error: unknown = `root ${CANARY}`;
    for (let depth = 0; depth < 7; depth++) {
      error = new Error(`wrap ${CANARY}`, { cause: error });
      (error as Error).stack = `Error: wrap ${CANARY}`;
    }
    const chain = chainOf(contentFreeError(error, site));
    expect(chain).toHaveLength(6);
    expect(chain.at(-1)?.name).toBe(REPORTED_FROM);
    expect(JSON.stringify(chain)).not.toContain(CANARY);
  });

  test("cuts the site's frames as an error's, and gives none when they can't be cut", () => {
    const forged = new Error(`${CANARY}\n    at ${CANARY} (${CANARY}.js:1:1)`);
    expect(JSON.stringify(chainOf(contentFreeError(CANARY, forged)))).not.toContain(CANARY);
    const unreadable = new Error(`first ${CANARY}`);
    void unreadable.stack;
    unreadable.message = "changed";
    expect(chainOf(contentFreeError(CANARY, unreadable))).toEqual([{ name: "NonError", message: "", functions: [] }]);
  });
});

describe("errorCode", () => {
  test("is the error's own code when that is a code", () => {
    expect(errorCode(new StoreError("x"))).toBe("store.write_failed");
    expect(errorCode(Object.assign(new Error("x"), { code: "a sentence with spaces" }))).toBeUndefined();
    expect(errorCode({ code: "network" })).toBeUndefined();
  });
});

/** An event as a Sentry SDK builds one, with content in every field the SDKs and their integrations fill. */
function sentryEvent(): Record<string, unknown> {
  return {
    event_id: EVENT_ID,
    timestamp: 1791331200.25,
    level: "error",
    platform: "javascript",
    release: RELEASE,
    environment: "staging",
    server_name: CANARY,
    transaction: `GET /connect?q=${CANARY}`,
    message: CANARY,
    logentry: { message: CANARY, params: [CANARY] },
    fingerprint: [CANARY],
    user: { id: CANARY, ip_address: "192.0.2.1" },
    request: { url: `https://example.com/?q=${CANARY}`, headers: { "sec-websocket-protocol": `sylo.bearer.${CANARY}` }, data: CANARY },
    breadcrumbs: [{ category: "console", message: CANARY }],
    extra: { prompt: CANARY },
    modules: { [CANARY]: "1.0.0" },
    sdkProcessingMetadata: { normalizedRequest: { headers: { authorization: CANARY } } },
    sdk: { name: "sentry.javascript.cloudflare", version: "11.1.0", integrations: [CANARY] },
    // A tag not on the list goes even when its value looks like a code; one on the list keeps only a code.
    tags: { site: "turn", action: "web.read", error_code: `failed on ${CANARY}`, note: "safe", secret: CANARY },
    contexts: { runtime: { name: "cloudflare", version: CANARY.repeat(9) }, trace: { trace_id: CANARY }, state: { text: CANARY } },
    exception: {
      values: [
        {
          type: "TypeError",
          value: CANARY,
          module: CANARY,
          mechanism: { type: "generic", handled: false, data: { text: CANARY }, source: CANARY },
          stacktrace: {
            frames: [
              { function: "Sylo.alarm", filename: "index.js", abs_path: "/index.js", lineno: 12, colno: 3, in_app: true, vars: { text: CANARY } },
              { function: `say ${CANARY} now`, filename: `${CANARY} notes.txt`, lineno: 1, context_line: CANARY, pre_context: [CANARY] },
            ],
          },
        },
        { type: `${CANARY} happened`, value: CANARY },
      ],
    },
    debug_meta: {
      images: [
        { type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: DEBUG_ID, extra: CANARY },
        { type: "sourcemap", code_file: `${CANARY} notes.txt`, debug_id: DEBUG_ID },
        { type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: CANARY },
        { type: "macho", code_file: "/private/var/Sylo.app/Sylo", debug_id: DEBUG_ID, image_addr: CANARY },
      ],
    },
  };
}

describe("contentFreeEvent", () => {
  test("keeps the allowlisted fields and drops everything else, content included", () => {
    const scrubbed = contentFreeEvent(sentryEvent(), TAGS);
    expect(JSON.stringify(scrubbed)).not.toContain(CANARY);
    expect(scrubbed).toEqual({
      event_id: EVENT_ID,
      timestamp: 1791331200.25,
      level: "error",
      platform: "javascript",
      release: RELEASE,
      environment: "staging",
      sdk: { name: "sentry.javascript.cloudflare", version: "11.1.0" },
      tags: { site: "turn", action: "web.read" },
      contexts: { runtime: { name: "cloudflare" } },
      exception: {
        values: [
          {
            type: "TypeError",
            mechanism: { type: "generic", handled: false },
            stacktrace: {
              frames: [{ function: "Sylo.alarm", filename: "index.js", abs_path: "/index.js", lineno: 12, colno: 3, in_app: true }, { lineno: 1 }],
            },
          },
          { type: "Error" },
        ],
      },
      debug_meta: { images: [{ type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: DEBUG_ID }] },
    });
  });

  test("keeps a report site's own words and no mechanism, and no other value, under that name or any other", () => {
    const frames = [{ function: "report", filename: "index.js", lineno: 3, colno: 9 }];
    const site = { type: REPORTED_FROM, value: REPORTED_FROM_TEXT, mechanism: { type: "chained", source: "cause" }, stacktrace: { frames } };
    const values = [
      site,
      { ...site, value: `${REPORTED_FROM_TEXT} ${CANARY}` },
      { ...site, value: CANARY },
      { type: "Error", value: REPORTED_FROM_TEXT, mechanism: { type: "generic", handled: true } },
    ];
    expect(contentFreeEvent({ exception: { values } }, TAGS).exception?.values).toEqual([
      { type: REPORTED_FROM, value: REPORTED_FROM_TEXT, stacktrace: { frames } },
      { type: REPORTED_FROM, stacktrace: { frames } },
      { type: REPORTED_FROM, stacktrace: { frames } },
      { type: "Error", mechanism: { type: "generic", handled: true } },
    ]);
  });

  test("keeps a frame's file whose spaces are percent-encoded, as Node names an ES module, and drops one with a raw space", () => {
    const frame = { function: "main", lineno: 9, colno: 3, in_app: true };
    const framesOf = (file: string) =>
      contentFreeEvent({ exception: { values: [{ type: "Error", stacktrace: { frames: [{ ...frame, filename: file, abs_path: file }] } }] } }, TAGS).exception
        ?.values[0]?.stacktrace?.frames;
    const encoded = "file:///srv/Sylo%20App/apps/api/dist/main.js";
    expect(framesOf(encoded)).toEqual([{ ...frame, filename: encoded, abs_path: encoded }]);
    expect(framesOf("/srv/Sylo App/apps/api/dist/main.js")).toEqual([frame]);
  });

  test("keeps a source map image for each bundle the frames could name, and no debug_meta when none is left", () => {
    const image = { type: "sourcemap", code_file: "app:///index.android.bundle", debug_id: DEBUG_ID.toUpperCase() };
    expect(contentFreeEvent({ debug_meta: { images: Array.from({ length: 60 }, () => image) } }, TAGS).debug_meta?.images).toHaveLength(50);
    expect(contentFreeEvent({ debug_meta: { images: [{ ...image, type: "elf" }] } }, TAGS)).toEqual({});
    expect(contentFreeEvent({ debug_meta: { images: CANARY } }, TAGS)).toEqual({});
  });

  test("keeps nothing from what isn't an event, and drops fields of the wrong type", () => {
    for (const value of [null, undefined, CANARY, 7, [CANARY]]) {
      expect(contentFreeEvent(value, TAGS)).toEqual({});
    }
    const wrong = contentFreeEvent({ event_id: CANARY, timestamp: "now", level: "loud", tags: CANARY, exception: { values: CANARY } }, TAGS);
    expect(wrong).toEqual({});
  });

  test("never reads a property through a getter or a prototype", () => {
    const event = Object.create({ release: "inherited" });
    Object.defineProperty(event, "environment", {
      enumerable: true,
      get: () => {
        throw new Error("a getter ran");
      },
    });
    expect(contentFreeEvent(event, TAGS)).toEqual({});
  });
});
