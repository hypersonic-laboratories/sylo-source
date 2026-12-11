// The Hub's automated check of an app's code (apps-platform.md, "Trust"): the build runs it on every bundle it publishes, so `pnpm build`, `pnpm check` and
// `pnpm sign` (which builds first) refuse an app that fails it, and nothing unsigned for that reason reaches a seed.
//
// It is a weak filter, not a wall. It reads the text of the bundle and nothing runs, so it finds the honest mistake and the lazy attempt, and it is evaded by anything
// that builds its markup or names at run time (`window["fe" + "tch"]`, `atob`, a string joined from parts): for those it only counts the tell-tale shapes (below). What an
// app can do once it runs is held by the host's engine, not by this file: the view blocks every network load, the frame is sandboxed, the bridge checks every call
// (features/apps-host). And the person at Sylo who reads the bundle before signing it is the gate that can read obfuscated construction; this check saves that person
// the lines a machine can find, and says in one place what an app may not contain.

/** One thing the bundle contains that an app may not. */
export interface AuditFinding {
  /** The rule's name, as the build prints it. */
  readonly rule: string;
  /** The line (1 is the first) the match starts on. */
  readonly line: number;
  /** The text matched, cut to a short length. */
  readonly found: string;
}

interface Rule {
  readonly name: string;
  readonly says: string;
  readonly pattern: RegExp;
}

/** Everything every rule says, so a build's message and the documentation name the same things. */
export const AUDIT_RULES: readonly Rule[] = [
  {
    name: "webrtc",
    says: "no WebRTC or WebTransport: a STUN or TURN name is a lookup that carries data, and no policy a browser ships covers it",
    pattern:
      /RTCPeerConnection|RTCDataChannel|RTCSessionDescription|RTCIceCandidate|RTCCertificate|createDataChannel|iceServers|WebTransport|\bstuns?:|\bturns?:/giu,
  },
  {
    name: "frame",
    says: "no frame, object, embed or portal (a `srcdoc` frame is a window of its own)",
    pattern:
      /<\s*(?:iframe|frame|frameset|object|embed|portal|applet)\b|\bsrcdoc\b|createElement\s*\(\s*["'`](?:iframe|frame|frameset|object|embed|portal)["'`]/giu,
  },
  {
    name: "declarative-shadow",
    says: "no declarative shadow tree or unsafe HTML parsing: the parser makes a frame where no script sees it",
    pattern: /shadowroot(?:mode|clonable|delegatesfocus|serializable)?\s*=|setHTMLUnsafe|parseHTMLUnsafe/giu,
  },
  {
    name: "link-hint",
    says: "no link, base or refresh in the document, and no prerender, preconnect, dns-prefetch, prefetch, preload or modulepreload (a browser follows them before any policy is read)",
    pattern: /<\s*(?:link|base)\b|http-equiv|prerender|preconnect|dns-prefetch|\bprefetch\b|modulepreload|\bpreload\b/giu,
  },
  {
    name: "network",
    says: "no network code outside sylo.net: no fetch, XMLHttpRequest, WebSocket, EventSource, beacon, worker or dynamic import",
    pattern:
      /(?<!sylo\.net\.)\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|\bEventSource\b|sendBeacon|importScripts|\bnew\s+(?:Shared)?Worker\b|serviceWorker|\bimport\s*\(|\bnew\s+Request\s*\(|\bBackgroundFetch/giu,
  },
  {
    name: "native-channel",
    says: "no direct use of the host's channel, window or navigation: an app calls only what `sylo` gives it",
    pattern:
      /ReactNativeWebView|webkit\s*\.\s*messageHandlers|\bpostMessage\b|\bwindow\s*\.\s*open\b|\b(?:top|parent|window)\s*\.\s*location\b|\blocation\s*\.\s*(?:href|assign|replace)|\blocation\s*=[^=]|__TAURI/giu,
  },
  {
    name: "obfuscation",
    says: "no obfuscated or run-time built code: no eval, Function constructor, atob, unescape, fromCharCode, computed access to the window, or generated names",
    pattern:
      /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(|\batob\s*\(|\bunescape\s*\(|fromCharCode|fromCodePoint|\b(?:window|globalThis|self|top|parent|frames)\s*\[|\bReflect\s*\.\s*(?:get|apply|construct)\b|\bwith\s*\(|_0x[0-9a-f]{4,}|(?:\\x[0-9a-f]{2}){6,}|(?:\\u[0-9a-f]{4}){6,}|\bdocument\s*\.\s*write\b/giu,
  },
];

/** Namespaces that name a kind of document and are never fetched: an inline SVG or MathML needs them. */
const NAMESPACE = /^(?:https?:\/\/www\.w3\.org\/)/iu;
const ADDRESS = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>)\\]+|(?<![:\w])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#][^\s"'`<>)\\]*)?/giu;

export interface AuditOptions {
  /** Hosts the app's manifest declares for the network (none for an app of the first manifest, which has no network); an address on one of them is not a finding. */
  readonly hosts?: readonly string[];
}

const lineOf = (text: string, index: number): number => {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) {
    line += 1;
  }
  return line;
};

const shorten = (value: string): string => (value.length > 60 ? `${value.slice(0, 57)}...` : value).replace(/\s+/gu, " ");

function hostOf(address: string): string {
  try {
    return new URL(address.startsWith("//") ? `https:${address}` : address).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** What the bundle contains that an app may not, in the order it appears; empty when nothing the filter looks for is there. */
export function auditBundle(text: string, options: AuditOptions = {}): AuditFinding[] {
  const found: AuditFinding[] = [];
  for (const rule of AUDIT_RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      found.push({ rule: rule.name, line: lineOf(text, match.index), found: shorten(match[0]) });
    }
  }
  const hosts = new Set((options.hosts ?? []).map((host) => host.toLowerCase()));
  for (const match of text.matchAll(ADDRESS)) {
    if (!NAMESPACE.test(match[0]) && !hosts.has(hostOf(match[0]))) {
      found.push({ rule: "address", line: lineOf(text, match.index), found: shorten(match[0]) });
    }
  }
  return found.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

/** The build's lines for a bundle's findings: the rule, where, and what the rule says. At most `limit` of them, then a count of the rest. */
export function auditMessages(name: string, findings: readonly AuditFinding[], limit = 8): string[] {
  const says = new Map<string, string>([
    ...AUDIT_RULES.map((rule): [string, string] => [rule.name, rule.says]),
    ["address", "no address to load from: an app has no network of its own"],
  ]);
  const shown = findings.slice(0, limit).map((each) => `${name} line ${each.line}: "${each.found}" (${each.rule}: ${says.get(each.rule) ?? ""})`);
  return findings.length > limit ? [...shown, `${name}: and ${findings.length - limit} more the check found`] : shown;
}
