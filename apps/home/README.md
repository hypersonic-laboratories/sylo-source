# apps/home

Your Sylo on the person's own computer: the edge's own `Sylo` class, built from the same commit, running in
[workerd](https://github.com/cloudflare/workerd) with its storage in folders on that computer's disk.

- `src/build.ts` bundles the edge's home Worker (`apps/edge/src/at-home/main.ts`) with the edge's aliases and compatibility settings into
  `home-worker.js` and the crypto core's module, and writes `config.capnp` beside them: `pnpm --filter @sylo/home build -- --out <folder>
  --environment <staging|production> [--system <darwin|win32>]` (this computer's system by default). A desktop release builds it for its channel's
  environment and each system on Linux: Windows' setup puts it beside the app, and the Mac's app carries it in `Contents/Resources/home`, sealed by its signature. A desktop build
  without it takes no Sylo in.
- `src/image-sandbox/` is the picture engine, built by `buildImageSandbox` into two files of the bundle that the configuration hands to the runtime's loader: ImageMagick compiled to
  WebAssembly behind our own header check, with no keys and no network. Nothing in `apps/edge` imports the library, so it never reaches the cloud's Worker.
- `src/config.ts` generates that configuration. It holds no path, port or secret: the desktop app's background process passes the folders,
  the keeper's address (its unix socket, or a port on 127.0.0.1) and a loopback port on workerd's command line (`homeArgs`).
- The build also carries the environment's plain settings for connecting accounts, copied from the edge's `wrangler.jsonc` (`edgeConnectSettings`):
  the callback, the return addresses, each provider's client id, each connector's backend and Composio auth configs. A setting named as a
  secret, a key or a token is refused when the configuration is written; the client's secret is the gateway's (connectors spec, rule 109).
- What runs inside the object at home is Worker code, in `apps/edge/src/at-home/`, tested in workerd with the rest of the edge: the records
  and blobs kept in its own storage, the keeper's client, the tunnel to the relay (`tunnel.ts`), the channels it carries (`channels.ts`,
  `channel-records.ts`), the gateway every paid call goes through (`gateway-client.ts`, with the metered layer's side in
  `apps/edge/src/model/home-gateway.ts`), the relay's mailbox (`mailbox.ts`) and the agent's notices (`runtime.ts`).
- The edge the tunnel opens to is the build's: its environment's for `--environment staging` or `production`, and a local build names its own with
  `--edge <origin>`. Only the tunnel's own service may reach it; every other request of the runtime's reaches public addresses alone.
- `src/proofs.ts` proves, on the pinned workerd binary (wrangler's, which the Workers test pool runs too), what a home relies on workerd for off Cloudflare: storage and alarms on disk across
  a restart, hibernatable sockets, `blockConcurrencyWhile`, a unix-socket service (a loopback one on Windows), a writable folder nothing escapes,
  and egress to public addresses only. `src/boot.test.ts` runs the built bundle itself.

`src/proofs-hub-app.test.ts` proves, on the pinned binary, that a Hub tool app runs under the home's own configuration with no Cloudflare account: workerd's Dynamic Worker loader
(the `LOADER` binding), the edge's real sandbox, the published meeting-notes bundle, its AI leaving by the keeper, no network for the app, and an isolate that is the person's own (two people never share one).
`src/runtime-hub-app.test.ts` runs the same through the home's own bundle with a phone chatting: the model's call of the tool, the app's AI leaving by the gateway, a withdrawn app deleted from the record, and a plain refusal where the runtime has no loader.

The tests run in Node (`home (node)`): they start workerd processes as a computer would. `src/runtime-chat.test.ts` and
`src/runtime-tunnel.test.ts` run the built bundle end to end, with the keeper on the bridge's unix socket, a stand-in edge
(`src/fixtures/pipe-relay.js`) that passes the tunnel to the test, which plays the relay and the gateway, and a phone opening a channel as
the app does (`src/test-runtime.ts`). `src/runtime-connectors.test.ts` connects Gmail, Calendar and Outlook through Composio the same way,
with the test's gateway in front of the connectors' fake Google. `src/proofs-tunnel.test.ts` proves what the tunnel relies on workerd for: an object that holds a quiet
outbound socket is kept, and a connection it accepted itself as a tagged WebSocket pair is carried through it.

## On Windows

The same suite runs on Windows, with these differences in what workerd does there:

- **The keeper is on a loopback port.** workerd refuses a unix socket or a named pipe the first time it parses one, so `homeArgs` takes `{ port }`
  and the tests' keeper uses it (`listenKeeper`, the one place that chooses). A loopback port has no folder's permissions around it: any process on
  the computer can connect.
- **`trustBrowserCas` is the computer's ROOT store; workerd carries no CAs of its own.** Windows fills that store one root at a time, when one of its
  own clients first meets a site that needs it, and workerd isn't one of those clients, so a root not fetched yet fails with `TLS peer's certificate is
  not trusted`, as example.com's (`AAA Certificate Services`) did on a computer that had never met it, and as the edge's could on a new one. So a build on
  Windows names the roots its Node carries as `trustedCertificates` too (`rootsFor`), and a root the person's company added to Windows still counts. Those
  roots change with an app update.
- **SQLite refuses a database path over 251 characters** (`SQLITE_CANTOPEN`, on the object's first use, not at start): it leaves room for `-journal`
  under Windows's 260. A `.sqlite` file's path is the objects' folder and 93 more, so that folder can be at most 158.
- **A path is `C:\a` or `C:/a`.** workerd refuses `\\?\C:\a`, the form Rust's `canonicalize` returns.
- **Stopping is a hard kill.** Node's SIGTERM ends workerd at once, with nothing waited for; storage survives it (the proofs restart on it).
