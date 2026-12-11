/**
 * What holds an app when no policy can: the engine's own switch where there is one (WebKit on iOS), and the reviewed flag where there is not (System WebView on Android,
 * a browser). Each case here fails if the thing it names is taken out. The measured effect of the engine switch (Android WebView, WKWebView on macOS and the iOS
 * simulator) is in the PR; this file keeps the wiring that produces it.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { HOST_PARTS, HOSTS, hostPartUsers, loadModuleGraph, requireContextUsers, webViewMakers, webViewUsers } from "./moduleGraph.testing";
import { BLOCK_NETWORK_REFUSED, cantOpenHere, isBlockNetworkRefusal, isReviewed, mayRun, opensOnIphone, type Surface } from "./surface";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string): string => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const strip = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** The app's folder (apps/app) as a path TypeScript's file system names. */
const APP_ROOT = filePathOf(new URL("../../../", import.meta.url)).replace(/\/$/u, "");
/** Every import, require, `import()` and re-export of the app, resolved to a file (./moduleGraph.testing.ts); read once, for every guard below. */
const graph = loadModuleGraph(APP_ROOT);

// the patch's added lines, as the files hold them
const PATCH = read("../../../../../patches/react-native-webview@13.16.1.patch").replace(/^\+/gmu, "");

describe("an engine that cannot turn WebRTC off runs only an app that is marked reviewed", () => {
  const SURFACES: Surface[] = ["ios", "android", "web"];
  const REVIEWED_VALUES = ["2026-10-23", "2026-11-05"];
  const UNREVIEWED_VALUES = [undefined, "", "yesterday", "2026-10", 20261023, null];

  it("reads one flag, the Hub entry's reviewed day", () => {
    for (const day of REVIEWED_VALUES) expect(isReviewed(day)).toBe(true);
    for (const none of UNREVIEWED_VALUES) expect(isReviewed(none)).toBe(false);
  });

  it("lets WebKit run any app and Android and the web only a reviewed one, for every combination", () => {
    for (const surface of SURFACES) {
      for (const day of REVIEWED_VALUES) expect(mayRun(surface, day), `${surface} ${day}`).toBe(true);
      for (const none of UNREVIEWED_VALUES) expect(mayRun(surface, none), `${surface} ${String(none)}`).toBe(surface === "ios");
    }
    // the one that was wrong: Android's engine has WebRTC over UDP, so an unreviewed app does not run there
    expect(mayRun("android", undefined)).toBe(false);
    expect(mayRun("android", "")).toBe(false);
    expect(mayRun("web", undefined)).toBe(false);
    expect(mayRun("ios", undefined)).toBe(true);
  });

  it("says in one plain line where an unreviewed app opens", () => {
    expect(opensOnIphone()).toBe("This app opens in the Sylo app on iPhone for now.");
    expect(opensOnIphone()).not.toMatch(/\u2014|\bagent\b|\bassistant\b|\bbot\b/iu);
  });
});

describe("only a verified bundle is run, and nothing but a host builds an app's frame", () => {
  // What stops an unverified app from running is checked at run time, not here: each host takes a verified bundle and no html, and opens it when it first holds the bundle,
  // hashing the code then (./bundle.ts, ./host.render.test.ts), and a Hub bundle is made only from an index whose head verified against the build's pinned keys. What is left to read
  // statically is the one thing a run-time check cannot see: a second host, built from the parts a host is made of, which take an html string and a manifest and check nothing.
  it("has no file but the two hosts that takes the bridge, the app's document or the frame link, in any import form", { timeout: 60_000 }, () => {
    expect(hostPartUsers(graph)).toEqual([]);
    for (const host of HOSTS) expect(graph.importsOf(host).filter((file) => HOST_PARTS.includes(file)).length, host).toBeGreaterThan(0);
  });

  it("has no `require.context` in src, which takes the files of a folder by a pattern no guard reads", {
    timeout: 60_000,
  }, () => {
    expect(requireContextUsers(graph)).toEqual([]);
  });
});

describe("a phone's view has the engine refuse the network", () => {
  it("asks for it on the one view that holds an app, with no way to turn it off", () => {
    const view = strip(read("AppHost.tsx"));
    expect(view).toMatch(/^\s*blockNetwork\s*$/mu);
    expect(view).not.toMatch(/blockNetwork=\{/u);
    expect(view).not.toContain("nativeConfig");
  });

  it("is a patch to react-native-webview that is pinned in the lockfile and the workspace", () => {
    expect(read("../../../../../pnpm-workspace.yaml")).toContain("react-native-webview@13.16.1: patches/react-native-webview@13.16.1.patch");
    expect(read("../../../../../pnpm-lock.yaml")).toMatch(/react-native-webview@13\.16\.1: [0-9a-f]{64}/u);
  });

  it("sets Android's WebSettings.setBlockNetworkLoads from the prop, in both architectures", () => {
    expect(PATCH).toContain("view.settings.blockNetworkLoads = value");
    expect(PATCH.match(/@ReactProp\(name = "blockNetwork"\)/gu)).toHaveLength(2);
    expect(PATCH).toContain("blockNetwork?: WithDefault<boolean, false>;");
  });
});

describe("Android's proxy override lives as long as an app view does, and no page loads without it", () => {
  // the sockets the engine opens on its own (preconnect, a TURN server over TCP) are past setBlockNetworkLoads: measured, so the second layer stays
  const sink = (): string => PATCH.slice(PATCH.indexOf("internal object NetworkSink"));
  const fn = (name: string): string => {
    const code = sink();
    const from = code.indexOf(`fun ${name}(`);
    expect(from, name).toBeGreaterThan(-1);
    const next = code.slice(from + 1).search(/\n {4}(?:private )?fun /u);
    return next === -1 ? code.slice(from) : code.slice(from, from + 1 + next);
  };

  it("sends every address to a proxy nothing listens at", () => {
    expect(PATCH).toContain("ProxyConfig.Builder().addProxyRule(SINK_PROXY).removeImplicitRules().build()");
    expect(PATCH).toContain('SINK_PROXY = "http://127.0.0.1:9"');
    expect(fn("set")).toContain("ProxyController.getInstance().setProxyOverride(config, onMain");
  });

  it("counts the live views that asked for it: the first sets the override, the last to go clears it", () => {
    const acquire = fn("acquire");
    expect(acquire).toMatch(/if \(!holders\.add\(view\)\) \{\s*return/u);
    expect(acquire).toMatch(/if \(holders\.size == 1\) \{\s*set\(\)/u);
    const release = fn("release");
    expect(release).toMatch(/if \(holders\.remove\(view\) && holders\.isEmpty\(\)\) \{\s*clear\(\)/u);
    expect(fn("clear")).toContain("ProxyController.getInstance().clearProxyOverride(onMain");
    // the prop turning on or off, and the view being dropped, are the three ways a view comes and goes
    expect(PATCH).toMatch(/if \(value\) \{\s*NetworkSink\.acquire\(viewWrapper\)\s*\} else \{\s*NetworkSink\.release\(viewWrapper\)/u);
    expect(PATCH).toMatch(/fun onDropViewInstance\(viewWrapper: RNCWebViewWrapper\) \{\s*NetworkSink\.release\(viewWrapper\)/u);
  });

  it("loads a page of such a view only once the override is in force, from the listener of the call that set it", () => {
    const after = PATCH.slice(PATCH.indexOf("fun onAfterUpdateTransaction"), PATCH.indexOf("fun onDropViewInstance"));
    // the only direct load is for a view that did not ask for blockNetwork
    expect(after).toMatch(
      /if \(NetworkSink\.holds\(viewWrapper\)\) \{\s*NetworkSink\.whenInForce\(viewWrapper\) \{ loadSource\(viewWrapper, source\) \}\s*\} else \{\s*loadSource\(viewWrapper, source\)\s*\}/u,
    );
    expect(after.match(/loadSource\(/gu)).toHaveLength(2);
    const set = fn("set");
    expect(set).toContain("if (mine != generation || holders.isEmpty())");
    expect(set.indexOf("inForce = true")).toBeGreaterThan(set.indexOf("setProxyOverride"));
    expect(set.indexOf("load()")).toBeGreaterThan(set.indexOf("inForce = true"));
    expect(fn("clear")).toMatch(/generation\+\+\s*inForce = false\s*waiting\.clear\(\)/u);
  });

  it("loads nothing when the WebView cannot override its proxy (fails closed, as iOS does)", () => {
    const wait = fn("whenInForce");
    const unsupported = wait.slice(wait.indexOf("if (!supported())"), wait.indexOf("if (inForce)"));
    expect(unsupported).toContain("return");
    expect(unsupported).not.toContain("load()");
    expect(wait.indexOf("load()")).toBeGreaterThan(wait.indexOf("if (inForce)"));
    expect(PATCH).not.toContain("only its resource loads are blocked");
  });
});

describe("a phone's view has the engine refuse the network (WebKit)", () => {
  it("puts a block-all rule list on the iOS and macOS view before its first page, and makes no page when it cannot", () => {
    const quoted = /RNCBlockNetworkRules = @"((?:[^"\\]|\\.)*)";/u.exec(PATCH)?.[1];
    expect(quoted).toBeDefined();
    const rules = JSON.parse((quoted ?? "").replace(/\\"/gu, '"')) as { trigger: { "url-filter": string }; action: { type: string } }[];
    expect(rules).toEqual([
      { trigger: { "url-filter": ".*" }, action: { type: "block" } },
      { trigger: { "url-filter": "^about:" }, action: { type: "ignore-previous-rules" } },
    ]);
    expect(PATCH).toContain("[wkWebViewConfig.userContentController addContentRuleList:RNCBlockNetworkRuleList]");
    // not made until the list exists, and never made if the list or the WebRTC switch failed
    expect(PATCH).toMatch(/if \(_blockNetwork && RNCBlockNetworkRuleList == nil\) \{\s*\[self makeBlockNetworkRuleListThenMoveToWindow\];\s*return;/u);
    // the process's refusal is read before the rule list is made and before any WKWebView is
    const move = PATCH.slice(
      PATCH.indexOf("- (void)didMoveToWindow"),
      PATCH.indexOf("- (void)setBackgroundColor") === -1 ? undefined : PATCH.indexOf("- (void)setBackgroundColor"),
    );
    const refusedAt = move.indexOf("RNCBlockNetworkRefused");
    expect(refusedAt).toBeGreaterThan(-1);
    expect(refusedAt).toBeLessThan(move.indexOf("makeBlockNetworkRuleListThenMoveToWindow"));
    expect(refusedAt).toBeLessThan(move.indexOf("[[RNCWKWebView alloc]"));
    expect(PATCH).toMatch(/if \(_blockNetwork && \(self\.blockNetworkUnavailable \|\| RNCBlockNetworkRefused\)\) \{\s*\[self refuseBlockNetwork\];\s*return;/u);
  });

  it("turns WebRTC off in WebKit by its own switch, which no rule list reaches (it is UDP, and a new window has it again)", () => {
    expect(PATCH).toContain('[prefs setValue:@NO forKey:@"peerConnectionEnabled"]');
  });

  it("does not trust a private key it cannot see: reads it back, then asks the first page, and refuses the view if WebRTC is still there", () => {
    expect(PATCH).toContain('[[prefs valueForKey:@"peerConnectionEnabled"] boolValue]');
    expect(PATCH).toMatch(/\[self verifyBlockNetworkSwitch\];\s*\}/u);
    // a successful read-back never lifts a refusal (the old code set the flag back to NO on every view): the one place the mount's flag is cleared is the recycle (below)
    expect(PATCH.match(/blockNetworkUnavailable = NO/gu)).toHaveLength(1);
    // and the one thing that keeps a view is exactly the string "undefined": an answer of another kind, an error or no answer refuses it
    const accept = 'if (strongSelf == nil || ([result isKindOfClass:[NSString class]] && [result isEqualToString:@"undefined"])) {';
    expect(PATCH).toContain(accept);
    expect(PATCH.match(/isEqualToString:@"undefined"/gu)).toHaveLength(1);
    expect(PATCH.slice(PATCH.indexOf(accept))).toMatch(/^[^\n]*\n\s*return;\s*\}\s*RCTLogError\([^\n]*\n\s*\[strongSelf refuseBlockNetwork\];/u);
    // refused: stopped, blanked, and no more messages from it
    expect(PATCH).toMatch(
      /\[strongSelf\.webView stopLoading\];\s*strongSelf\.webView\.hidden = YES;\s*\[strongSelf\.webView loadHTMLString:@"" baseURL:nil\];/u,
    );
    expect(PATCH).toMatch(
      /didReceiveScriptMessage:\(WKScriptMessage \*\)message\s*\{\s*if \(_blockNetwork && \(self\.blockNetworkUnavailable \|\| RNCBlockNetworkRefused\)\) \{\s*return;/u,
    );
  });

  it("forgets one mount's refusal when its view is recycled, so a later mount that did not ask for blockNetwork is not blanked by it", () => {
    // the reset is the first thing the teardown does (Fabric's prepareForRecycle reaches it), before anything that returns; the process's refusal is not touched there
    expect(PATCH).toMatch(
      /#endif\s*\{\s*\/\/ Sylo patch:[^\n]*\n\s*\/\/[^\n]*\n\s*self\.blockNetworkUnavailable = NO;\s*self\.blockNetworkChecked = NO;\s*if \(_webView\) \{/u,
    );
    // the process's flag is set once at declaration and never cleared
    expect(PATCH.match(/RNCBlockNetworkRefused = NO;/gu)).toHaveLength(1);
    // and the instance's flag is read only for a mount that asked: a plain view on a recycled object is never refused by it
    expect(PATCH.match(/if \(_blockNetwork && \(self\.blockNetworkUnavailable \|\| RNCBlockNetworkRefused\)\)/gu)).toHaveLength(2);
    expect(PATCH.match(/self\.blockNetworkUnavailable \|\|/gu)).toHaveLength(2);
  });

  it("tells the view's JS side that it was refused once, however many checks refuse it", () => {
    const refuse = PATCH.slice(PATCH.indexOf("- (void)refuseBlockNetwork"), PATCH.indexOf("- (void)reportBlockNetworkRefused"));
    expect(refuse).toMatch(
      /RNCBlockNetworkRefused = YES;[^\n]*\n[^\n]*\n\s*if \(self\.blockNetworkUnavailable\) \{\s*return;\s*\}\s*self\.blockNetworkUnavailable = YES;\s*\[self reportBlockNetworkRefused\];/u,
    );
    // the one other caller of the report is the rule list that could not be made, which refuses no mount's flag
    expect(PATCH.match(/\[(?:self|strongSelf) reportBlockNetworkRefused\]/gu)).toHaveLength(2);
  });

  it("asks in the app's own content world, where a page cannot answer for itself", () => {
    // a page that deletes RTCPeerConnection in its world makes `typeof` there say "undefined" (measured on macOS); the client world has globals of its own
    expect(PATCH).toContain('evaluateJavaScript:@"typeof RTCPeerConnection" inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld');
    expect(PATCH).not.toMatch(/evaluateJavaScript:@"typeof RTCPeerConnection" completionHandler/u);
    // a WebKit with no content worlds cannot be asked safely, so it refuses
    expect(PATCH).toMatch(/\} else \{\s*answer\(nil, nil\);/u);
  });

  it("keeps a refusal for the process: a recycled view, and a new one, are not made again", () => {
    expect(PATCH).toContain("static BOOL RNCBlockNetworkRefused = NO;");
    const refuse = PATCH.slice(PATCH.indexOf("- (void)refuseBlockNetwork"), PATCH.indexOf("- (void)reportBlockNetworkRefused"));
    expect(refuse).toContain("RNCBlockNetworkRefused = YES;");
    expect(refuse).toContain("self.blockNetworkUnavailable = YES;");
    // both ways in: the read-back failing, and the page check failing
    expect(PATCH.match(/\[(?:self|strongSelf) refuseBlockNetwork\];/gu)?.length).toBeGreaterThanOrEqual(4);
    // the page check runs for every WKWebView the object makes, not once for the object (Fabric keeps the object across mounts)
    expect(PATCH).toMatch(/_webView = \[\[RNCWKWebView alloc\][^\n]*\n[^\n]*\n\s*self\.blockNetworkChecked = NO;/u);
  });
});

describe("a view the engine refuses says so, in place of a blank view", () => {
  it("is one word on both platforms, an onError with code -1", () => {
    expect(BLOCK_NETWORK_REFUSED).toBe("im.sylo.block-network-unavailable");
    expect(PATCH).toContain(`RNCBlockNetworkRefusedDescription = @"${BLOCK_NETWORK_REFUSED}"`);
    expect(PATCH).toContain(`REFUSED = "${BLOCK_NETWORK_REFUSED}"`);
    expect(PATCH).toMatch(/@"code": @\(-1\),\s*@"description": RNCBlockNetworkRefusedDescription/u);
    expect(PATCH).toContain('data.putDouble("code", -1.0)');
    expect(PATCH).toContain('data.putString("description", REFUSED)');
    expect(PATCH).toContain("dispatchEvent(TopLoadingErrorEvent(tag, data))");
  });

  it("is sent when Android's WebView cannot override its proxy, where it loaded nothing and said nothing", () => {
    const code = PATCH.slice(PATCH.indexOf("fun whenInForce("));
    const unsupported = code.slice(0, code.indexOf("if (inForce)"));
    expect(unsupported).toMatch(/if \(!supported\(\)\) \{[\s\S]*refuse\(view\)\s*return/u);
  });

  it("is told on iOS by the three refusals and the rule list failing", () => {
    expect(PATCH.match(/reportBlockNetworkRefused\]/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(PATCH).toMatch(/the block-network rules could not be made[^\n]*\n\s*\[strongSelf reportBlockNetworkRefused\];/u);
  });

  it("reads only that event: an ordinary load error leaves the view", () => {
    expect(isBlockNetworkRefusal({ code: -1, description: BLOCK_NETWORK_REFUSED })).toBe(true);
    expect(isBlockNetworkRefusal({ code: -1, description: "net::ERR_FAILED" })).toBe(false);
    expect(isBlockNetworkRefusal({ code: -6, description: BLOCK_NETWORK_REFUSED })).toBe(false);
    expect(isBlockNetworkRefusal({})).toBe(false);
  });

  it("is what the native host shows, and the line says where the app opens (Android) or that it cannot here (iOS)", () => {
    const native = strip(read("AppHost.tsx"));
    expect(native).toMatch(/onError=\{onError\}/u);
    expect(native).toContain("isBlockNetworkRefusal(event.nativeEvent)");
    // before the view is drawn again, in the same component, with the line for its engine
    const shown = native.indexOf("if (refused) return <OpensElsewhere");
    expect(shown).toBeGreaterThan(-1);
    expect(shown).toBeLessThan(native.search(/^\s*<WebView\s*$/mu));
    expect(native).toContain('line={SURFACE === "ios" ? cantOpenHere() : opensOnIphone()}');
    expect(strip(read("OpensElsewhere.tsx"))).toContain("{line}");
    expect(cantOpenHere()).toBe("This app can't open on this device for now.");
    expect(cantOpenHere()).not.toMatch(/\u2014|\bagent\b|\bassistant\b|\bbot\b/iu);
  });
});

/** Every file that makes a WebView or imports one that does (see `webViewUsers` in ./moduleGraph.testing.ts). A new one is added here by someone who has read what the host's proxy override does to the rest. */
const WEBVIEW_USERS = [
  "src/features/apps-host/AppHost.tsx",
  "src/features/apps-host/NetCheck.tsx",
  "src/features/chat/cards/artifacts/HtmlPage.tsx",
  "src/features/library/thumb/ThumbHost.tsx",
  "src/features/library/thumb/thumbs.ts",
  "src/features/mepedia/graph/GpuGraph.tsx",
  "src/features/mepedia/graph/gpu/GpuDom.native.tsx",
  "src/features/mepedia/graph/gpu/GpuDom.web.tsx",
  "src/features/mepedia/graph/gpu/GpuGraph.dom.tsx",
  "src/screens/(app)/apps/[id].tsx",
  "src/screens/apps-host-probe.tsx",
  "src/ui/WebPageFrame.tsx",
];

describe("every WebView in the process is known", () => {
  // Android's proxy override has no scope smaller than the process: while an app view is open every other WebView of the app (the engine is shared) reaches nothing, and the
  // patch clears it when the last app view goes. A new WebView is added here only by someone who has read that, and `blockNetwork` is set in one place. The WebViews are found
  // by the same module graph as the bundle guard: every import form, every subpath, however many files re-export it.
  it("finds the WebViews by what imports them, and these are all of them", { timeout: 30_000 }, () => {
    expect(webViewMakers(graph)).toEqual([
      "src/features/apps-host/AppHost.tsx",
      "src/features/apps-host/NetCheck.tsx",
      "src/features/mepedia/graph/gpu/GpuGraph.dom.tsx",
      "src/ui/WebPageFrame.tsx",
    ]);
    expect(webViewUsers(graph)).toEqual(WEBVIEW_USERS);
    // the graph sees through the export that was missed by a list before: ThumbHost makes its view from WebPageFrame's `NativeWebView`
    expect(webViewUsers(graph)).toContain("src/features/library/thumb/ThumbHost.tsx");
  });

  it("asks for blockNetwork on the apps host's view only", () => {
    const users = graph.sources().filter((name) => /^\s*blockNetwork\b/mu.test(graph.files.get(name) ?? ""));
    expect(users).toEqual(["src/features/apps-host/AppHost.tsx"]);
  });
});

describe("the probe keeps the attempts the engine switch is measured with", () => {
  it("has each residual by name, and the one that asks a STUN and a TURN server through a declarative shadow tree", () => {
    const probe = read("probe.ts");
    for (const step of ["preconnectLink:", "prerenderLink:", "frameSrc:", "dnsPrefetchLink:", "shadowRtc:", "rtc:"]) {
      expect(probe).toContain(step);
    }
    expect(probe).toContain("shadowrootmode");
    expect(probe).toContain("transport=tcp");
  });
});
