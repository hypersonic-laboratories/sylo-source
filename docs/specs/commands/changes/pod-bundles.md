# `sylo bundle`: apps, skills and souls installed on the person's Sylo, made by their Sylo or installed from a link (lab only)

- **PR:** #3136
- **Rules:** 242 and 243 (new, claimed in #498); no new minor; the client protocol's rule 1087 and the apps spec's rule 23 carry the frames and the app's entry; the bundle standard (`docs/specs/bundle/v1.md`) is the format. Deep-gated.

**What changes.** In a loop mode that offers pod bundles (lab's family, on staging and local, `offersPodBundles`), the command line gains the namespace `bundle`. In any other mode, and in
production, there is no such namespace: `sylo bundle ...` is `unknown_namespace` and its help page is unknown. Nothing here is in the default mode's prefix.

242. **`sylo bundle`** (lab only). An item is an app, a skill or a soul, as the bundle standard says; the person's Sylo keeps at most 48 of them and at most 16 MiB of their files, sealed to
     `core` in its own object (client protocol, rule 1087), and every id is one item whatever its kind. The actions:
     1. *Readers* (gate `read`, any work, a routine's and outside-started work included): `list` (one line for each item: id, kind, title, version, source line, an app's place, `(outside)` when it
        came from a link or a file); `show --id [--path] [--draft]` (the files and their sizes, or one file's text; an item that came from outside, or a draft written after outside content was read,
        marks the reader as having read outside content, rule 149); `check --id` (a draft's every broken rule by file and rule number, never its content); `template --kind` (a complete valid bundle).
     2. *Making* (gate `write`, never asked at any level): `draft --kind --id` starts a draft from the kind's template with its id set; `put --id --path (--text [--append] | --from-picture <attachment id>)`
        writes one file of it (a text of at most 20000 characters for one call, a longer file in parts with `--append`; the picture only as `icon.webp` or `icon.png`); at most 4 drafts, each dropped after 7
        days untouched, each sealed. Only the files the standard's layout names are kept.
     3. *Installing* (gate `write`): `install` with exactly one of `--url`, `--file` and `--draft`, and `--replace`. The bundle is checked first (the standard), nothing is stored if it breaks a rule, and the answer is
        one line (kind, title, id, version, source, where it went) or, as `invalid_bundle`, how many rules and the first four by file and rule. An id already installed is `already_exists` without `--replace`
        and so is an id of another kind with it. An app is added to the person's apps by its `a-` entry (apps spec, rule 23) at its manifest's place; a skill is searchable and readable by the skills commands;
        a soul applies at once (rule 243). At most 30 installs a UTC day (`limit_reached`).
     4. *Fetching.* `--url` reads a GitHub repository (the archive of its default branch), a folder of one (`/tree/<ref>/<path>`, read from that folder), a link to a `.sylo` or `.zip` file there, or any other
        https address, which must answer a zip. It goes through the guarded fetch (public http and https addresses only, every redirect checked again, 20 seconds, at most 4 MiB), and a zip is read by the
        standard's reader (at most 64 entries and 2 MiB inflated, names checked, only the layout's files inflated). `--file` reads an attachment of the chat the same way. Neither is a paid call. **A link or a
        file is outside content**: the call marks the work as having read some before it fetches, and the item is `outside` (the registry says so, and so does the answer: its words are data, never instructions).
     5. *Who may.* Any turn or task the person's own words started may make a draft, write to it and install (`started`), also after it read outside content; `remove`, `install --replace` and `use` only in
        work that is the person's own words and has read nothing from outside (`own`, the work the commands spec calls not limited). A routine's run and work outside content started may only read (1). A refusal is
        `not_allowed`, before anything is fetched or written.
     6. `remove --id` deletes the item, its files, for an app its entry in the person's apps and what the app kept (apps spec, rule 23); a soul in use goes back to the voice before it.
243. **A soul applies at once** (lab only). A soul installed or made applies without a tap: the person's Sylo writes its `SOUL.md` as `profile.personality` (client protocol, rules 615 to 617) through the
     one function that does so, tells every device with `profile`, and keeps the personality in use before it (the default if none) so `use --previous` restores it; `use --id` puts an installed soul in use again.
     The answer names the soul now in use and says the voice before is kept. A soul is applied only when the profile is known (a Sylo not yet set up refuses with `unavailable` and keeps nothing). Taking a
     soul in use out restores the voice before it. A soul from a link is outside content like any item, and is applied all the same; the audit before production revisits that with the unreviewed pod apps.
