# Production takes a device host that proves itself

- **PR:** #4748
- **Rules:** none renumbered; Security considerations, "Who approves on a device host", amended in place; no new rule number, command, error code or wire change

The paragraph said production takes no host until hosts prove themselves with a key their device holds and sign approvals of action objects. Both exist (the client protocol, rules 972 to 977; the crypto objects spec, rules 238 to 243), and production's edge now takes a host on those terms: only with a host proof, and a send or a delete only on the device's signed approval of the action object. A local or staging deployment still links a host on trust and takes its grant. No definition, help page or refusal changes: `sylo mac` and `sylo remote` are offered to a production account exactly as the catalogue offers them elsewhere, once a host is linked.
