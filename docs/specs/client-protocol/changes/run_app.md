# The app a task is making shows in the chat

- **PR:** #3571
- **Rules:** 172 amended in place; capability `run_app` (`CAPS`), no new minor and no new rule number; lab only

A task that makes an app (lab) used to leave a plain "Started: ..." chip, and the person could not tell from the chat whether an app was coming, was in, or had failed. With the
capability `run_app`:

- `run_start`, `run_update` and `run_end` may carry `app: { id?, state, why? }`. `state` is `building` (the task's draft is open, or an app was asked for and no draft is open yet),
  `installed` (the app is among the person's apps; `id` is its record id, `a-...`) or `failed` (the task ended with none; `why` is one line the server wrote). It is dropped for a
  connection that did not say the capability.
- The server sends it when the state changes, in the `run_start` of a sync while the run goes, and in the `run_end` of the task.
- A client keeps the latest `app` on the run (an update with none leaves it) and draws the app in place of the task's chip: its tile and name with "Building...", "Installed" and an
  Open that goes to `/apps/<id>`, or "Couldn't install" with the reason, which opens the task.

Old clients are unchanged: they say no `run_app`, get no `app`, and draw the chip as before. The default mode and production send no `app`.
