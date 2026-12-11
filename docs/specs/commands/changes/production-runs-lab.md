# Production runs the lab mode for everyone

- **PR:** #4723
- **Rules:** none new and none amended; no command, flag, error code or wire change; no client protocol minor or capability

Production's edge names `lab` as its deployment's default loop mode, and a Sylo on a computer under a production account runs it too. The rules and change notes
that give something to "the lab mode" therefore hold in production as they do on staging, and where an earlier note says production refuses lab, refuses every
mode or never runs it, read: a production that does not name `lab` as its default. Production still takes no other mode and no per-account choice.
`docs/architecture/loop-modes.md`, "In production", has the rule.
