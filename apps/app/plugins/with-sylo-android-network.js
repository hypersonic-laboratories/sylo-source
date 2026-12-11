/**
 * with-sylo-android-network: the phone's HTTP client lets go of a connection that died with the network, instead of waiting on it for ~15 minutes.
 *
 * React Native's HTTP client (OkHttp) keeps its HTTP/2 connections to a host open and multiplexes every next request onto one of them. When the network changes
 * under the app (airplane mode flipped fast, Wi-Fi to cellular), the connection the old address carried is dead but is never told so: the kernel does not reset
 * it, and RN's client has no read timeout and no ping. A request sent down it waits for an answer that cannot come; `fetch`'s abort only cancels that stream and
 * leaves the dead connection in the pool for the next request. Found on a device: the header said "Offline" with the network up until the app was force-stopped,
 * because the health check and the session token (every connection waits on both) were both sent down dead connections (core/chat/connection.ts).
 *
 * The heal belongs in the client, once, for every request the app makes, so it is installed as React Native's own client factory (`OkHttpClientProvider`), keeping
 * its builder (no timeouts, the cookie jar) and adding:
 *
 * 1. A watch on the sockets the client opens. The addresses of each network are tracked (`registerNetworkCallback`). A socket is closed only when its own local
 *    address is gone: the address a network lost (`onLost`) or dropped from its link properties, when no other network still has it. Its streams then fail at
 *    once and the pool drops it. When Wi-Fi joins while cellular is up nothing is closed, since nothing is gone. A socket on an address no network lists (a
 *    464XLAT carrier's IPv4 side) is closed when the default network is lost with no replacement, and otherwise left to the ping below.
 * 2. `pingInterval`: a live HTTP/2 connection is asked every 20 s whether it is still there, and one that does not answer within an interval is closed. This is
 *    the backstop for a connection that dies without the phone's network changing (a NAT that forgot it). One pool of five connections is shared by every client
 *    and drops an idle connection after a minute, so a connection pings about three times after its last request and then is gone; it is not a keep-alive. The
 *    app's WebSocket is built from the same client and is kept without a ping: the connection's own pings (core/chat/connection.ts) are its liveness.
 * 3. One HTTP cache directory for all the clients (OkHttp needs it exclusive to one cache; each client React Native builds would otherwise open its own).
 *
 *
 * The app's WebSocket is React Native's WebSocketModule minus its cookie lookup (sylo-websocket-module.kt). The original asks Android's \`CookieManager\` for the
 * cookies of every address it connects to, and the first ask loads the Android System WebView (TrichromeLibrary and WebViewGoogle, a median 8 MiB of the app's
 * PSS on a real phone, most of the mapping being shared) when the chat opens its socket. The app sends no cookies: its requests and its socket carry their own signed token. Fetch and the image pipeline read the same manager through
 * their cookie jar, so the client's jar is one that holds none (NoCookies).
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update. tools/src/android-network.test.ts holds the
 * shape of what it writes.
 */
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { withMainApplication } = require("expo/config-plugins");

const MARK = "(with-sylo-android-network.js)";

/** How often a live HTTP/2 connection is asked whether it is still there, in seconds (see above). */
const PING_INTERVAL_SECONDS = 20;

const IMPORTS = [
  "import android.net.ConnectivityManager",
  "import android.net.LinkProperties",
  "import android.net.Network",
  "import android.net.NetworkCapabilities",
  "import android.net.NetworkRequest",
  "import android.util.Log",
  "import com.facebook.react.modules.network.OkHttpClientFactory",
  "import com.facebook.react.modules.network.OkHttpClientProvider",
  "import com.facebook.common.logging.FLog",
  "import com.facebook.fbreact.specs.NativeWebSocketModuleSpec",
  "import com.facebook.react.BaseReactPackage",
  "import com.facebook.react.ReactPackage",
  "import com.facebook.react.bridge.Arguments",
  "import com.facebook.react.bridge.NativeModule",
  "import com.facebook.react.bridge.ReactApplicationContext",
  "import com.facebook.react.bridge.ReadableArray",
  "import com.facebook.react.bridge.ReadableMap",
  "import com.facebook.react.bridge.ReadableType",
  "import com.facebook.react.bridge.buildReadableMap",
  "import com.facebook.react.common.ReactConstants",
  "import com.facebook.react.module.annotations.ReactModule",
  "import com.facebook.react.module.model.ReactModuleInfo",
  "import com.facebook.react.module.model.ReactModuleInfoProvider",
  "import com.facebook.react.modules.network.CookieJarContainer",
  "import java.net.URI",
  "import java.net.URISyntaxException",
  "import java.util.concurrent.ConcurrentHashMap",
  "import okhttp3.Cookie",
  "import okhttp3.CookieJar",
  "import okhttp3.HttpUrl",
  "import okhttp3.Request",
  "import okhttp3.Response",
  "import okhttp3.WebSocket",
  "import okhttp3.WebSocketListener",
  "import okio.ByteString",
  "import okio.ByteString.Companion.decodeBase64",
  "import java.io.File",
  "import java.net.InetAddress",
  "import java.net.InetSocketAddress",
  "import java.net.Socket",
  "import java.util.Collections",
  "import java.util.WeakHashMap",
  "import java.util.concurrent.TimeUnit",
  "import javax.net.SocketFactory",
  "import okhttp3.Cache",
  "import okhttp3.ConnectionPool",
  "import okhttp3.OkHttpClient",
];

const WEBSOCKET_MODULE = readFileSync(join(__dirname, "sylo-websocket-module.kt"), "utf8");

const KOTLIN = `
/**
 * No cookies for any request of React Native's HTTP client (fetch, images) ${MARK}. Its own jar reads Android's \`CookieManager\` on every request, and the first
 * read loads the Android System WebView into the app's process. A container, since the image pipeline and fetch each put their own jar into the client's.
 */
internal object NoCookies : CookieJarContainer {
  override fun setCookieJar(cookieJar: CookieJar) {}
  override fun removeCookieJar() {}
  override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {}
  override fun loadForRequest(url: HttpUrl): List<Cookie> = emptyList()
}

/**
 * The phone's HTTP client lets go of a connection that died with the network ${MARK}: React Native's client, plus a watch on the sockets it opens
 * (closed when their address is gone) and a ping on its HTTP/2 connections (a dead one is dropped within two intervals).
 */
internal object SyloNetwork {
  private const val TAG = "SyloNetwork"
  private const val PING_INTERVAL_SECONDS = ${PING_INTERVAL_SECONDS}L
  private const val IDLE_CONNECTION_SECONDS = 60L
  private const val CACHE_BYTES = 10L * 1024 * 1024

  private val sockets: MutableSet<Socket> = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<Socket, Boolean>()))
  private val addressesOf = HashMap<Network, Set<InetAddress>>()
  private var isInstalled = false

  private class Watching(private val inner: SocketFactory) : SocketFactory() {
    private fun <T : Socket> watched(socket: T): T = socket.also { sockets.add(it) }

    override fun createSocket(): Socket = watched(inner.createSocket())
    override fun createSocket(host: String?, port: Int): Socket = watched(inner.createSocket(host, port))
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket = watched(inner.createSocket(host, port, localHost, localPort))
    override fun createSocket(host: InetAddress?, port: Int): Socket = watched(inner.createSocket(host, port))
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket = watched(inner.createSocket(address, port, localAddress, localPort))
  }

  /** The addresses of the networks that are up now. */
  private fun alive(): Set<InetAddress> = synchronized(addressesOf) { addressesOf.values.flatten().toSet() }

  /** Closes the watched sockets that are connected from an address \`isGone\` says is gone. */
  private fun close(isGone: (InetAddress) -> Boolean) {
    val stale = synchronized(sockets) { sockets.toList() }.filter { socket ->
      val local = (socket.localSocketAddress as? InetSocketAddress)?.address
      socket.isConnected && !socket.isClosed && local != null && isGone(local)
    }
    for (socket in stale) {
      try { socket.close() } catch (ignored: Exception) {}
    }
    if (stale.isNotEmpty()) Log.i(TAG, "closed \${stale.size} connection(s) of a network that is gone")
  }

  /** A network is gone: its addresses, unless another network has them too, are no more. */
  private fun forget(network: Network): Set<InetAddress> {
    val before = synchronized(addressesOf) { addressesOf.remove(network) } ?: return emptySet()
    close { it in before && it !in alive() }
    return before
  }

  fun install(app: android.app.Application) {
    if (isInstalled) return
    isInstalled = true
    val cache = Cache(File(app.cacheDir, "http-cache"), CACHE_BYTES)
    val pool = ConnectionPool(5, IDLE_CONNECTION_SECONDS, TimeUnit.SECONDS)
    val watching = Watching(SocketFactory.getDefault())
    OkHttpClientProvider.setOkHttpClientFactory(object : OkHttpClientFactory {
      override fun createNewNetworkModuleClient(): OkHttpClient =
        OkHttpClientProvider.createClientBuilder()
          .cache(cache)
          .connectionPool(pool)
          .socketFactory(watching)
          .cookieJar(NoCookies)
          .pingInterval(PING_INTERVAL_SECONDS, TimeUnit.SECONDS)
          .build()
    })
    try {
      val manager = app.getSystemService(ConnectivityManager::class.java)
      manager.registerNetworkCallback(
        NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(),
        object : ConnectivityManager.NetworkCallback() {
          override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
            val now = properties.linkAddresses.map { it.address }.toSet()
            val before = synchronized(addressesOf) { addressesOf.put(network, now) } ?: return
            val gone = before - now
            if (gone.isNotEmpty()) close { it in gone && it !in alive() }
          }

          override fun onLost(network: Network) {
            forget(network)
          }
        },
      )
      manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
        override fun onLost(network: Network) {
          // no network is the default any more: a socket on an address no network lists (a 464XLAT carrier's IPv4 side) went with it
          forget(network)
          close { it !in alive() }
        }
      })
    } catch (e: Exception) {
      Log.w(TAG, "network changes are not watched: \${e.javaClass.simpleName}")
    }
  }
}
`;

/** The module is found by its name: this package, listed first, is asked before React Native's own list (and \`canOverrideExistingModule\` makes it win in any order). */
const PACKAGE = `
/** React Native's WebSocket module without the cookie lookup ${MARK}. */
internal class SyloWebSocketPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NativeWebSocketModuleSpec.NAME) SyloWebSocketModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      NativeWebSocketModuleSpec.NAME to ReactModuleInfo(NativeWebSocketModuleSpec.NAME, SyloWebSocketModule::class.java.name, true, false, false, true),
    )
  }
}
`;

/** Where the template hands the autolinked packages to React Native. */
const PACKAGES_ANCHOR = /PackageList\(this\)\.packages/;

/** The template's `onCreate` starts with the super call, after which React Native may build its first client. */
const ANCHOR = /(override fun onCreate\(\) \{\n\s*super\.onCreate\(\)\n)/;

function addNetwork(source) {
  if (source.includes(MARK)) return source;
  if (!ANCHOR.test(source))
    throw new Error("with-sylo-android-network: MainApplication's template changed; update ANCHOR in plugins/with-sylo-android-network.js");
  if (!PACKAGES_ANCHOR.test(source))
    throw new Error("with-sylo-android-network: MainApplication's template changed; update PACKAGES_ANCHOR in plugins/with-sylo-android-network.js");
  let out = source
    .replace(PACKAGES_ANCHOR, "(listOf<ReactPackage>(SyloWebSocketPackage()) + PackageList(this).packages).toMutableList()")
    .replace(ANCHOR, `$1    SyloNetwork.install(this) // ${MARK}\n`);
  const lines = IMPORTS.filter((line) => !out.includes(line));
  out = out.replace(/(^package .*\n)/m, `$1\n${lines.join("\n")}\n`);
  return `${out.trimEnd()}\n${KOTLIN}\n${WEBSOCKET_MODULE}\n${PACKAGE}`;
}

module.exports = function withSyloAndroidNetwork(config) {
  return withMainApplication(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-sylo-android-network: MainApplication is not Kotlin");
    c.modResults.contents = addNetwork(c.modResults.contents);
    return c;
  });
};
module.exports.PING_INTERVAL_SECONDS = PING_INTERVAL_SECONDS;
module.exports.addNetwork = addNetwork;
