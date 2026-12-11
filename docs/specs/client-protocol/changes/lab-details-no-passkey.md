# In lab, Personal Info saves with no passkey check

- **Rules:** 978 and the Settings form (rule 827 to 835), under the settled `no_gates` capability; no wire member, no capability, no client protocol minor

On a device whose connection settled `no_gates` (the edge settles it only for lab accounts, and only local, preview and staging builds offer it), saving Personal Info does not ask for the passkey check of rule 821: the Settings form and a details card still pending from before write with `detail_op` (rule 829), which carries no proof. A Vault login, a card and the autonomy level keep the passkey check; the default mode keeps rule 978 as written. Personal Info is the profile record, not the Vault's logins or cards.
