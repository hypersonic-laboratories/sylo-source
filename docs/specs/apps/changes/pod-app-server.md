# A pod app's code runs on the person's Sylo, on a schedule, with keys the person typed in (lab only)

- **PR:** #3188
- **Rules:** 26 to 29 (new, claimed in #498). Deep-gated.

26. **Server code and who may start a run** (lab only; no new minor). A pod app whose manifest has `server` (bundle standard, rules 40 and 41) runs its named functions in a Dynamic Worker loaded from its `server/**`
    files: no network, no environment and no binding, one isolate for each person, app and bundle hash, 5 s of CPU and 30 s in all a run, at most 64 calls to the pod and 16 `net.fetch`, arguments of at most 64 KiB and
    a result of at most 256 KiB. The code is handed `sylo`, whose every method is a call to the app-call desk (rule 24) as a caller of kind `server`, so the desk's checks and the person's grants (rule 25) hold
    the same for a function as for a screen; `app.call` is a screen's alone. A run begins in one place, `AppRuns.start`, which checks in order that the account's mode offers bundles, the app is installed and
    names the function, and then exactly one of: a client connection of the person is open now, or a routine occurrence is being served under keys the key-release Worker released, for a routine whose sealed record
    names this app and function. Otherwise nothing is loaded and the answer is `not_now`. At most 2 runs an app and 4 a person go at once. A screen starts a run with `app.call` of an action the manifest declares
    that is also a server function. The record of a run (time, trigger, function, outcome, milliseconds, fetches) holds no argument, result or word of the code.
27. **Schedules.** While a connection is open the object's alarm runs each `schedule` entry of an app the person allowed `background` when it is due (an interval since the app's last run of that function, 15 minutes at
    least; or a time of day in the person's zone), at most 96 runs a day for an app. While every device is closed an entry runs only as a routine the person signed: when `background` is granted the pod opens one routine
    card for each entry, through the routines desk, the same card, frames and signing as any routine, with the title "<app title>: <function>" and instructions in plain words naming the places the app can reach. An interval
    becomes every multiple of it from 00:00 (30 minutes at least, key release allowing 48 times a day); `at` and `days` are copied. The routine's sealed record names `{app, run}`, which no command or model can set;
    a run of it calls the function instead of the model, posts nothing to the conversation, and the released keys are dropped as for any run. A routine of an app is listed, paused and stopped like any, counts toward the
    routines' most, cannot be changed by the model, and is stopped when the app is removed, is no longer allowed `background`, or no longer has the entry.
28. **Keys.** An app declares keys (bundle standard, rule 42); the person types each into the app's Keys sheet on a device, and a full device's `app_secret_set` (client protocol, rule 1090) seals it to `core`, one value for
    each app and key. Only that frame, `app_secret_clear` and `keep` (below) write one, and `net.ts` is the only code that reads one. `net.fetch` may carry a marker `{$secret, prefix, suffix, pick}` in a header, and for a key
    that says `body` in a JSON or form body, never in the address; the request goes only if the key is declared and set and the address's origin is one the key lists, otherwise nothing is sent and the app is told
    `not_allowed`. With a key in play, or any method, header or body of the app's own, no redirect is followed. Every place the answer could echo a value (body and type, in its raw, base64, URL-encoded and JSON-escaped forms)
    is replaced by `[secret]` before the app sees it, and `keep` takes new values out of a JSON answer into declared keys (a path of a JSON key too), whose origins include the address, and shows `[kept]` in their place.
    Words an app sends the model that hold a key's value are refused before they leave.
29. **Webhooks.** Not in this version: a server run is started only by a screen, an open connection's schedule or a signed routine.
