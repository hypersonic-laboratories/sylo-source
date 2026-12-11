import { API } from "@sylo/bundle/api";
import { describe, expect, it } from "vitest";

import { APP_HOST, APP_HOST_HEADER_POLICY, appFrameDocument, appHostDocument, RELAY_MAX_CHARS } from "./document";
import { APP_ALLOW, APP_CSP, APP_SANDBOX, HOST_CSP } from "./policy";

// the app's tests have no Node types: the one module this needs, typed here
const vm = (Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule("node:vm") as {
  createContext(sandbox: object): object;
  runInContext(code: string, context: object): unknown;
};

describe("the app's documents", () => {
  it("begins the app's own document with the policy, before our object and before any byte of the bundle", () => {
    const doc = appFrameDocument("<script>fetch('https://example.com')</script>");
    expect(doc.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${APP_CSP}">`)).toBe(true);
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf('window, "sylo"'));
    expect(doc.indexOf('window, "sylo"')).toBeLessThan(doc.indexOf("fetch('https://example.com')"));
    expect(doc.endsWith("fetch('https://example.com')</script>")).toBe(true);
  });

  it("allows no network, frames, forms or file loads in the app's policy", () => {
    expect(APP_CSP).toContain("connect-src 'none'");
    expect(APP_CSP).toContain("frame-src 'none'");
    expect(APP_CSP).toContain("form-action 'none'");
    expect(APP_CSP).toContain("default-src 'none'");
    expect(APP_CSP).not.toMatch(/https?:|file:|\*/u);
  });

  it("holds the app in a sandboxed frame with no same-origin flag, under a host policy that refuses frame loads", () => {
    const doc = appHostDocument("<p>hi</p>", 'Bucket "list"');
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${HOST_CSP}">`);
    expect(HOST_CSP).toContain("frame-src 'none'");
    expect(doc).toContain(`sandbox="${APP_SANDBOX}"`);
    expect(APP_SANDBOX).toBe("allow-scripts allow-forms");
    expect(doc).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-modals|allow-downloads/u);
    expect(doc).toContain('title="Bucket &quot;list&quot;"');
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<iframe"));
  });

  it("refuses every browser permission to the app's frame by name", () => {
    const doc = appHostDocument("<p>hi</p>", "x");
    expect(doc).toContain(`allow="${APP_ALLOW}"`);
    for (const feature of ["camera", "microphone", "geolocation", "clipboard-read", "payment", "usb"]) expect(APP_ALLOW).toContain(`${feature} 'none'`);
    expect(APP_ALLOW).not.toMatch(/\*|self|https?:/u);
  });

  it("cannot be broken out of by a bundle that contains quotes or a closing tag", () => {
    const doc = appHostDocument('"><script>alert(1)</script><iframe srcdoc="', "x");
    const attribute = doc.slice(doc.indexOf('srcdoc="') + 8, doc.indexOf('"></iframe>'));
    expect(attribute).not.toContain('"');
    expect(attribute).toContain("&quot;><script>alert(1)");
  });

  it("cannot be broken out of by a bundle that contains an entity or begins with a byte-order mark", () => {
    const doc = appHostDocument("﻿&quot;&amp;quot;", "x");
    const attribute = doc.slice(doc.indexOf('srcdoc="') + 8, doc.indexOf('"></iframe>'));
    expect(attribute).toContain("&amp;quot;&amp;amp;quot;");
    expect(attribute).not.toContain("﻿");
  });

  it("gives the relay the same size limit the bridge reads", () => {
    expect(appHostDocument("", "x")).toContain(`var max = ${RELAY_MAX_CHARS};`);
  });

  it("reaches every method of the app API table by name, so a method added to the table has a convenience", () => {
    const frame = appFrameDocument("");
    for (const { method } of API) expect(frame, method).toContain(`"${method}"`);
  });
});

describe("the web's host page", () => {
  it("is the outer document with the app's frame empty, which takes the app once from the page that framed it", () => {
    expect(APP_HOST).toContain(`<meta http-equiv="Content-Security-Policy" content="${HOST_CSP}">`);
    expect(APP_HOST).toContain(`<iframe id="app" title="App" sandbox="${APP_SANDBOX}"`);
    expect(APP_HOST).not.toContain("srcdoc=");
    expect(APP_HOST).toContain("event.source !== parent");
    expect(APP_HOST).toContain("removeEventListener");
    expect(APP_HOST).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/u);
  });

  it("does not pass the message that carries the app on to the app", () => {
    expect(APP_HOST).toContain('typeof event.data.syloApp === "string"');
  });

  it("is sandboxed by its header, with inline script allowed and nothing from the network", () => {
    expect(APP_HOST_HEADER_POLICY.startsWith("sandbox allow-scripts allow-forms; ")).toBe(true);
    expect(APP_HOST_HEADER_POLICY).toContain("script-src 'unsafe-inline'");
    expect(APP_HOST_HEADER_POLICY).toContain("frame-ancestors 'self'");
    expect(APP_HOST_HEADER_POLICY).toContain("connect-src 'none'");
  });
});

/** The shim's script run in a bare context: what the app's window does with a failure, a refused primitive and silence, read from what it posts to its parent. */
function runShim() {
  const posted: { id: string; method: string; args: { kind: string; message?: string } }[] = [];
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const timers: (() => void)[] = [];
  const window: Record<string, unknown> = {};
  Object.assign(window, {
    parent: { postMessage: (data: (typeof posted)[number]) => posted.push(data) },
    crypto: { getRandomValues: (a: Uint8Array) => a },
    addEventListener: (name: string, fn: (event: unknown) => void) => (listeners[name] ??= []).push(fn),
    document: { observe: 1 },
    navigator: {},
    Element: { prototype: {} },
    MutationObserver: class {
      observe() {}
    },
    setTimeout: (fn: () => void) => timers.push(fn),
    Object,
    Error,
    Array,
    Promise,
  });
  window.window = window;
  const script = /<script>([\s\S]*?)<\/script>/u.exec(appFrameDocument(""))?.[1] ?? "";
  const context = vm.createContext({
    ...window,
    window,
    parent: window.parent,
    addEventListener: window.addEventListener,
    crypto: window.crypto,
    setTimeout: window.setTimeout,
  });
  vm.runInContext(script.replace(/\bwindow\b/gu, "globalThis"), context);
  return { posted, listeners, timers, context };
}

describe("the app's frame tells every way the view dies", () => {
  it("reports a thrown error and an unhandled rejection to the host as view.report with a kind", () => {
    const { posted, listeners } = runShim();
    listeners.error?.[0]?.({ message: "x is not a function" });
    listeners.unhandledrejection?.[0]?.({ reason: new Error("nope") });
    expect(posted.map((each) => [each.method, each.args.kind, each.args.message])).toEqual([
      ["view.report", "exception", "x is not a function"],
      ["view.report", "rejection", "nope"],
    ]);
  });

  it("answers prompt, alert, confirm, window.open and geolocation with a named error instead of silence", () => {
    const { posted, context } = runShim();
    const ran = (code: string) => vm.runInContext(`try { ${code}; "none" } catch (e) { e.message }`, context) as string;
    expect(ran("prompt('city?')")).toBe("prompt() is not available in an app: use a text box");
    expect(ran("alert('x')")).toContain("alert() is not available in an app");
    expect(ran("confirm('x')")).toContain("confirm() is not available in an app");
    expect(ran("open('https://example.com')")).toContain("open() is not available in an app");
    expect(ran("navigator.geolocation.getCurrentPosition(function () {})")).toContain("geolocation is not available in an app");
    expect(posted.filter((each) => each.args.kind === "blocked").length).toBeGreaterThanOrEqual(4);
  });

  it("calls the error callback of getCurrentPosition at once with code 1", () => {
    const { timers, context } = runShim();
    vm.runInContext("var got; navigator.geolocation.getCurrentPosition(function () {}, function (e) { got = e.code; })", context);
    timers.forEach((fn) => fn());
    expect(vm.runInContext("got", context)).toBe(1);
  });

  it("tells the host once, after 10 s, that a view made no call", () => {
    const { posted, timers } = runShim();
    timers.forEach((fn) => fn());
    expect(posted.map((each) => each.args.kind)).toEqual(["stalled"]);
  });

  it("does not report a stall for a view that made a call", () => {
    const { posted, timers, context } = runShim();
    vm.runInContext("sylo.kv.get('a')", context);
    timers.forEach((fn) => fn());
    expect(posted.filter((each) => each.args?.kind === "stalled")).toEqual([]);
  });
});
