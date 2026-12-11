# `sylo browser fill` makes a login at a new password's field; the stop says when no device can open the Vault

- **PR:** #5446
- **Rules:** 274 and 275 added; 105 amended in place
- **Deep-gated:** yes

Lab only. Rule 274: `sylo browser fill` at a new password's field makes the password in the crypto core, fills it and keeps the login; `--account` names the account the form was made with; the task reads one fixed
line that names the site and never the password. Rule 105 amended: the refusal of text in a password's field says, in lab, to use `sylo browser fill` and never to invent or type a password. Rule 275: a sign-in whose
Vault request finds a connected full device that cannot open the Vault stops `no_vault_check` with its own words; `no_device` keeps its words for no full device connected.

Lab only, a later amendment to rule 274: the sign-in typing gate (`signInTyping`) no longer refuses the task's typing of the account's name into a textbox of a form that takes a new password, read from structure alone (a listed password field, no field marked `fills-*`). A form with a marked field, an identifier step and the default mode refuse as before.
