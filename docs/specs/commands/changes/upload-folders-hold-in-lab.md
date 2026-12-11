# In lab, a file of their computer that the person did not name goes in a page only from a folder that lets their Sylo see it

- **PR:** this one
- **Rules:** 131 amended in place (step 2: part 1 of a `--mac-file` path the person did not name carries `folders`, and its `not_allowed` is worded as `files-share`'s); no new rule, code, op, flag or frame member, no client protocol minor, no capability; the device-host spec unchanged; deep-gated (the person's files)

A mode with no gates (lab) puts a `--mac-file` in a page without the person having named it (rule 131's "Whose choice a file is" is not applied there). The device-host spec's rule 99 reads a file in any folder unless part 1 says `folders`, because the path the command line sends is one the person typed. A path they did not name is no such path, so their folder settings were never read, and a file in a folder they set to see Deny for their Sylo was put in the page.

Now part 1 of such a path carries `folders`, as `sylo mac files-share`'s does: a file in a folder set to see Deny or Ask, or in a place in no folder of theirs, is `not_allowed` before anything is read, and nothing reaches the page. The model reads the words `files-share` gives the same answer, for the computer that answered: `Their Mac won't hand out that file: it is in a folder they keep Sylo out of, or in a place the Mac keeps to itself.` and the hint `Don't try another way; tell the person which file the Mac wouldn't hand out.`. A host before device-host 1.19 refuses `folders` as `invalid_args` having read nothing, which reads as a Mac that doesn't offer the op. A folder setting is one the person made, not a gate, so it holds in every mode.

**Unchanged.** A path the person named is read in any folder, as rule 99 says, in every mode. In the default mode a path they did not name is refused before the computer is called, as before. The definitions, help pages, typed tools and the prompt.
