# Your Sylo does not see the Drive's Trash

- **PR:** #4422
- **Rules:** no new rule number; amends the `files` commands and the references a message or a task makes to a file, in place
- **Deep-gated:** yes

An item in the Drive's Trash (client protocol, change `drive_trash`), and everything under a trashed folder, is not in the Drive for your Sylo: `sylo files list`, `read`, `info`, `move` and
`save` into a path do not find it, a save to a path whose folder is trashed makes a new live folder (a trashed folder holds no name), search by meaning over a file's words does not return it, a task's
reach (rule 774) does not include it and a message's `file` naming a trashed file reads as gone. One check enforces it: the tree treats a trash root and its subtree as absent for every lookup except
Trash's own list, restore and delete, which are the person's from their devices.

There is still no command that deletes or trashes: only the person does.
