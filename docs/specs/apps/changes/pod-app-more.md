# A pod app starts tasks, posts to the chat, calls another app, and reads and writes the person's journal, Mepedia pages and Drive (lab only)

- **PR:** #3215
- **Rules:** 24 amended in place; no new rule number. Deep-gated.

24 gains these methods, each behind its own capability that the person grants (rule 25) and the bundle standard's rule 12 names, in the same order of checks. `sylo.task {brief, title?}` starts a background task through the
path the person's own tasks take, as work of the app: it is limited as work started from outside (nothing in it passes for the person's own words, its Sparks and the Drive bytes it keeps are the app's, at most
20 a day), and `task.status {id}` says only whether a task this app started is running, waiting, done, failed or stopped. `chat.post {text}` puts one message of at most 600 characters in the main thread
that begins with the app's title and is marked as carrying outside words (10 a day). `apps.call {app, action, args}` runs a declared action of another installed app, as that app, only when the person allowed that
app; server code may not call it. `journal.list {from, to, limit?}` reads items under the person's own sensitive floor and left-out topics; `journal.write {ask, done}` is one line shown as written by the app
(20 a day). `mepedia.list` and `mepedia.get {address}` read the person's pages. `drive.list`, `drive.search`, `drive.read` (words, or `bytes: true` up to 150 KiB), `drive.write`, `drive.mkdir` and
`drive.move` reach the person's own Drive, never another app's own files: `drive.write` saves a real Drive file counted as Drive storage, and each is held to the folders the grant names, by whole folder names, so
`Taxes` never reaches `Taxes2`; a grant with no folders holds the whole Drive. The Drive has no locked or private folder today; a later one is left out of any grant that names no folder for it. Each app keeps a list of what
it did (method, time and whether it went through, never an argument or a result) for its detail page.
