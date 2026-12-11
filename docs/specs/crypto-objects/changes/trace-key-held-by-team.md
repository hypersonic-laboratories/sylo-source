# The trace key is the team's, one for every account a deployment lists

- **PR:** (this PR)
- **Rules:** rule 144 reworded in place; no new rule number, operation, error code or tag; no vector changes

Rule 144 said whoever owns the traced account keeps the trace key, which read as the person whose turns are traced. It is the team that runs
the deployment: one key for every account the deployment lists, so a listed person agrees that the team may read their traces and does not
hold the key (client protocol, rule 650, as changed by `production-traces`). Nothing about the key, its file or the seal changes.
