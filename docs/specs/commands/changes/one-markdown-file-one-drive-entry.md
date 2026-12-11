# One Markdown file asked for is one entry in the Drive: `sylo files save --doc` keeps a copy only in a folder

- **PR:** #2345
- **Rules:** rule 136 changed in place (`--path` is needed); the help of `sylo files save` and `sylo doc write` says why; no new action, flag or code, no wire change, no client protocol minor, no capability name

**Rule 136.** A document is already an entry of the person's Drive (a Markdown one is a `.md` file there, named from its title), so `sylo files save --doc` with no `--path` keeps nothing and fails `invalid_flag_value` (`That document is already in their Drive, so nothing was kept again.`, hint `Tell them it is there. A copy goes in a folder they asked for, with --path; a new title is sylo doc write --doc with --title.`), whatever `--name` says. Before, a Markdown file asked for could be written twice: a document, and a copy of it a turn later with a name of the model's own, which the Drive listed as a second entry for one file. With `--path` the call is as it was. The summary and description of `sylo files save` say it is for a folder, and `sylo doc write` says a Markdown document is already the file, so no second write is made another way.
