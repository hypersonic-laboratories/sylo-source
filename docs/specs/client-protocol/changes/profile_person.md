# A profile may hold only the person's name

- **PR:** #4261
- **Rules:** 234 amended in place; capability `profile_person` (`CAPS`), no new minor and no new rule number

A person who says their name in chat before your Sylo has a name or a look (an account that skipped Make it yours) leaves your Sylo holding a profile with only what to call them. Your Sylo
used to tell no profile then, so a device that asks "What should I call you?" never heard the answer. With the capability `profile_person`, your Sylo tells that profile as a `profile`
frame whose `name` and `character` are both empty strings and whose `personName` is the name; both empty or both set, and never empty with no `personName`. It is sent in a sync and when
it is kept, and only to a connection that speaks the capability (a connection that does not has the frame left out).

A client shows the name where it asks what to call the person, and does not take the frame as your Sylo's name and look: a device with such a profile is still on the step that names and
dresses your Sylo. A name typed on a device that holds none stands.
