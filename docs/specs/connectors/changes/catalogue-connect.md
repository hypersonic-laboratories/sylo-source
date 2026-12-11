# Any app of the catalogue: Composio's toolkits connect from Settings and from chat

- **PR:** #5242
- **Rules:** 132 to 141 (new, 141 unused); 43, 45, 72, 87 and 117 amended in place

Every toolkit of the recorded Composio catalogue connects through a generic entry made from its row (rule 133), with its auth config found or made at Composio by name in place
of an env var (rule 134), a record that carries what made it (rule 135) and a class read for tools no scope table covers (rule 136). Managed and open-registration rows connect;
pasted-key rows and rows that need an app of ours say they are not available yet (rules 138 and 139). It is off where `COMPOSIO_CATALOGUE` is unset, which production leaves
(rule 137). New operations `generic_entry` and `check_catalogue`, with vectors; new codes `own_app_needed` and `invalid_catalogue`. Nothing here changes the version number: no peer reads a connectors version.
