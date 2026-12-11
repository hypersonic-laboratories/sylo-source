# A page job's card shows on its Started chip from the start

- **PR:** #2989
- **Rules:** 172 and 444 amended in place; capability `run_page` (`CAPS`), no new minor and no new rule number; lab only

Since an ask that starts a task stores no first line of its own (the commands spec, `one-message-when-a-task-starts`), a lab page job's card had no message to hang on until the
task's result. With the capability `run_page`:

- `run_start` may carry `page` (a document id, as `artifact` frames name one): the document a page job owns, sent when the run starts and again by every sync while the run
  goes. Only a run the server made a page for has one; it is dropped for a connection that did not say the capability.
- A client keeps it on the run and draws that document's card under the run's Started chip while it holds the reference and no message shown carries it. When the task's result
  carries it, the card is on that message and the chip draws none, so there is one card at any moment. After a reload the message carries it and the chip does not.
- A device that syncs while the job goes is sent the page's `artifact` frame again, since a sync carries references only with the messages that hold them.

Old clients are unchanged: they say no `run_page`, get no `page`, and draw the card with the result as before. The default mode and production send no `page`.
