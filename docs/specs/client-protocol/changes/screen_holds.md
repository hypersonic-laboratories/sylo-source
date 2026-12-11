# The run names the screen that holds its browser

- **PR:** #2442
- **Rules:** 338 and 341 amended in place (`view_open`, `run_update`); capability `screen_holds` (`CAPS`), no new minor and no new rule number; deep-gated

Each running copy of the app has a random id, 16 bytes in base64url (22 characters), made on first use and never shown. With the capability `screen_holds`:

- `view_open` may carry `screen`, that id. A connection that did not say the capability is refused a `view_open` with it (`invalid_frame`). A view whose opener sent none is
  given one the server makes for that connection (random, the same for every such view of one connection), so the hold is still a named screen that is not any other.
- `run_update` carries `heldBy` exactly when it carries `control: "person"`: the screen of the view that holds the task. A hold made before this change, and one from a
  server without it, has `control` and no `heldBy`. It is dropped for a connection that did not say the capability. The client's `Run.heldBy` is set and cleared by every
  `run_update`: an update without `control` clears it.
- When another view takes a held task, the server sends a new `run_update` with the new `heldBy`; when a take is not given while another view still holds the task, it says that
  view's screen again.

The id is words only: it carries no key, no device id and no grant, nothing reads it to decide who may control a task (rule 341 and the box's per-window holders do), and the
server never logs it or sends it to the box.
