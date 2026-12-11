# Real-edge e2e rig

A merge bar for the live view of a browser task. Nothing here is faked on the Sylo side: the real edge Worker runs under `wrangler dev` (local workerd,
`apps/edge/wrangler.jsonc`, persisted Durable Object state), the real extension is built from the source under test and loaded unpacked into Chrome for
Testing (headless, its own profile), and it is paired through its real pairing. The phone is the app's own code (`ChatStore`, `BrowserViews`,
`handBackFromView`) run under Node, rendering the frames it receives. A scripted model (a local OpenAI-compatible stub the edge points at) starts the
tasks the real way: a chat message, `sylo task start --open --in chrome --url <page>` (waiting) or `--browser` (driven). The test page is served over
https and logs every tap it receives; Chrome's own window list (CDP) is the judge of windows.

It is not part of CI: no `*.test.ts`, nothing under a tsconfig `include`, never run by `pnpm check`. It runs only on a worker of the build fleet that has
Chrome for Testing.

## Run it

    apps/extension/test/real-edge/submit.sh <source> <out-dir> [--cases 1,2,3,4,5,6] [--runs 5] [--waits 40] [--label TEXT]

`<source>` is a worktree path (its HEAD plus uncommitted and untracked files run) or a ref such as `origin/main`. The script overlays this directory
onto a throwaway worktree of the source, commits it there, submits one Hyperfleet job, waits through capacity refusals, and unpacks the evidence.
Run it in the background and wake on its exit; it prints `summary.md` at the end. `RIG_HOST=<worker>` runs it on another worker while the usual one is offline.

## Cases (each is run `--runs` times; a run PASS or FAIL on its own)

1. A waiting task's view: the first picture shows the test page in the page's own shape (aspect within 5% of 1280x800, whatever the phone's stage), the tab's page (`Page.getLayoutMetrics` and `innerWidth x innerHeight @ devicePixelRatio`) is 1280x800 at 1 before watching, while watching, after taking and tapping, and after handing back, and 5 of 5 taps land.
2. Five tasks in a row, Stop each: Chrome's window list is back to baseline, none left that Sylo opened.
3. A held view through 3 real Durable Object restarts: the same view id comes back, no end but the connection's own loss is told, taps land after each.
4. 10 take and hand back cycles while the task sits in a 30 s `wait`: each cycle under 2 s, no lost taps.
5. The phone backgrounded 45 s and back, as `use-chat.ts` and `use-live.ts` do it: the hold is back, or the phone was told clearly it ended.
6. A 40 s outage (extension link and phone cut) plus an object reset while holding: the same hold afterwards, taps land.

6b. Case 6 with the cut order swapped: the extension's link is cut first and the phone's 2 s later, for 12 s, while holding (`--cases 6b`).
11. Both links go silent (`freeze()` on the two proxies, nothing closed) while holding, for each of `--freezes` seconds (default 20,75,150), a task each: the same view id and
    hold afterwards, the hold never false at any 100 ms sample, 5 of 5 taps, the first picture the page's own shape and the tab's page 1280x800 before the freeze, after it, and still so 30 s later.
12. The extension's link is reset every 1.5 s for 21 s and left down; Stop; the link returns (odd runs plain, even runs with an object reset in between): Chrome's windows are back to baseline within 30 s.
13. The same bounce, but the scripted model ends the task by itself (`RIG driveend`).

14. After a link returns (frozen 20 s and 75 s, the phone's link cut, the extension's link cut) the screen says Live within 3 s and every tap after Live lands.
15. A driven task is inside a page open that is slow to answer (`RIG_SLOW_MS`, 24 s by default) when the person taps Watch, once in a new tab and once in the tab it has. The view is offered within 3 s and never refused `chrome_offline`; in the tab it has, the screen says Live within 3 s, and Take control, asked while the open runs, is given within 3 s of the page's commit (the person's hands never meet a call of the task's, browser box rule 20); in a new tab Chrome has no picture until the page commits, so Live is within 3 s of the commit. Once the page has loaded, Take control is given and 3 of 3 taps land on it.
16. A new build is written to the extension's folder while a driven task holds its window: for `RIG_DEFER_MIN` minutes (3 by default; `--set RIG_DEFER_MIN=12` goes past the old 10 minute limit) the worker is not reloaded and says it deferred, the view is live and Take control works; within 150 s of the task letting go of its window the worker reloads.
17. A driven task has two pages open in its window: the phone's view lists exactly those two tabs by their titles (never a tab of the person's own), the second in front; a tab chosen while only watching waits for the person's hands and is in front once they hold the browser; a tab chosen while holding comes to the front; 3 of 3 taps land on each tab's page.
18. A person holds the browser and taps the page: on a healthy link each of 3 taps is answered `landed` within 2 s and is on the page; with the extension's link cut and with both links frozen, taps made one a second from the start of the fault are each accounted for within 2 s (the extension's answer, or the screen no longer taking touches), what the phone says landed did reach the page and what it says did not did not, and after the link is back a tap is answered `landed`. `RIG_FAULTS18` picks the faults.
27. The lost tab: a task waits on the person and goes quiet 150 s, then its extension link is cut 60 s. The tab stays Sylo's (no `idle_close`, no `kept_person_tab` line), and after the quiet and after the cut Watch again gives a picture, Take control is given and one tap lands.
28. The same with the link down 210 s (three idle sweeps). Needs `--set RIG_IDLE_CLOSE_MS=60000`, a rig-only knob that lowers the idle limit in the rig's own build of the worker (the product's is 20 minutes, which the case cannot wait for); the case fails if it is not set.
29. The tab of a waiting task closed by hand through CDP, then Watch again: a live picture of the task's page in a new window, Take control and one tap land. Passes only once the edge reopens the task's page (PR B of the lost-tab work).

30. Three driven tasks started by one chat message (`RIG drive3`), in three Chrome windows, each page alive at once. The app, one screen, streams one task at a time (its lease): three views opened on it stream one, and watched in turn each shows its own page (blue, green, red) as a different picture. Take control of task 1 while tasks 2 and 3 go on (their pages alive, no tap reaches them), a second take while the first is held never makes two holders, hand back, take task 2. Then three screens of the account at once (`Phone.viewer`, each its own connection and lease), one per task: all three stream at once, each its own page, and a take on screen 1 leaves the other two streaming. Then screens 2 and 3 take tasks 2 and 3 while task 1 is still held (the Chrome holds each window on its own): all three held at once, 3 of 3 taps land on each task's own page and none crosses; a fourth screen takes task 1 from screen 1, which is told control moved to another screen, and tasks 2 and 3 stay held.

31. A reported multi-page task. A driven, multi-page task on the rig's org console (the test site's `/org`, `/people` with an Invite dialog and `/licensing` with a Cancel plan button, blue, green and red), played by the
    scripted model (`RIG jack <org url>`): it opens the org page, clicks People, opens the Invite dialog, opens Licensing in a second tab, closes the first tab, switches tabs, and then its window is lost
    (the rig closes it through CDP while the model thinks, so the edge finds it gone on the next call and reopens the task's page). Between steps the model waits 14 s on the page, and the rig acts in those
    waits. Ten times over the run Watch is opened: each gives a picture of the task's current page (told by its field) within 3 s, in the page's own shape, and the view never ends as `window_gone`. At
    three of them (the open Invite dialog, after the switch, the reopened page) Take control is given within 3 s and one tap on the page's pad lands on the current page. The task tab's
    `innerWidth x innerHeight @ devicePixelRatio` is read from Chrome every 500 ms (and the pages report their own every second): one value, 1280x800 at 1 (a tab's first 2 s are listed apart, not judged).
    After Stop Chrome's window list is back to baseline.
    The scripted model also answers the edge's press judge (a press that opens or moves a page is let go; Send invite and Cancel plan are held), and its steps do not count the loop's own `sylo card outcome`
    call that a hand back adds to the chat. The first run's job needs the worker to hold the crypto module built from the same `crypto/` (`~/hf-stack-cache/wasm/<hash>.wasm`; `job.sh` says how to build it when it is
    missing, as an older module fails the phone's pairing).

10. (D4) The first driven task after a FRESH pairing of the Chrome, stage by stage, against a second task on the same pairing. Each run stops the Chrome, makes a
    new profile and pairs the extension again through its popup and the phone's approval (the earlier pairings stay on the account), then, after an idle gap
    (`--gaps`, seconds, cycled by run; the extension's worker is only watched when the gap is under 30 s), starts a driven task by a chat message, then a
    second one. `summary.md` has a table of every stage in ms: pairing (launch, worker, code, approval, Connected, the edge's admission), and per task the message
    to the run, to the scripted model, to the edge's `started`, to its first call to the extension, to the page, to the first picture. The edge's lines are stamped
    with the rig's clock (`@ms` in `edge.log`). At most 7 runs: the protocol's most is 8 linked Chromes, and a 9th pairing is never admitted. It needs no Stripe frames,
    so it does not drive a pay request.

20-26. The sign-in cases (`handover-cases.ts`), a task in the person's Chrome whose page only the person acts on (the stand-in is served as `accounts.example.com`):
    20 idle, the person finishes it in their own Chrome; 21 busy then redirect with the phone holding; 22 the app backgrounded 85 s while the person holds the hand-over (the hold stays,
    no early line, no pictures, the same hold on return); 23 busy for ever and nobody answering (one more ask, then an honest stop); 24 two steps inside one sign-in (a chooser, then
    its consent on the same host) with the phone holding: the task goes on only once the page leaves it; 25 a take the person began on their own, with nothing handed over: the page
    moving on does not take the browser from them; 26 the viewer closed for real: the browser is given back at once.

## The scripted model and what keeps it in step with the loop

`stack/model-script.mjs` answers the edge's model requests so that a chat message starts a task. It keys on what a loop edit does not move: the command tool is the one whose
schema takes a `command`, the person's words are the last user message that opens with `RIG <verb> ` (the loop writes its state block and notes as user messages after it, which is
what broke the first version), and a browser run is told by the `RIGTASK`/`RIGEND`/`RIGTABS`/`RIGSIGNIN`/`RIGSLOW` word in its brief, not by its prompt's wording. A request that
carries those words and that no branch answers is a *miss*: the stub appends it to `RIG_MODEL_MISSES`, replies "Stub did not match: ...", and the rig's `until` fails at once with
"stub did not match" and the request's shape, not after 90 s. `out/logs/model-bodies.jsonl` is the shape of each request that carried tools (roles, tool names, clipped text).

`apps/edge/src/rig-model-script.test.ts` runs in CI (the edge's workerd project): a real chat turn through the edge and the loop for each `RIG` verb, answered by this
script, must be the `sylo task start` the cases wait for; a browser run built from the loop's own prompt must be answered; and a request it cannot answer must be a miss. A loop
edit that moves what the script keys on fails that test, not a rig run.

## What the rig does for itself

- The backend (Postgres and API) and the key-release Worker run beside the edge in one `wrangler dev` session: the extension reads the account's heads from the edge's public heads route (answered through key release) before it serves any view, and refuses without it (`heads_unavailable`).
- Every run starts from Chrome as it was before any task: windows an earlier run left behind are closed first and counted (`windowsClosedBeforeThisRun`), so case 2 judges only its own five tasks.
- A driven task whose first command found no tab to open a page in (Chrome had windows closed under the extension) is started again, up to four times; `startsNeeded` says how many.
- The extension's worker console is kept in `extension-console.log`. Attaching DevTools to the worker keeps it awake, which a real worker is not: an MV3 idle shutdown is not exercised here.
- The first tap of a hold comes 300 ms after the hold is the phone's, as a finger would.

## Known limits

- On a build that wedges the extension (main does, after case 4's stalled hand backs), every later call answers `failed` and the next runs of that case cannot start their task: they are reported as FAIL with the reason, not skipped. A build that does not wedge runs all five.
- No WebRTC in the phone: the person's own Chrome is watched as sealed pictures, which is the only way it is watched.

## Output

`summary.md` (PASS/FAIL per run and timings), `results.json`, `evidence/case<N>-run<R>/` (result.json with every measured number, the edge's own lines
for the run, pictures), `rig.log`, `edge.log`, `logs/` (backend, model stub, scripted-model decisions). Tokens and keys are scrubbed from every log.

## Files

`job.sh` worker side (toolchain, Postgres, backend, model stub; then `main.ts`). `main.ts` entry and summary. `stack.ts` the edge under wrangler, reset
by pid. `phone.ts` the scripted phone. `browser-rig.ts` and `cdp.ts` Chrome and the extension. `site.ts` the tap-logging page. `proxy.ts` the cuttable links.
`cases.ts` the six cases. `stack/` the model stub and its script.

Case 32 (`case32.ts`): the same console driven by a real model in lab mode ("invite user X to the org", within 15 browser steps, no page state three times). It cannot run as a Hyperfleet job (a job takes no environment, and the eval key is never copied to a worker), so it runs on this Mac with `run-local.sh`, the macOS twin of `job.sh`: `cd <checkout> && apps/extension/test/real-edge/run-local.sh --cases 32 --runs 2 --out /private/tmp/<you>/rig-out`. The same script runs any other case with the scripted stub (`--cases 1`). It needs the crypto module at `/private/tmp/cw2/m.wasm` (its hash is checked), mise's node, and Chrome for Testing from helix-workspace's `resolveHeadlessExecutable`; Chrome is always headless, with its own profile and the mock keychain. For case 32 the key comes from `~/.config/evals/sylo-openrouter.env`, is read only by the script, is written once to a mode 600 file in the run's temp dir for wrangler's `--env-file`, and goes away with that dir; the rig's logs scrub it. The run costs are read from the edge's `model.call` lines (`RIG_COST_CAP_USD`, 1.5 a run by default).

## How the rig finds and pairs its Chrome

The extension is found by its id, never its display name (the build is named Sylo, Sylo Staging or Sylo Dev): `buildExtension` writes a throwaway public key into the built manifest as `key`, which fixes the id Chrome gives the unpacked folder, and `startBrowser` waits for the service worker at that id. Pairing is the extension's real one, headless: the popup shows its code and the rig's phone (a second device of a throwaway dev account on the rig's own backend, built on the app's `ApproveCore`) approves it through the backend API. A pairing that ends before it asks fails with the reason the approval screen gave.
