# A pod app's screen calls the pod through one desk, and the person's grants decide what it may use (lab only)

- **PR:** #PR
- **Rules:** 24 and 25 (new, claimed in #498). Deep-gated.

24. **The app API on a pod app** (lab only; no new minor). A pod app's screen reaches its Sylo only through the client protocol's `app_call` (rule 1088); the desk checks, in order, that the account's
    mode offers bundles, the app is installed, the connection's rate (50 a second, 32 under way) holds, the method is one the bundle standard's app API names, the capability it needs is granted (rule 25) and its
    arguments pass their schema, and stops at the first that fails. Then each method is answered by what already exists: `db.*` and `kv.*` by the app's saved items under its record id (the caps of rule 18),
    tables as the manifest declares them, and the generated actions `list`, `get`, `add`, `update`, `remove` and `search` of `app.call` by the same operations; `ai.*` by the metered background call booked under the
    app's record id with the account's guard and the app's day and minute caps (rule 18), every word of it masked of codes, card numbers, passwords and tokens before it leaves; `files.*` by the app's files (rule 18);
    `notify` by the notifier's one boundary for an app's notice; `net.fetch` by the guarded fetch to the origins the manifest lists and the person allowed, checked again at every redirect, GET only, 60 a minute and 2000 a day;
    `host.*` by the person's linked computers through the device host's own ops, as work of the `task` origin that read nothing from outside, to the computer named in `host` or else the one online that lists the
    op. `host.fetch` is a program the edge writes: the address (`http` or `https`, printable ASCII, at most 2048) and each path of `pick` (at most 16, of the form `a.b[].c`) pass their grammars first and reach the program
    only as a JSON string literal, never joined into code. The answer (status, type and body, `pick` applied) is given whole up to 120 KiB: one that fits a `code_exec` output (7000 bytes) comes back in one call; a longer
    one is kept by the program in a private file on that computer (under an unguessable name, deleted after and swept when ten minutes old), read back in slices of 4500 bytes, each a `code_exec` to the same
    computer (device-host rule 103 keeps 8000 bytes of output; rule 13 masks runs of 32 base64url characters, so a slice prints in groups of 24, each led by a dash because base64 of JSON starts `eyJ`, which rule 13 masks as a token), joined, checked against the size and SHA-256 the program printed,
    and its string values masked on the edge as the host masks a result. A body over 120 KiB (or 2 MB read from the network) is `too_large`; a slice that is cut, masked or does not check is `failed`; a body is never
    handed to the app cut. A result goes to the app and into no model's context; logs say method, outcome and duration.
25. **Grants.** An app may use a capability only if the person allowed it for the installed version (client protocol, rule 1089). Grants are kept sealed beside the registry and written only by a device's `app_grant`;
    reading one holds it to the capabilities the installed manifest names, so an update that asks for less keeps the intersection, one that asks for more waits for the person, and removing the app removes its grants.
    `own` methods (`db.*`, `kv.*`, `app.call`) need none; `host.list` needs any `host.*`.
