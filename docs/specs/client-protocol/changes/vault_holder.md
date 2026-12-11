# A Vault step says whether a device can answer it

- **PR:** #2206
- **Rules:** 915 (amended in place; no new rule number, no client protocol minor)

Capability `vault_holder`. A browser task's `run_update` that carries `vault: true` may also carry `holder`, a boolean the edge sets: `true` when a full device that can answer the request is connected and synced to your Sylo now (not a browser's companion connection, and of a minor that shows a sign-in), `false` when none is. The edge sets it on every such update and in the sync, and sends a fresh update whenever a full device finishes its sync or its connection ends while a task waits on the Vault, so the value follows the connections for as long as the request is open. `holder` is allowed only with `vault`, and carries nothing of the request, the Vault or the person's devices. A connection that did not say `vault_holder` in its `hello` is sent the update without it.

A client that reads `holder: false` has no quiet window to wait out: nothing connected could be signing in by itself, so a browser's web app says at once "Open Sylo on your phone or Mac to sign in." and that Sylo keeps waiting. The request is not declined or ended by this: it stays open until it is answered, declined with "Not now", or reaches its own clock.
