# An update that adds a schedule gets it signed from the update sheet

- **PR:** #6312
- **Rules:** 1094 amended in place; no frame, member or capability changes
- **Deep-gated:** yes

An update of a Hub app that adds a schedule waits for the person's Update (rule 1087), and the sheet that asks lists it ("Run refresh every 6h"). The sheet has only the pod's list, not the new version's manifest, so nothing was signed there and
the schedule ran only while a client was connected. The device that pressed Update now signs it when the version it allowed is installed and its files are here and checked against the registry's hash: one `app_routine` for each entry that has a
signed form and that the sheet showed. The list is the pod's word and the manifest is what the device verified, so the two must agree on the function and the times: an entry the sheet did not show is not signed for, and the app's page offers it as before.
A schedule that did not change keeps the routine it has.
