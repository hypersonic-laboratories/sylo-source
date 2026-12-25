// Copy of React Native's WebSocketModule minus its cookie lookup and blob content handlers (the original class is final). Text and
// arraybuffer sockets only: BlobModule casts the module to the original class, so binaryType "blob" would crash. It also cancels a socket closed before it
// opened, which the original leaves waiting for the server. An RN upgrade re-reads it (android-network.test.ts).
@ReactModule(name = NativeWebSocketModuleSpec.NAME)
internal class SyloWebSocketModule(context: ReactApplicationContext) :
    NativeWebSocketModuleSpec(context) {

  private val webSocketConnections: MutableMap<Int, WebSocket> = ConcurrentHashMap()

  /** Sockets whose upgrade has no answer yet: OkHttp's `close` only queues a frame on one, so letting go of it takes a `cancel`. Read and written under its own lock. */
  private val opening = HashMap<Int, WebSocket>()

  /** Takes the socket out of those still opening: null when it opened, failed or was let go of already. */
  private fun unopened(id: Int): WebSocket? = synchronized(opening) { opening.remove(id) }

  override fun invalidate() {
    val waiting = synchronized(opening) { opening.values.toList().also { opening.clear() } }
    for (socket in waiting) {
      socket.cancel()
    }
    for (socket in webSocketConnections.values) {
      socket.close(CLOSE_GOING_AWAY, null)
    }
    webSocketConnections.clear()
  }

  private fun sendEvent(eventName: String, params: ReadableMap) {
    val reactAppContext = reactApplicationContext
    if (reactAppContext.hasActiveReactInstance()) {
      reactAppContext.emitDeviceEvent(eventName, params)
    }
  }

  override fun connect(
      url: String,
      protocols: ReadableArray?,
      options: ReadableMap?,
      socketID: Double,
  ) {
    val id = socketID.toInt()
    val okHttpBuilder =
        OkHttpClientProvider.getOkHttpClient()
            .newBuilder()
            // no cookie jar: the app signs its own requests, and the system jar lives in the WebView
            .cookieJar(CookieJar.NO_COOKIES)
            .connectTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MINUTES)

    okHttpBuilder.pingInterval(0, TimeUnit.SECONDS)

    val client = okHttpBuilder.build()

    val builder = Request.Builder().tag(id).url(url)

    var hasOriginHeader = false

    if (options?.hasKey("headers") == true && options.getType("headers") == ReadableType.Map) {
      val headers = checkNotNull(options.getMap("headers"))
      val iterator = headers.keySetIterator()

      while (iterator.hasNextKey()) {
        val key = iterator.nextKey()
        if (ReadableType.String == headers.getType(key)) {
          if (key.equals("origin", ignoreCase = true)) {
            hasOriginHeader = true
          }
          builder.addHeader(
              key,
              checkNotNull(headers.getString(key)) { "value for name $key == null" },
          )
        } else {
          FLog.w(ReactConstants.TAG, "Ignoring: requested $key, value not a string")
        }
      }
    }

    if (!hasOriginHeader) {
      builder.addHeader("origin", getDefaultOrigin(url))
    }

    if (protocols != null && protocols.size() > 0) {
      val protocolsValue = StringBuilder("")
      for (i in 0..<protocols.size()) {
        val v = protocols.getString(i)?.trim()
        if (!v.isNullOrEmpty() && !v.contains(",")) {
          protocolsValue.append(v)
          protocolsValue.append(",")
        }
      }
      if (protocolsValue.isNotEmpty()) {
        protocolsValue.replace(protocolsValue.length - 1, protocolsValue.length, "")
        builder.addHeader("Sec-WebSocket-Protocol", protocolsValue.toString())
      }
    }

    val listener =
        object : WebSocketListener() {
          override fun onOpen(webSocket: WebSocket, response: Response) {
            // one step, so a close always finds the socket in one of the two; in neither, it was let go of while its answer was on the way
            val isWanted = synchronized(opening) { (opening.remove(id) != null).also { if (it) webSocketConnections[id] = webSocket } }
            if (!isWanted) {
              webSocket.cancel()
              return
            }
            val params = buildReadableMap {
              put("id", id)
              put("protocol", response.header("Sec-WebSocket-Protocol", ""))
            }
            sendEvent("websocketOpen", params)
          }

          override fun onClosing(websocket: WebSocket, code: Int, reason: String) {
            websocket.close(code, reason)
          }

          override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            val params = buildReadableMap {
              put("id", id)
              put("code", code)
              put("reason", reason)
            }
            sendEvent("websocketClosed", params)
          }

          override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            unopened(id)
            notifyWebSocketFailed(id, t.message)
          }

          override fun onMessage(webSocket: WebSocket, text: String) {
            val params = Arguments.createMap()
            params.putInt("id", id)
            params.putString("type", "text")

            params.putString("data", text)
            sendEvent("websocketMessage", params)
          }

          override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            val params = Arguments.createMap()
            params.putInt("id", id)
            params.putString("type", "binary")

            val text = bytes.base64()

            params.putString("data", text)

            sendEvent("websocketMessage", params)
          }
        }

    // held while the call starts: its answer comes on another thread, and must find the socket already here
    synchronized(opening) { opening[id] = client.newWebSocket(builder.build(), listener) }
  }

  override fun close(code: Double, reason: String?, socketID: Double) {
    val id = socketID.toInt()
    val waiting = unopened(id)
    if (waiting != null) {
      // the failure this makes tells JS it is closed, as a browser does for a socket closed before it opened
      waiting.cancel()
      return
    }
    val client = webSocketConnections[id]
    if (client == null) {
      // WebSocket is already closed
      // Don't do anything, mirror the behavior on web
      return
    }
    try {
      client.close(code.toInt(), reason)
      webSocketConnections.remove(id)
    } catch (e: Exception) {
      FLog.e(ReactConstants.TAG, "Could not close WebSocket connection for id $id", e)
    }
  }

  override fun send(message: String, socketID: Double) {
    val id = socketID.toInt()
    val client = webSocketConnections[id]
    if (client == null) {
      // no open socket for this id: report it to JS as failed and closed
      var params = buildReadableMap {
        put("id", id)
        put("message", "client is null")
      }
      sendEvent("websocketFailed", params)
      params = buildReadableMap {
        put("id", id)
        put("code", 0)
        put("reason", "client is null")
      }
      sendEvent("websocketClosed", params)
      webSocketConnections.remove(id)
      return
    }
    try {
      client.send(message)
    } catch (e: Exception) {
      notifyWebSocketFailed(id, e.message)
    }
  }

  override fun sendBinary(base64String: String, socketID: Double) {
    val id = socketID.toInt()
    val client = webSocketConnections[id]
    if (client == null) {
      // no open socket for this id: report it to JS as failed and closed
      var params = buildReadableMap {
        put("id", id)
        put("message", "client is null")
      }
      sendEvent("websocketFailed", params)
      params = buildReadableMap {
        put("id", id)
        put("code", 0)
        put("reason", "client is null")
      }
      sendEvent("websocketClosed", params)
      webSocketConnections.remove(id)
      return
    }
    try {
      val decodedString = checkNotNull(base64String.decodeBase64()) { "bytes == null" }
      client.send(decodedString)
    } catch (e: Exception) {
      notifyWebSocketFailed(id, e.message)
    }
  }

  fun sendBinary(byteString: ByteString, id: Int) {
    val client = webSocketConnections[id]
    if (client == null) {
      // no open socket for this id: report it to JS as failed and closed
      var params = buildReadableMap {
        put("id", id)
        put("message", "client is null")
      }
      sendEvent("websocketFailed", params)
      params = buildReadableMap {
        put("id", id)
        put("code", 0)
        put("reason", "client is null")
      }
      sendEvent("websocketClosed", params)
      webSocketConnections.remove(id)
      return
    }
    try {
      client.send(byteString)
    } catch (e: Exception) {
      notifyWebSocketFailed(id, e.message)
    }
  }

  override fun ping(socketID: Double) {
    val id = socketID.toInt()
    val client = webSocketConnections[id]
    if (client == null) {
      // no open socket for this id: report it to JS as failed and closed
      var params = buildReadableMap {
        put("id", id)
        put("message", "client is null")
      }
      sendEvent("websocketFailed", params)
      params = buildReadableMap {
        put("id", id)
        put("code", 0)
        put("reason", "client is null")
      }
      sendEvent("websocketClosed", params)
      webSocketConnections.remove(id)
      return
    }
    try {
      client.send(ByteString.EMPTY)
    } catch (e: Exception) {
      notifyWebSocketFailed(id, e.message)
    }
  }

  private fun notifyWebSocketFailed(id: Int, message: String?) {
    val params = buildReadableMap {
      put("id", id)
      put("message", message)
    }
    sendEvent("websocketFailed", params)
  }

  override fun addListener(eventName: String): Unit = Unit

  override fun removeListeners(count: Double): Unit = Unit

  companion object {
    private const val CLOSE_GOING_AWAY = 1_001

    private fun getDefaultOrigin(uri: String): String {
      try {
        val requestURI = URI(uri)
        val scheme =
            when (requestURI.scheme) {
              "wss" -> "https"
              "ws" -> "http"
              "http",
              "https" -> requestURI.scheme
              else -> ""
            }

        val defaultOrigin =
            if (requestURI.port != -1) {
              "$scheme://${requestURI.host}:${requestURI.port}"
            } else {
              "$scheme://${requestURI.host}"
            }

        return defaultOrigin
      } catch (e: URISyntaxException) {
        throw IllegalArgumentException("Unable to set $uri as default origin header")
      }
    }
  }
}
