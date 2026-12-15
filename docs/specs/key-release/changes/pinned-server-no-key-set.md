# An install pinned to a person's own server takes no key set from its build

- **PR:** (this PR)
- **Rules:** rule 5 amended in place; no new rule number, code or operation
- **Deep-gated:** yes

Rule 5 said every device takes its environment's key set from its own build. A device whose install the person pointed at a server they run
(the crypto objects spec, rule 365) checks under the same environment name as a store build, so it would have taken that environment's
built-in set and sealed deposits and Locked passwords to Sylo's own key-release Worker, which that server cannot reach. From this change
such an install never takes its build's set; in this version the server offers none, so the install seals no deposit, checks no receipt and
offers no Locked password. A self-hosted server's own components take no built-in set either. A later change takes the set from the
server's proof, checked against the pin like the rest of it.
