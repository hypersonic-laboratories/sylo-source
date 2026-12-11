# A coding run is offered no `sylo` tool until a runner exists

- **PR:** #4008
- **Rules:** 234 amended in place; no new rule number, wire change, client protocol minor or capability; deep-gated with the device-host change `host-run-terminal-config`

A coding run is the person's own session (the device-host spec, rule 43) and has no server of the host's, so the `sylo` tool of rule 234 is not offered to its model. The fixed answer `Sylo commands are not available in Remote yet, so nothing ran.` (`COMMANDS_OFF`) stays for an old host that still offers the tool and calls it. What a coding run may use, once commands run, is added with that change.

Rule 175 amended in place: a host runs every Remote start in full auto, which is for the person's own runs on their own computer. So the desk (`RemoteDesk`, one boundary each) refuses, before any host call, a start or words that would taint a run (`CommandCall.steered`) and any start aimed at the box's code host, as `refused`, `not_allowed`, detail `mode`. A run that read outside content by itself is still denied its tool requests as before. No new rule number, frame, code or capability.
