/**
 * The two documents that hold an app, as strings (the views are ./AppHost.tsx and ./AppHost.web.tsx).
 *
 *   appHostDocument(bundle)   // the outer document: our policy first, a relay, and the app's frame
 *   appFrameDocument(bundle)  // the app's own document: our policy first, the `sylo` object, then the bundle byte for byte
 *
 * The outer document is the app's only parent. It is the web view's page on a phone and an opaque-origin frame in the browser, so the app can't
 * reach the host's storage, session or window; and its policy (`frame-src 'none'`) refuses every navigation of the app's frame after its first.
 * Its relay passes messages between the app and the host and nothing else: the host's side checks them (./bridge.ts). It also tells the host when its
 * policy refused something (once per directive), so a refused navigation is seen, not only suffered.
 */
import { API } from "@sylo/bundle/api";

import { APP_ALLOW, APP_CSP, APP_SANDBOX, HOST_CSP } from "./policy";
import { WIRE } from "./wire";

const SHARED_HEAD = '<meta http-equiv="x-dns-prefetch-control" content="off"><meta name="referrer" content="no-referrer">';

/** The most a relay passes on from the app in one message; past it the host is told only that one arrived, with its id. */
export const RELAY_MAX_CHARS = 262_144;

/**
 * What the browser's own policy does not govern, as far as a script can take it away. WebRTC is the one that matters: a STUN or TURN server named in
 * `iceServers` is reached past `connect-src` (Chrome's `webrtc` directive is not in the policy of any shipped build), and its name is a DNS lookup that carries data. The
 * constructors are removed from the app's window, and so that no second window with pristine ones can be made, a frame, object or embed is removed the
 * moment it is inserted (a `srcdoc` frame runs script under the same policy, and its window is out of this one's reach, so it cannot be patched, only refused).
 * Both are a layer and not a wall (measured: a declarative shadow tree, `<template shadowrootmode>` holding a `srcdoc` frame, is made by the parser where
 * nothing here looks, and its window has WebRTC again). What this cannot reach, the Hub's review of a bundle stays the rule for: no WebRTC, no frames,
 * and no `<link rel=prerender>`, which Chrome follows past every directive the moment it is inserted (removing it after is too late).
 */
const HARDEN = `
  ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "WebTransport"].forEach(function (name) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch (e) {}
  });
  var other = { IFRAME: 1, FRAME: 1, FRAMESET: 1, OBJECT: 1, EMBED: 1, BASE: 1 };
  function refuse(node) {
    if (node.nodeType !== 1) { return; }
    if (other[node.tagName]) {
      if (node.parentNode) { node.parentNode.removeChild(node); }
      return;
    }
    var inside = node.querySelectorAll ? node.querySelectorAll("iframe,frame,frameset,object,embed,base") : [];
    for (var i = 0; i < inside.length; i++) { refuse(inside[i]); }
  }
  var watcher = new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      for (var j = 0; j < records[i].addedNodes.length; j++) { refuse(records[i].addedNodes[j]); }
    }
  });
  var watching = { childList: true, subtree: true };
  watcher.observe(document, watching);
  var attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { var root = attach.call(this, init); watcher.observe(root, watching); return root; };
`;

/** The `sylo` object an app sees: every call a promise over postMessage with a request id, nothing synchronous. */
const SYLO_SHIM = `<script>
(function () {
  ${HARDEN}
  // The sandbox lets a form fire submit so an app's own handler runs; the policy refuses where a form could go (form-action 'none'). A submit is cancelled in the
  // capture phase here, so one with no handler is a quiet no-op (never a navigation attempt) and a handler still hears it.
  addEventListener("submit", function (event) { event.preventDefault(); }, true);
  // form.submit() skips the event and would navigate the frame away (the host's policy refuses the load, which leaves the app dead): it fires the event and goes nowhere.
  try { HTMLFormElement.prototype.submit = function () { this.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }; } catch (e) {}
  var pending = {};
  var count = 0;
  // an id no earlier load of this app could have used, so a late answer meant for a document that is gone matches nothing here
  var salt = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(6)), function (b) { return (b + 256).toString(16).slice(1); }).join("");
  function call(method, args) {
    return new Promise(function (resolve, reject) {
      var id = "r" + salt + "." + (++count);
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ id: id, method: method, args: args }, "*");
    });
  }
  // Every way a view dies is told, never silent: a thrown error, a rejected promise nobody caught and a primitive this frame refuses all reach the host's strip
  // (view.report: the message shows on the device; the pod gets the kind and the first 160 characters of the message). A view that made no call at all within 10 s is told once as "stalled".
  var reported = 0;
  function report(kind, message) {
    if (reported >= 5) { return; }
    reported++;
    var text = String(message && message.message !== undefined ? message.message : message).slice(0, 200);
    try { call("view.report", { kind: kind, message: text }).catch(function () {}); } catch (e) {}
  }
  addEventListener("error", function (event) { report("exception", event.message || (event.error && event.error.message) || "An error"); });
  addEventListener("unhandledrejection", function (event) { report("rejection", event.reason || "A promise was rejected"); });
  function refused(name, instead, quiet) {
    return function () { var error = new Error(name + " is not available in an app: " + instead); if (!quiet) { report("blocked", error); } throw error; };
  }
  ["prompt", "alert", "confirm"].forEach(function (name) {
    try { Object.defineProperty(window, name, { value: refused(name + "()", "use a text box"), configurable: true, writable: true }); } catch (e) {}
  });
  try { Object.defineProperty(window, "open", { value: refused("open()", "an app stays in its own screen"), configurable: true, writable: true }); } catch (e) {}
  ["localStorage", "sessionStorage", "indexedDB"].forEach(function (name) {
    try { Object.defineProperty(window, name, { get: refused(name, "use sylo.kv", true), configurable: true }); } catch (e) {}
  });
  try { Object.defineProperty(document, "cookie", { get: refused("document.cookie", "use sylo.kv", true), set: refused("document.cookie", "use sylo.kv", true), configurable: true }); } catch (e) {}
  try {
    var place = { getCurrentPosition: function (ok, fail) {
      var error = { code: 1, message: "geolocation is not available in an app: ask for a city" };
      if (typeof fail !== "function") { throw new Error(error.message); }
      setTimeout(function () { fail(error); }, 0);
    }, watchPosition: function (ok, fail) {
      var error = { code: 1, message: "geolocation is not available in an app: ask for a city" };
      if (typeof fail !== "function") { throw new Error(error.message); }
      setTimeout(function () { fail(error); }, 0);
      return 0;
    }, clearWatch: function () {} };
    Object.defineProperty(navigator, "geolocation", { value: place, configurable: true });
  } catch (e) {}
  setTimeout(function () { if (count === 0 && reported === 0) { reported++; try { call("view.report", { kind: "stalled" }).catch(function () {}); } catch (e) {} } }, 10000);
  // The screen's own background, told to the device by the frame itself (view.theme, bundle rule 48) once the screen has drawn and again when it changes, so Sylo's
  // header and bar sit on the same colour. The body's, else the page's, as the browser computes it; a transparent one says nothing. Sent apart from the app's
  // calls: it never counts as the screen having made one (the stalled report above waits for the app's own).
  var themeSaid = "";
  var themeSeq = 0;
  function tellTheme() {
    try {
      var pick = function (el) { return el ? getComputedStyle(el).backgroundColor : ""; };
      var clear = function (c) { return !c || c === "transparent" || /^rgba\\(.*,\\s*0\\)$/.test(c); };
      var color = pick(document.body);
      if (clear(color)) { color = pick(document.documentElement); }
      if (clear(color) || color === themeSaid) { return; }
      themeSaid = color;
      parent.postMessage({ id: "t" + salt + "." + (++themeSeq), method: "view.theme", args: { background: color } }, "*");
    } catch (e) {}
  }
  addEventListener("load", function () { tellTheme(); setTimeout(tellTheme, 500); });
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () { setTimeout(tellTheme, 50); }); } catch (e) {}
  // Whether the person is typing: a field they typed into still holds their words, focused or not (an empty field, focused or not, holds nothing a redraw could lose). Told to
  // the device on each change (view.editing, the device's own message, apart from the app's calls like view.theme), so a redraw from outside never drops what they typed.
  // An app that empties a field by script fires no event, so while it is true it is looked at again each second. Each document says where it stands once it has loaded,
  // so a document that replaced the last one (the app reloaded itself) clears what the last one said.
  var notText = { button: 1, submit: 1, reset: 1, checkbox: 1, radio: 1, range: 1, color: 1, file: 1, image: 1, hidden: 1 };
  var typedIn = [];
  var editingSaid = false;
  var editSeq = 0;
  var editLook = 0;
  function isField(node) {
    if (!node || node.nodeType !== 1) { return false; }
    if (node.isContentEditable || node.localName === "textarea") { return true; }
    return node.localName === "input" && !notText[node.type];
  }
  function holdsWords(node) {
    if (!node.isConnected) { return false; }
    if (node.isContentEditable) { return node.textContent !== ""; }
    return node.value !== "" && node.value !== node.defaultValue;
  }
  function tellEditing(always) {
    typedIn = typedIn.filter(holdsWords);
    var on = typedIn.length > 0;
    if (on && !editLook) { editLook = setInterval(function () { tellEditing(); }, 1000); }
    if (!on && editLook) { clearInterval(editLook); editLook = 0; }
    if (on === editingSaid && always !== true) { return; }
    editingSaid = on;
    try { parent.postMessage({ id: "e" + salt + "." + (++editSeq), method: "view.editing", args: { editing: on } }, "*"); } catch (e) {}
  }
  addEventListener("load", function () { tellEditing(true); });
  addEventListener("input", function (event) {
    if (isField(event.target) && typedIn.indexOf(event.target) < 0) { typedIn.push(event.target); }
    tellEditing();
  }, true);
  addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== parent || !data || typeof data.id !== "string" || !Object.prototype.hasOwnProperty.call(pending, data.id)) {
      return;
    }
    var entry = pending[data.id];
    delete pending[data.id];
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      var error = new Error(data.error && data.error.message ? data.error.message : "That did not work.");
      error.code = data.error && data.error.code;
      entry.reject(error);
    }
  });
  // A link or form the person taps goes nowhere: the host's policy would refuse the load and leave the frame blank, so it is stopped here and the app stays.
  // A link is any anchor or image-map area, in HTML or SVG, that is not a jump inside the page.
  addEventListener("click", function (event) {
    var node = event.target;
    while (node && node.nodeType === 1) {
      var name = node.localName;
      if (name === "a" || name === "area") {
        var href = node.getAttribute("href") || node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
        if (href && href.charAt(0) !== "#") {
          event.preventDefault();
          return;
        }
      }
      node = node.parentNode;
    }
  }, true);
  addEventListener("submit", function (event) { event.preventDefault(); }, true);
  var table = function (name) {
    return {
      list: function (query) { return call("db.list", { table: name, query: query }); },
      get: function (id) { return call("db.get", { table: name, id: id }); },
      add: function (row) { return call("db.add", { table: name, row: row }); },
      update: function (id, changes) { return call("db.update", { table: name, id: id, changes: changes }); },
      remove: function (id) { return call("db.remove", { table: name, id: id }); },
      query: function (options) { return call("db.query", Object.assign({ table: name }, options)); }
    };
  };
  // every method of the app API table is reachable by its dotted name (sylo.secrets.status(args) is call("secrets.status", args)), so a method added to the table needs no hand edit here;
  // the conveniences written out below take the place of the generated entry of the same name
  var generated = {};
  ${JSON.stringify(API.map((entry) => entry.method))}.forEach(function (method) {
    var parts = method.split(".");
    var node = generated;
    for (var i = 0; i < parts.length - 1; i++) {
      if (typeof node[parts[i]] !== "object") { node[parts[i]] = {}; }
      node = node[parts[i]];
    }
    var leaf = parts[parts.length - 1];
    if (typeof node[leaf] !== "object") { node[leaf] = function (args) { return call(method, args); }; }
  });
  function merge(base, extra) {
    Object.keys(extra).forEach(function (key) {
      var mine = base[key];
      var theirs = extra[key];
      base[key] = mine && theirs && typeof mine === "object" && typeof theirs === "object" ? merge(mine, theirs) : theirs;
    });
    return base;
  }
  function freezeDeep(value) {
    if (value && typeof value === "object") { Object.keys(value).forEach(function (key) { freezeDeep(value[key]); }); Object.freeze(value); }
    return value;
  }
  Object.defineProperty(window, "sylo", {
    value: freezeDeep(merge(generated, {
      call: call,
      db: Object.freeze({ table: table }),
      kv: Object.freeze({
        get: function (key) { return call("kv.get", { key: key }); },
        set: function (key, value) { return call("kv.set", { key: key, value: value }); },
        delete: function (key) { return call("kv.delete", { key: key }); },
        list: function (prefix) { return call("kv.list", { prefix: prefix }); }
      }),
      ai: Object.freeze({
        ask: function (prompt, schema) { return call("ai.ask", { prompt: prompt, schema: schema }); },
        chat: function (messages) { return call("ai.chat", { messages: messages }); },
        image: function (prompt, shape) { return call("ai.image", { prompt: prompt, shape: shape }); },
        video: function (prompt, shape, style) { return call("ai.video", { prompt: prompt, shape: shape, style: style }); },
        job: function (id) { return call("ai.job", { id: id }); },
        see: function (file, prompt) { return call("ai.see", { file: file, prompt: prompt }); },
        transcribe: function (file, options) { return call("ai.transcribe", { file: file, words: options && options.words, language: options && options.language }); },
        embed: function (texts) { return call("ai.embed", { texts: texts }); }
      }),
      web: Object.freeze({
        search: function (q, limit) { return call("web.search", { q: q, limit: limit }); },
        news: function (q, limit) { return call("web.news", { q: q, limit: limit }); }
      }),
      net: Object.freeze({
        fetch: function (url, options) { return call("net.fetch", Object.assign({ url: url }, options)); }
      }),
      memory: Object.freeze({
        search: function (q) { return call("memory.search", { q: q }); },
        facts: function (about) { return call("memory.facts", { about: about }); },
        propose: function (fact) { return call("memory.propose", { fact: fact }); }
      }),
      files: Object.freeze({
        put: function (name, type, data) { return call("files.put", { name: name, type: type, data: data }); },
        read: function (id) { return call("files.read", { id: id }); },
        list: function () { return call("files.list", {}); },
        remove: function (id) { return call("files.remove", { id: id }); }
      }),
      notify: function (title, body) { return call("notify", { title: title, body: body }); },
      remind: function (at, text) { return call("remind", { at: at, text: text }); },
      host: Object.freeze({
        list: function () { return call("host.list", {}); },
        files: Object.freeze({
          list: function (path, host) { return call("host.files.list", { path: path, host: host }); },
          find: function (path, name, host) { return call("host.files.find", { path: path, name: name, host: host }); },
          read: function (path, host) { return call("host.files.read", { path: path, host: host }); }
        }),
        fetch: function (url, options) { return call("host.fetch", Object.assign({ url: url }, options)); },
        exec: function (options) { return call("host.exec", options); }
      }),
      app: Object.freeze({
        call: function (action, args) { return call("app.call", { action: action, args: args }); }
      }),
      ui: Object.freeze({
        haptic: function (kind) { return call("ui.haptic", { kind: kind }); },
        share: function (text) { return call("ui.share", { text: text }); },
        toast: function (text) { return call("ui.toast", { text: text }); },
        setTitle: function (text) { return call("ui.setTitle", { text: text }); }
      })
    }))
  });
})();
</script>`;

/** The app as its own frame holds it: our policy and object first, then the bundle, never parsed by us. */
export function appFrameDocument(bundle: string): string {
  const body = bundle.charCodeAt(0) === 0xfeff ? bundle.slice(1) : bundle;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${APP_CSP}">${SHARED_HEAD}${SYLO_SHIM}${body}`;
}

const escapeAttribute = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * The relay. From the app's frame it sends the host one string in the wire form of ./wire.ts: the message as JSON behind "c", cut off at the size limit
 * here (the app's own object never leaves this frame), by the native view's channel when there is one (`ReactNativeWebView`) or else to the embedding
 * page. From the host (the embedding page, or `__syloReply` on a phone) it forwards to the app. A directive the policy refused is told once, behind "n".
 */
const RELAY = `<script>
(function () {
  var app = document.getElementById("app");
  var max = ${RELAY_MAX_CHARS};
  var told = {};
  function toHost(text) {
    var native = window.ReactNativeWebView;
    if (native) {
      native.postMessage(text);
    } else if (parent !== window) {
      parent.postMessage(text, "*");
    }
  }
  function fromApp(data) {
    var text;
    try { text = JSON.stringify(data); } catch { return; }
    if (typeof text !== "string") { return; }
    if (text.length <= max) { toHost("${WIRE.call}" + text); return; }
    var id = data && typeof data === "object" ? data.id : undefined;
    if (typeof id === "string" && id.length > 0 && id.length <= 64) { toHost("${WIRE.oversize}" + id); }
  }
  addEventListener("message", function (event) {
    if (event.source === app.contentWindow) { fromApp(event.data); return; }
    var own = event.data && typeof event.data.syloApp === "string";
    if (event.source === parent && parent !== window && !own) { app.contentWindow.postMessage(event.data, "*"); }
  });
  document.addEventListener("securitypolicyviolation", function (event) {
    var directive = String(event.effectiveDirective).slice(0, 40);
    if (!Object.prototype.hasOwnProperty.call(told, directive)) {
      told[directive] = true;
      toHost("${WIRE.notice}" + directive);
    }
  });
  window.__syloReply = function (reply) { app.contentWindow.postMessage(reply, "*"); };
})();
</script>`;

const HOST_HEAD = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="${HOST_CSP}">`,
  SHARED_HEAD,
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;border:0;width:100%;height:100%}</style>",
  "</head><body>",
].join("");

/** The outer document, with the app already in its frame. */
export function appHostDocument(bundle: string, title: string): string {
  return [
    HOST_HEAD,
    `<iframe id="app" sandbox="${APP_SANDBOX}" allow="${APP_ALLOW}" title="${escapeAttribute(title)}" srcdoc="${escapeAttribute(appFrameDocument(bundle))}"></iframe>`,
    RELAY,
    "</body></html>",
  ].join("");
}

/**
 * The web's host page, served at /app-frame (apps/app/public/app-frame.html) with APP_HOST_HEADER_POLICY as a header. A frame made from a `srcdoc` takes the embedding page's
 * policy, and the web build's own (`script-src 'self'`) refuses every inline script, so an app drawn that way showed its markup and never ran. A page loaded from the network takes the
 * policy of its own response instead: this one is the outer document above with the app's frame empty, and it takes the app's document in one message, once, from the page that framed it.
 */
export const APP_HOST = [
  HOST_HEAD,
  `<iframe id="app" title="App" sandbox="${APP_SANDBOX}" allow="${APP_ALLOW}"></iframe>`,
  RELAY,
  `<script>
addEventListener("message", function take(event) {
  var data = event.data;
  if (event.source !== parent || parent === window || !data || typeof data.syloApp !== "string") { return; }
  removeEventListener("message", take);
  var frame = document.getElementById("app");
  frame.title = typeof data.title === "string" ? data.title : "";
  frame.srcdoc = data.syloApp;
});
</script>`,
  "</body></html>",
].join("");

/** What only a header can say: the host is sandboxed itself, with an opaque origin, and only the app's own page may frame it. */
export const APP_HOST_HEADER_POLICY = `sandbox allow-scripts allow-forms; ${HOST_CSP}; frame-ancestors 'self'`;

/** Where the web serves APP_HOST, beside the app. */
export const APP_HOST_PATH = "/app-frame";
