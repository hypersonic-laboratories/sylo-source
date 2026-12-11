# In a loop mode, a start in a folder name that fits two of the person's folders asks which

- **PR:** this one
- **Rules:** one exception to the loop-mode rule that a refusal never asks the person (no new flag, no wire change, no client protocol minor or capability)

**Rule.** In a loop mode, a `sylo remote start` in clean work whose folder is a bare name (no `~/` and no path with a parent the person did not say) that fits the last segment of two or more of the person's folders, across all their connected computers, and whose folder is one of them, starts nothing and answers `not_allowed` with detail `same_name` and the folders as `candidates` (at most four). Its hint tells the model to ask which folder they mean, in one short message that lists each as a choice, and to start it once they pick. A folder the person said in full, a name that fits one folder, and a listing that is not whole (a computer did not answer) all start as before. Work that read outside content keeps the older folder checks. The default mode is unchanged: its start never reached this check.

The check lives in `apps/edge/src/remote-commands.ts` (`sameNameFolders`) and only ever refuses.
