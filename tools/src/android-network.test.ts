// biome-ignore-all lint/security/noSecrets: Kotlin source, which only looks random to the check.
// The phone's HTTP client lets go of a connection that died with the network (plugins/with-sylo-android-network.js). The Kotlin is made at prebuild, so this runs
// the plugin's one step on the shape Expo's template gives MainApplication; that it compiles and heals is shown by the device runs the change landed with.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-sylo-android-network.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { PING_INTERVAL_SECONDS: number; addNetwork: (source: string) => string };

// Expo's bare template (expo-template-bare-minimum, SDK 57): the parts of MainApplication.kt the plugin anchors on.
const TEMPLATE = `package com.helloworld

import android.app.Application
import android.content.res.Configuration

class MainApplication : Application(), ReactApplication {
  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // add(MyReactNativePackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;

describe("the plugin that frees a dead connection of the phone's HTTP client", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });

  it("installs the client before React Native loads and may build its first one", () => {
    const out = plugin.addNetwork(TEMPLATE);
    expect(out.indexOf("SyloNetwork.install(this)")).toBeGreaterThan(out.indexOf("super.onCreate()"));
    expect(out.indexOf("SyloNetwork.install(this)")).toBeLessThan(out.indexOf("loadReactNative(this)"));
    expect(out.startsWith("package com.helloworld\n")).toBe(true);
  });

  it("keeps React Native's own builder, watches its sockets, pings its HTTP/2 connections, and leaves the WebSocket without a ping", () => {
    const out = plugin.addNetwork(TEMPLATE);
    expect(out).toContain("OkHttpClientProvider.createClientBuilder()");
    expect(out).toContain(".socketFactory(watching)");
    // fetch and the image pipeline read CookieManager through RN's jar, which loads the Android System WebView: the client's jar holds none
    expect(out).toContain(".cookieJar(NoCookies)");
    expect(out).toContain("internal object NoCookies : CookieJarContainer");
    expect(out.slice(out.indexOf("internal object NoCookies"), out.indexOf("internal object SyloNetwork"))).not.toMatch(
      /CookieManager|ForwardingCookieHandler/,
    );
    // one cache directory and one pool for every client React Native builds (OkHttp needs a cache directory to itself)
    expect(out.match(/Cache\(File\(app\.cacheDir/g)).toHaveLength(1);
    expect(out).toContain(".connectionPool(pool)");
    expect(out).toContain(`PING_INTERVAL_SECONDS = ${plugin.PING_INTERVAL_SECONDS}L`);
    expect(plugin.PING_INTERVAL_SECONDS).toBeGreaterThanOrEqual(10);
    expect(out).not.toContain("setCustomClientBuilder");
    expect(out).toContain("okHttpBuilder.pingInterval(0, TimeUnit.SECONDS)");
    expect(out).toContain("registerNetworkCallback(");
    expect(out).toContain("registerDefaultNetworkCallback(");
    // every import the object uses is there
    for (const name of [
      "ConnectivityManager",
      "LinkProperties",
      "Network",
      "Log",
      "NetworkRequest",
      "NetworkCapabilities",
      "InetAddress",
      "InetSocketAddress",
      "Socket",
      "SocketFactory",
      "OkHttpClient",
      "Cache",
      "ConnectionPool",
      "File",
      "CookieJarContainer",
      "HttpUrl",
      "Cookie",
    ]) {
      expect(out).toMatch(new RegExp(`^import [\\w.]*\\.${name}$`, "m"));
    }
  });

  it("replaces React Native's WebSocketModule by one that never asks CookieManager, which would load the Android System WebView into the app's process", () => {
    const out = plugin.addNetwork(TEMPLATE);
    const module = out.slice(out.indexOf("internal class SyloWebSocketModule"), out.indexOf("internal class SyloWebSocketPackage"));
    expect(module.length).toBeGreaterThan(1000);
    expect(module).not.toMatch(/Cookie(Manager|Handler)|getCookie|addHeader\("Cookie"/);
    expect(module).toContain(".cookieJar(CookieJar.NO_COOKIES)");
    // listed ahead of the autolinked packages, the list stays mutable for the template's own \`apply\`, and wins whatever the order
    expect(out).toContain("(listOf<ReactPackage>(SyloWebSocketPackage()) + PackageList(this).packages).toMutableList().apply {");
    expect(out).toContain("SyloWebSocketModule::class.java.name, true, false, false, true)");
    expect(out).toContain("if (name == NativeWebSocketModuleSpec.NAME) SyloWebSocketModule(reactContext) else null");
    for (const name of [
      "BaseReactPackage",
      "NativeWebSocketModuleSpec",
      "ReactModuleInfo",
      "ReactModuleInfoProvider",
      "WebSocketListener",
      "ByteString",
      "ConcurrentHashMap",
    ]) {
      expect(out).toMatch(new RegExp(`^import [\\w.]*\\.${name}$`, "m"));
    }
  });

  // The original records a socket only once it opens, so one the app gave up on before that hung until the server ended it, holding a
  // thread and one of the client's 64 calls. CI has no Kotlin, so this reads the steps; the race between an answer and a close was run against the compiled module.
  it("cancels a socket that is closed before it opened, and leaves none open whose answer comes as it is let go", () => {
    const module = readFileSync(`${APP}plugins/sylo-websocket-module.kt`, "utf8");
    const part = (from: string, to: string) => module.slice(module.indexOf(from), module.indexOf(to, module.indexOf(from) + from.length));
    expect(module).toContain("synchronized(opening) { opening[id] = client.newWebSocket(builder.build(), listener) }");
    const close = part("override fun close(", "override fun send(");
    expect(close.indexOf("waiting.cancel()")).toBeGreaterThan(close.indexOf("unopened(id)"));
    expect(close.indexOf("waiting.cancel()")).toBeLessThan(close.indexOf("webSocketConnections[id]"));
    // out of the opening ones and into the open ones under one lock: a close in between would find it in neither
    const open = part("override fun onOpen(", "override fun onClosing(");
    expect(open).toMatch(/synchronized\(opening\) \{ \(opening\.remove\(id\) != null\)\.also \{ if \(it\) webSocketConnections\[id\] = webSocket \} \}/);
    expect(open).toMatch(/if \(!isWanted\) \{\s+webSocket\.cancel\(\)\s+return/);
    expect(part("override fun onFailure(", "override fun onMessage(")).toContain("unopened(id)");
    expect(part("override fun invalidate()", "private fun sendEvent(")).toContain("socket.cancel()");
  });

  it("is the copy of the React Native 0.86.3 module it was made from: a new React Native is read against it again", () => {
    const upstream = readFileSync(
      createRequire(`${APP}x.js`)
        .resolve("react-native/package.json")
        .replace("package.json", "ReactAndroid/src/main/java/com/facebook/react/modules/websocket/WebSocketModule.kt"),
      "utf8",
    );
    expect(createHash("sha256").update(upstream).digest("hex")).toBe("95b2ab11bdaec0fc18e676e3b718588dbf282e6b0c3c7e2b99abab548d40830f");
  });

  it("has no socket in the app that asks for blobs, which the copied module cannot serve (BlobModule casts it to the original class)", () => {
    const files = (readdirSync(`${APP}src`, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
    const blobSockets = files.filter((f) => /binaryType\s*=\s*["'`]blob["'`]/.test(readFileSync(`${APP}src/${f}`, "utf8")));
    expect(blobSockets).toEqual([]);
  });

  it("changes nothing the second time", () => {
    const once = plugin.addNetwork(TEMPLATE);
    expect(plugin.addNetwork(once)).toBe(once);
  });

  it("stops the build for a template it does not know, which would leave the heal out without a word", () => {
    expect(() => plugin.addNetwork("package x\nclass MainApplication {}\n")).toThrow(/template changed/);
    expect(() => plugin.addNetwork(TEMPLATE.replace("PackageList(this).packages", "x"))).toThrow(/PACKAGES_ANCHOR/);
  });
});
