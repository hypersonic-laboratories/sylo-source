# A Hub tool app sends the person a notice (`notify`)

- **PR:** #2499
- **Rules:** 15, 18 and 19

Rule 15 adds an eighth use, `notify`, to the uses a manifest may list (`uses` is 0 to 8). Rule 18 adds `notify({title, body})`: the title is 1 to 40 code points and the body 0 to 160, plain, one line each; the app's
name beside them comes from its signed Hub entry, and no link, button, sound, sender, icon or time of the app's own is read. The notice is drawn as the app's name, a colon and the title, then the
body, and a tap opens the person's Tasks, as a task's notice does. The title and body go through the shared app-words cleaner, as every other app text does, so zero-width joiners and variation selectors are removed (a joined emoji is drawn as its parts). An app sends at most 10 a UTC day, all apps 30, one in 5 minutes for each app, and none from 22:00 to 08:00 in the person's zone (UTC where none is known); a refusal is a
`SyloError` whose message is `rate_limited` (followed, as for every refusal of the capability, by ` retry_after=` and the whole seconds to wait where they are known, apps spec rule 18), `too_large` or `unavailable`. Rule 19 says `notify` does not make a tool a write. The sealed notice gains a kind, `app` (the backend API spec, 1.39, rules 108, 109
and 111); the client protocol is unchanged and no capability is added, as no connection carries a notice. A reader that does not know `notify` leaves it out of a grant, so the app is held (rule 21).
