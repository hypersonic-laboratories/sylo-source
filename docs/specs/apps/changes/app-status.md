# A Hub tool app says how it is doing (`status.say`), and stands `paused` when its day of AI calls is spent

- **PR:** #2564
- **Rules:** 18, 21

Rule 18: every app may call `status.say(text)`, at most once a minute: the first line, without invisible characters, cut to 80 code points, kept in the Sylo's memory only (never in
object storage, the record, the backend or a log), shown on the app's page as the app's words, cleared when the app is removed, held, withdrawn or updated and after 24 hours. It is
never put in a model's prompt. Rule 21: an app whose day of AI calls is spent stands `paused` until the UTC day ends (client protocol, rule 837, capability `hub_says`); `held` and
`off` win over it, and it wins over `failing`. The wire change is one capability, `hub_says` (`docs/specs/client-protocol/changes/hub_says.md`), and no minor.
