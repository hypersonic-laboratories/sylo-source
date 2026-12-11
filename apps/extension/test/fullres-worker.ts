// The service worker of the full-resolution test (fullres-e2e.mjs): the extension's real DebuggerCdp, in a real Chrome, with nothing in front of it, so
// the test can drive tabs through it as the box's driver does and read what Chrome did. Built by the test, never shipped.

const seen: { name: string; detail: unknown; at: number }[] = [];
Object.assign(globalThis, { seen });
const note = (name: string, detail: unknown): void => void seen.push({ name, detail, at: Date.now() });
chrome.tabs.onActivated.addListener((active) => note("tab.activated", active));
chrome.windows.onFocusChanged.addListener((id) => note("window.focus", id));
const created = chrome.windows as unknown as { onCreated?: { addListener(l: (w: { id?: number }) => void): void } };
created.onCreated?.addListener((window) => note("window.created", window.id));
// Every call that asks for a tab to be activated or a window to be focused, wherever it comes from. Chrome's API objects are not writable by assignment, so
// the wrapped function is put in with defineProperty; if even that is refused the test says so instead of counting only Chrome's own events.
const wrap = (api: object, name: string, loud: (properties: Record<string, unknown> | undefined) => string | undefined): void => {
  const target = api as Record<string, (...args: unknown[]) => unknown>;
  const original = target[name]?.bind(api);
  if (original === undefined) {
    return;
  }
  try {
    Object.defineProperty(api, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        const what = loud(args[1] as Record<string, unknown> | undefined);
        if (what !== undefined) {
          note(what, { args, stack: String(new Error().stack).split("\n").slice(2, 6).join(" | ") });
        }
        return original(...args);
      },
    });
  } catch (error) {
    Object.assign(globalThis, { wrapError: `${name}: ${String(error)}` });
  }
};
// The test's own way to bring a tab to the front (to look at it), which is not the extension's and is not counted as it.
const rawUpdate = chrome.tabs.update.bind(chrome.tabs);
Object.assign(globalThis, { frontTab: (tabId: number) => rawUpdate(tabId, { active: true }) });
wrap(chrome.tabs, "update", (properties) => (properties?.active === true ? "call.tabs.update.active" : undefined));
wrap(chrome.windows, "update", (properties) => (properties?.focused === true ? "call.windows.update.focus" : undefined));

// Loaded after the loggers are up, and any failure to load it is left where the test can read it, instead of the worker simply not being there.
import("../src/debugger-cdp.ts").then(
  async ({ DebuggerCdp }) => {
    const { DEFAULT_SETTINGS } = await import("../src/remote-config.ts");
    // How long the debugger stays on an idle tab is the test's to change while it runs: long while it looks at a page, short while it waits for the bar to go.
    Object.assign(globalThis, { idleMs: 1500 });
    const cdp = new DebuggerCdp({
      log: () => undefined,
      settings: () => ({ ...DEFAULT_SETTINGS, debugger: { ...DEFAULT_SETTINGS.debugger, idleDetachMs: (globalThis as unknown as { idleMs: number }).idleMs } }),
      loopbackHosts: new Set(["shop.example.com", "news.example.net", "docs.example.org"]),
    });
    Object.assign(globalThis, { cdp });
  },
  (error: unknown) => Object.assign(globalThis, { bootError: error instanceof Error ? String(error.stack) : String(error) }),
);
