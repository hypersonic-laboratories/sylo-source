// The extension's service worker: one outbound WebSocket to your Sylo's edge, which carries the browser box's frames (the browser-box spec)
// for the box's own `Calls`, and the box's ops carried out in Sylo's own tab groups in the person's Chrome. Nothing listens but a port only the
// popup's own page can open, and one message the Sylo web app's own origins send (where.ts): no localhost port, no other page or extension can send it a message.
import { type Environment, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type BrokerLog, Calls } from "../../browser/src/broker/calls.ts";
import { fillerOf } from "../../browser/src/broker/filler-core.ts";
import { DebuggerCdp } from "./debugger-cdp.ts";
import { hostKeyMaker } from "./host-key.ts";
import { chromeStore, ENDED_KEY, isLink, LINK_KEY, type Link, type LinkStore, readStoredLink } from "./link.ts";
import { LinkRunner, startLink } from "./link-run.ts";
import { chromeAsk, computerOf, joinOf, MACHINE_WAIT_MS, machineOf } from "./machine.ts";
import { type OwnAddress, ownAddresses, pairBuild } from "./pair-build.ts";
import { PairHost } from "./pair-host.ts";
import { servePopup } from "./pair-port.ts";
import { PayApprovals } from "./pay-approval.ts";
import { platformName } from "./popup-model.ts";
import { RemoteConfig } from "./remote-config.ts";
import { ExtensionRuntime } from "./runtime.ts";
import { installSelfReload, type SelfReloadChoice } from "./self-reload.ts";
import { installStoreUpdate } from "./store-update.ts";
import { wireViews } from "./view-wire.ts";
import { answerWhere } from "./where.ts";

/** What only a development build's dev-link file carries: test sites served from this computer's loopback. */
interface DevLink extends Link {
  readonly dev?: { readonly loopbackHosts?: readonly string[] };
}

// biome-ignore lint/suspicious/noConsole: the service worker's log is its console, content-free as the broker's (ids, codes, counts).
const log: BrokerLog = (event, fields) => console.info(JSON.stringify({ event, ...fields }));

function randomId(bytes: number): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

let wasm: Promise<WebAssembly.Module> | undefined;
function loadWasm(): Promise<WebAssembly.Module> {
  wasm ??= fetch(chrome.runtime.getURL("sylo_crypto.wasm")).then(async (response) => WebAssembly.compile(await response.arrayBuffer()));
  return wasm;
}

async function loadFiller() {
  return fillerOf(SyloCrypto.instantiate(await loadWasm(), { environment: "production" }));
}

/** The core for this build's environment: the pairing's handshake and the proof on each connection are made in it. */
async function pairingCore(environment: Environment) {
  return SyloCrypto.instantiate(await loadWasm(), { environment });
}

// A development build carries a link of its own, for a local stack's test account; a release build carries none.
async function readDevLink(): Promise<DevLink | undefined> {
  const dev = await fetch(chrome.runtime.getURL("dev-link.json"))
    .then((answer) => (answer.ok ? (answer.json() as Promise<unknown>) : undefined))
    .catch(() => undefined);
  return isLink(dev) ? (dev as DevLink) : undefined;
}

// `build.mjs --self-reload` writes this in, and every other build has `undefined` here, so the call below compiles to `undefined` and the code behind it (the alarm, the build file) is left out of the bundle.
declare const __SYLO_SELF_RELOAD__: SelfReloadChoice | undefined;

// Build-written: the web app origins that may ask which computer this is.
declare const __SYLO_APP_ORIGINS__: readonly string[] | undefined;
// Build-written: the app and key page origins Sylo's own tabs refuse (app-origins.ts `refusedOrigins`). The guard refuses production's and staging's without them.
declare const __SYLO_REFUSED_ORIGINS__: readonly string[] | undefined;

// The popup's port is listened on in the worker's first turn, as Chrome wakes a stopped worker only for listeners registered then.
const build = pairBuild();
// The only edges a kept link may name, read once: the build's, and a development build's link file's.
let ownRead: Promise<readonly OwnAddress[]> | undefined;
const ownOf = (): Promise<readonly OwnAddress[]> => {
  ownRead ??= readDevLink().then((dev) => ownAddresses(build.endpoints, dev));
  return ownRead;
};
// Set only once `settle` has forgotten another build's link: until then a wake, a pairing that ends or a press in the popup starts nothing of the runner's.
let runner: LinkRunner | undefined;
const pair = new PairHost({
  build,
  own: ownOf,
  store: chromeStore(),
  session: chrome.storage.session as unknown as LinkStore,
  crypto: () => pairingCore(build.endpoints.env),
  linked: () => runner?.connect(),
  computer: () => computerOf(),
  platform: async () => platformName((await chrome.runtime.getPlatformInfo()).os),
  join: (code) => joinOf(code, chromeAsk, MACHINE_WAIT_MS, build.endpoints.env),
});
// The web app asks which computer this is (where.ts); listened on in the first turn so a stopped worker wakes for it. Only the build's app origins are answered.
chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  void answerWhere(message, sender.origin, {
    origins: typeof __SYLO_APP_ORIGINS__ === "undefined" ? [] : __SYLO_APP_ORIGINS__,
    store: chromeStore(),
    own: ownOf,
    ask: chromeAsk,
  }).then((answer) => {
    log("box.chrome", { where: answer !== undefined, machine: answer?.machine !== undefined });
    respond(answer);
  });
  return true;
});
servePopup(
  pair,
  () => void runner?.disconnect(),
  () => void runner?.undo(),
);

// Nothing here asks the person to start anything. A fresh install finds the Sylo app on this computer (which then asks the person to approve there);
// with none, it opens the popup's page in a tab, which shows the QR to approve from a phone. The badge says a Chrome that is not connected yet.
const WELCOME_WAIT_MS = 6000;
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== "install") {
    return;
  }
  void (async () => {
    await pair.auto();
    await new Promise((resolve) => setTimeout(resolve, WELCOME_WAIT_MS));
    const state = pair.state();
    if (state.phase === "idle" || (state.phase === "pairing" && state.app !== true)) {
      await chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
    }
  })();
});
// A stopped worker is started again only by an event it listens for, and the listeners are registered here, in its first turn. A browser that started, a
// window the person focused and a tab they opened are the times Chrome is in use: each one starts the worker if it was stopped, and the link is made again
// if it is down (`ensure`), so the link survives a restart, a sleep or a stopped worker with no one opening the popup.
// A copy from the Chrome Web Store asks Chrome for a newer version now rather than at its own check, and takes it when Sylo is not working in a tab (store-update.ts).
const storeUpdate = installStoreUpdate({ log });
const wake = (): void => {
  void runner?.ensure();
  storeUpdate?.ask("wake");
};
chrome.runtime.onStartup.addListener(wake);
chrome.windows.onFocusChanged.addListener(wake);
chrome.tabs.onCreated.addListener(wake);
void chrome.action.setBadgeBackgroundColor({ color: "#2F7EC0" });
const showBadge = (): void => void chrome.action.setBadgeText({ text: pair.state().phase === "paired" ? "" : "!" });
pair.subscribe(showBadge);
showBadge();

// The alarm that looks for a newer build on disk is registered here too, for the same reason. It is false until the worker has made what tells whether Sylo is working.
const selfReload = __SYLO_SELF_RELOAD__ === undefined ? undefined : installSelfReload({ choice: __SYLO_SELF_RELOAD__, busy: () => false, log });

async function main(): Promise<void> {
  const start = randomId(16);
  // What an earlier version kept (the sites a person could allow, when a link was first seen) has no use now: gone, once, for those who had it.
  void chrome.storage.local.remove(["sites", "linkSeen"]);
  const dev = (await readDevLink())?.dev;
  const own = await ownOf();
  // What the edge last said the settings are (tab limits, timings, the view's pictures), kept from the last run: read before anything that uses them is made.
  const remote = new RemoteConfig(chromeStore());
  await remote.load();
  // The person's Cancel on the bar Chrome shows sends the tasks working in this Chrome to the cloud; the pairing stays (link-run.ts `cancelled`).
  const cdp = new DebuggerCdp({
    log,
    settings: remote.settings,
    loopbackHosts: new Set(dev?.loopbackHosts ?? []),
    syloOrigins: typeof __SYLO_REFUSED_ORIGINS__ === "undefined" ? [] : __SYLO_REFUSED_ORIGINS__,
    onCancelled: () => runner?.cancelled(),
  });
  const wire = wireViews({
    cdp,
    log,
    module: await loadWasm().catch(() => undefined),
    environment: build.endpoints.env,
    edgeOrigin: build.endpoints.edgeOrigin,
    watching: (until) => pair.watched(until),
    settings: remote.settings,
  });
  const { views } = wire;
  const working = (): boolean => cdp.working || views.control === "person";
  selfReload?.setBusy(working);
  storeUpdate?.setBusy(working);
  const filler = await loadFiller().catch(() => undefined);
  log("box.chrome", { fills: filler !== undefined });
  const hostKey = hostKeyMaker({ store: chromeStore(), own, sessionKey: () => pair.sessionKey().catch(() => undefined), now: () => Date.now() });
  // The phone's approval of a payment is checked here, against the chain the pairing pinned: without the core's module no payment op is listed.
  const approvals = wire.heads === undefined ? undefined : new PayApprovals({ heads: wire.heads, store: chromeStore() });
  const runtime = new ExtensionRuntime({
    cdp,
    views,
    start,
    log,
    moved: (window, ago) => wire.moved(window, ago),
    quiet: () => wire.quiet(),
    hostKey,
    ...(filler === undefined ? {} : { filler }),
    ...(approvals === undefined ? {} : { approvals }),
  });
  // The tabs of a window whose task asks for the person are held for it (`DebuggerCdp.askWindows`); which window a tab is in is the driver's to say.
  cdp.windowOf((session) => runtime.windowOfSession(session));
  const makeCalls = (): Calls => new Calls({ start, ops: runtime, log });
  let calls = makeCalls();
  const linkRunner = new LinkRunner({
    calls: () => calls,
    start,
    views: wire,
    config: (frame) => remote.receive(frame),
    store: chromeStore(),
    own,
    pair,
    crypto: () => pairingCore(build.endpoints.env),
    devLink: readDevLink,
    machine: (account) => machineOf(account),
    windows: () => runtime.windows(),
    applyWindows: (names, seen) => runtime.applyWindows(names, seen),
    applyAsking: (names, windows) => cdp.askWindows(names, windows),
    // A link that ends lets go of the debugger, closes Sylo's tabs, and drops what the box held for it (answers kept for a call, files and fill keys), so a
    // link made next starts with none of it.
    // The call that is running loses its driver first, before anything is awaited: it can send nothing more while the link is being ended.
    stopCall: () => {
      runtime.stop();
      calls = makeCalls();
    },
    endAll: () => cdp.endAll(),
    resume: () => cdp.resume(),
    // Chrome stops an idle worker after 30 seconds, which closes the link and the views on it: an API call that needs no permission restarts that timer.
    awake: () => void chrome.runtime.getPlatformInfo(),
    connected: () => storeUpdate?.ask("connected"),
    log,
  });
  // Another build's link (an update in place across environments, or back) is forgotten first, then the runner is set, the listener added and the link made.
  await startLink(linkRunner, {
    set: (started) => {
      runner = started;
    },
    // The kept link changed without the runner writing it (a pairing, a link file, the person clearing it): the runner judges the change by the policy's rules.
    listen: (changed) =>
      chrome.storage.onChanged.addListener((changes, area) => {
        const change = changes[LINK_KEY];
        if (area === "local" && change !== undefined) {
          changed(change.newValue);
        }
      }),
  });
  // The last link ended and none is kept: the popup says so, as before the worker last stopped.
  void (async () => {
    if ((await readStoredLink(chromeStore(), own)) === undefined) {
      const ended = (await chrome.storage.local.get([ENDED_KEY]))[ENDED_KEY];
      const reason = typeof ended === "object" && ended !== null ? Reflect.get(ended, "reason") : undefined;
      if (typeof reason === "string") {
        pair.recall(reason);
      }
    }
  })().catch(() => undefined);
  // With no link kept (a fresh install, a grant that ran out), a pairing starts by itself, once in a while (pair-host.ts).
  if ((await readStoredLink(chromeStore(), own)) === undefined && (await readDevLink()) === undefined) {
    void pair.auto();
  }
}

void main();
