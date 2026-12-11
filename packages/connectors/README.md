# @sylo/connectors

The connector framework: what a provider is, how an account of it is connected, and how a command reaches it without ever holding its token. It
runs on Workers, Node and the apps alike. The contract is [`docs/specs/connectors/v1.md`](../../docs/specs/connectors/v1.md); the commands spec
(rules 44 to 46) says what a handler sees, and the client protocol (rules 102 to 110) what a device and your Sylo say.

| Module | Holds |
|---|---|
| `definition` | `ProviderDefinition` and its check (`checkProvider`, operation `check_provider`), levels (`grantedLevel`, `levelAllows`), and the names of a provider's client in the edge's configuration (`clientSettingNames`) |
| `entry` | `ConnectorEntry` and `ComposioBinding` (spec rules 41 to 45): the backends a connector can use, `native` (our own client) and `composio` (Composio holds the grant), checked by `checkConnector` (operation `check_connector`); which backend new connections use (`chooseBackend`, operation `choose_backend`, from `CONNECTOR_<ID>`) |
| `permissions` | A connection's permissions (spec rules 85 to 92): the classes a connector offers (`offeredClasses`), those the person allows (`allowedClasses`, operation `allowed_classes`) and those its grant covers (`coveredClasses`); the gate (`permits`); the checks of a change (`changePermissions`, operation `change_permissions`) and of a raise's action object (`checkPermissionsAction`, operation `check_permissions_action`), and the fields a device writes into one (`permissionsActionFields`) |
| `allowlist/` | One module of data per connector: its entry, Gmail's today. `composio-managed.json` is the recorded list of toolkits Composio has a managed OAuth app for, refreshed by hand from its docs, never on a timer |
| `providers` | The connector table (`CONNECTORS`, `connectorFor`, `connectorsServing`) and the provider table of its native definitions (`PROVIDERS`, `providerFor`, `providersServing`); `connectorTable` builds one for tests |
| `consent` | The consent URL your Sylo sends (`consentUrl`, operation `consent_url`, with PKCE's challenge) and the check a device runs before it opens one (`checkConsent`, operation `check_consent`) |
| `oauth` | The token endpoint: the code exchange, a renewal, a revocation |
| `connection` | `ProviderConnection`: one connection made for one call, which attaches the access token only for the provider's `api` origins, follows no redirect, and renews the token itself |
| `composio` | `ComposioConnection`: the same for a connection whose grant Composio holds, sending the provider's request through a `ComposioProxy` (the edge's Composio adapter, `apps/edge/src/connectors/composio/`, spec rules 57 to 65) for exactly the account its record names; `ComposioTools` and `ToolRequest` for Composio's tools; `NO_COMPOSIO` where none is set |
| `form` | The URL Standard's form serializer and parser, written out so every runtime writes and reads a consent URL alike |
| `testing` | A fake provider (`FAKE_PROVIDER`, `FAKE_CONNECTOR` with both backends, `FakeProviderServer`) for tests: its authorization server and API in memory, handing out canary tokens. Given a real definition, a test client and an API to answer with, it stands in for that provider: a fake Google with `GMAIL`, `FAKE_GMAIL_CLIENT` and `@sylo/cli/testing`'s `FakeGmail`. A fake Composio (`FakeComposio`, `FAKE_COMPOSIO_KEY`): its API's connected accounts, auth configs, tools and proxy, which forwards to a fake provider with a canary credential of its own; failures and account states on demand, and stricter than Composio where our rules are (it refuses a call naming no account or user, a proxied `Authorization`, an endpoint off the toolkit's origins, a tool call without `version`) |

Your Sylo (`apps/edge/src/connectors/`) runs the flows with these: it makes the state and verifier, serves the callback, exchanges the code,
seals the tokens in the account's `connection` record, and builds `ctx.connectors` for handlers. The app (`apps/app/src/core/connect/`) makes
sure the account's key bundle has an epoch of `connectors`, sends the sub-intent and `connect_account`, checks the consent URL, opens the
provider's page, and lists the person's connections from their records. Neither changes when a provider is added.

## Adding a connector

A new provider is its definition, a row in the table, its scopes per level, its client in each environment, and the commands of its namespace.
Nothing in the framework, the edge, the app, the client protocol or the commands spec changes.

1. **The entry** (`src/allowlist/<id>.ts`, added to the table in `src/providers.ts`): a `ConnectorEntry` (spec rule 42) with `native`, a
   `ProviderDefinition` with every member of the spec's rule 1, and, for Composio, its `composio` binding (rule 43): the toolkit, a pinned
   `version`, `managed` only where `composio-managed.json` lists the toolkit, the levels, and `via`. `src/entry.test.ts` checks every entry.
   The edge's `CONNECTOR_<ID>` picks the backend of new connections: unset is `native` where the entry has it. The definition's members:
   - `id`: a name, which records, frames and the client's settings use (`example-mail` gives `EXAMPLE_MAIL_CLIENT_ID`).
   - `client`: `confidential` when the provider gives our client a secret (the edge holds it), `public` when it doesn't; a public client
     always takes PKCE. Take PKCE (`pkce: true`) whenever the provider offers it.
   - `authorize`, `token` and, when the provider has one, `revoke`: https URLs with no query. Without `revoke`, the app tells the person that
     removing the account leaves the grant at the provider until they remove it there.
   - `params`: what the provider needs on top of the consent URL's own parameters to answer a refresh token (Google's `access_type=offline` and
     `prompt=consent`).
   - `refresh`: `standard`, `rotating` (each renewal answers a new refresh token, which replaces the old) or `none`.
   - `api`: the only origins the access token is ever sent to. A handler's request for any other is refused.
   - `account`: reads the account's stable `subject` and its `label` (how the person knows it, such as an email address) from the token
     endpoint's answer, or from one call to an `api` origin. `idTokenAccount` (from `src/account.ts`) reads an OpenID Connect ID token's `sub`
     and `email`.
2. **The table row**: add the entry to the table in `src/providers.ts`, and its rows to the spec's rule 7 and 46 tables with its full
   definition and binding beside Gmail's (rules 28 and 50). That is a minor version of the spec: its header, the vector file's `version`, a
   row in its change log.
3. **Scopes per level** (`scopes`): `read` always, and `draft` and `act` when the provider can tell them apart from `read`. Each level's scopes
   hold every scope of the levels below it (`check_provider` refuses `scopes_not_nested`). An action needs `read` for a `read` gate, `draft`
   for `write` and `act` for `consequential` (commands spec, rule 44). Ask for no more than the namespace's actions use.
4. **The client and who sets it**, in each environment:
   - Make an OAuth client at the provider whose only redirect URI is that environment's callback: `https://edge.staging.sylo.im/oauth/callback`
     on staging, `http://127.0.0.1:8787/oauth/callback` locally.
   - `<ID>_CLIENT_ID` is a plain var: it goes in `apps/edge/wrangler.jsonc`, in the environment's `vars`, through a pull request.
   - `<ID>_CLIENT_SECRET`, for a confidential client, is a Worker secret, which only the code owner sets, with `wrangler secret put`
     ([`docs/ops/secrets.md`](../../docs/ops/secrets.md), "OAuth client secrets"). Give it its row there in the same change.
   - Locally both go in `apps/edge/.dev.vars`. A provider whose client isn't set in an environment can't be connected there:
     `connect_account` ends `failed` with `unknown_provider`.
5. **Its commands and their gates**: the namespace in `packages/cli` (the connectors lane's, as `docs/OWNERSHIP.md` lists it), registered in
   `src/namespaces/catalog.ts` with its lane. `sylo mail` is the worked example: `mail.ts` holds the definitions and handlers, `gmail.ts` the
   provider's requests and how it reads the answers, `mime.ts` the message a send writes.
   - A handler asks `call.ctx.connectors.connection({ namespace, level, account }, call.signal)` for a connection (`account` is the label its
     `--account` flag names), checks its `provider` is one it serves, then sends `connection.call({ method, url, headers, body }, call.signal)`:
     the URL on one of the provider's `api` origins, never with an `Authorization` header of its own.
   - It turns the provider's answer into a result in its own words: an answer is outside content. A failure is a status turned into our own
     code and words (`not_found`, `not_allowed`, `limit_reached`, `unavailable`), never the provider's text. `ctx.connectors` fails with the
     spec's codes (`declined`, `unavailable`, `not_connected`, `several_accounts`, `level_too_low`); handlers pass them on as they are.
   - A consequential action (`defineConsequential`) builds its action object from its flags alone, checking every recipient before any card
     opens, and carries it out from the approved object alone (commands spec, rules 37 to 43), asking for exactly the approved account:
     `connection({ namespace, level: "act", connection: action.connection })`. Where the provider takes no idempotency key, a request that may
     have gone out (a thrown call other than `not_connected`, a 5xx) fails `interrupted` and is never sent again.
   - The namespace's line in `sylo help` sits in every prompt: keep its summary short (the index's size is checked in `catalog.test.ts`), run
     `pnpm prompt:measure` before adding a namespace, and pin each action's help page (`vitest -u` writes `__snapshots__/help/`).
6. **Vectors**: a `check_provider` case for the new definition in `docs/specs/connectors/v1.vectors.json`, and a `consent_url` case when its
   `params` or PKCE differ from Gmail's. `src/providers.test.ts` checks that every definition in the table passes `checkProvider`.
7. **Try it locally**: the edge, the backend and the web app on your machine ([`README.md`](../../README.md)), with the client's id and secret
   in `apps/edge/.dev.vars`, and a test account at the provider. Sign in to the web app at `http://localhost:8081`, open **Settings →
   Connected accounts**, and connect. In tests, run the flows against `FakeProviderServer` instead, in workerd for your Sylo's side
   (`apps/edge/src/connectors/connectors.test.ts` shows how): no test reaches a real provider. Test the commands against a fake of the
   provider's API: on Node through `fakeConnectors` (`packages/cli/src/namespaces/mail.test.ts`), and in workerd from connecting to an
   approved send, with the provider's test client in the test bindings of `apps/edge/vitest.config.ts`
   (`apps/edge/src/connectors/mail.test.ts`).
