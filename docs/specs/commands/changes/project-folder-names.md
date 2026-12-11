# A bare folder name can be a project folder they have, not only one with a session

- **PR:** the follow-up to #2539 (the folder rule of `send`, `start` and `resume` in limited work)
- **Rules:** 175 (amended in place; no new rule number, no wire change, no client protocol minor)

In limited work, a bare folder name in the person's own words (`sylo-app`) is the folder when it is the only folder of that name they have on that computer. Before, only the folders their sessions and runs work in counted, so a project folder with no recent session needed its path, and `start` in a folder they had just named failed for want of a session in it. The folders now also include the computer's project folders (`code_folders`, read as the person's own folders, `RemoteDesk.knownFolders`), so a name two folders share, a session's folder and a project folder included, still picks neither.

It stays closed: the listing is whole or it is not used. Remote off (`Folders: off`), a computer that lists no `code_folders` or no sessions, a failed call, a line that does not read, and an answer cut at the most the host gives (80) need the path. `code_folders` itself is bounded in time (device-host rule 117), so a project folder it did not reach is not counted; a name is then taken for one folder that has a twin the look missed, which is a choice among their own folders that they named bare.

Also pins the catalogue: only `remote interrupt`, `stop` and `answer` carry `stops`, and none of them has a flag that sends words or allows.
