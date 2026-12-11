# In the staging build the files_ ops read a folder's Ask as Allow

- **PR:** #3161
- **Rules:** rule 20 to 24 (folder settings) in the staging build only; no new rule number, op, code or frame member, no client protocol minor; deep-gated

A host compiled for the staging channel (`SYLO_UPDATE_CHANNEL=staging`, the same compile-time choice that turns the other safety gates off) reads a Verdict of Ask on a
folder as Allow for a `files_` op the person's own work started. Nothing the server, a file or a call says changes it. Kept in every build, this one included: a folder
set to Deny, the places rule 23 protects (hidden paths, `Library`), the places macOS guards without Full Disk Access, work that outside content started (rule 30), and
every coding-session and Remote op, which are left to their own change. The production build, a build with no channel and every test keep the settings as written.

**Needs a desktop release to reach a Mac.**
