# In the staging build a linked computer starts with Remote on

- **PR:** #3220
- **Rules:** rules 32 and 62 in the staging build only; no new rule number, op, code or frame member, no client protocol minor; deep-gated

A host compiled for the staging channel (`SYLO_UPDATE_CHANNEL=staging`, the same compile-time choice that turns the other safety gates off) turns Remote on for the computer
once, at the link or, for a host linked before this, at its first start: the person's yes to linking is the yes, as it is for the Sylo folder, so the person does not go to each
computer to turn it on. It is tried once only (a marker written before Remote is touched), so a Remote the person turns off on that computer stays off, and turning it on again
is still the native confirmation of rule 32. Nothing the server, a file, a frame or a call says can turn it on, and no folder setting moves: the folders the person chose,
Deny included, and the places rule 23 protects keep their settings. The operating system's own prompts are not raised: with no Full Disk Access a session in a place macOS
guards stays listed `, needs folder access <place>` and its read or send is `folder_access` (rule 62), which is the computer's "needs access" state. The production build,
a build with no channel and every test start with Remote off as written.

**Needs a desktop release to reach a Mac.**
