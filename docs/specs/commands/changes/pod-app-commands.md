# Sylo runs the actions of the person's bundle apps, one namespace for each (lab only)

- **PR:** #3174
- **Rules:** 242 amended in place; no new rule number, no new minor. Deep-gated.

242 gains two readers and a namespace for each installed app. `sylo bundle actions --id` (gate `read`) lists an installed app's actions from its manifest: the generated `list`, `get`, `add`, `update`,
`remove` and `search` of each table it declares, with `--table`, `--id`, `--row` and `--changes` (JSON), `--q` and `--limit`, and the actions the manifest lists itself with their arguments.
`sylo bundle find --words` looks through the installed apps' ids, titles and actions for the words. While bundles are offered, each installed app is also a namespace named for its id, with an action for
each of those, like a Hub tool app's: they are not listed in this spec's tables. An action is `write` when its manifest says so and `read` otherwise, so the limits of rule 37 apply to a write as to any other;
it runs through the same desk the app's screen calls through (apps spec, rule 24; `app.call`), as a caller that is the work, so the screen and Sylo do the same operations, and what it answers is the app's own
data, which marks the work as having read outside content (as a Hub app's answer does). The prompt's index spends nothing on them but the ids in the one capped line of apps. A message that names an installed
app by its id or title is told, after the message, to read `sylo bundle actions --id` for it.
