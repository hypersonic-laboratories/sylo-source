# A custom connector's accounts, each named and chosen by `--account`

- **PR:** #5833
- **Rules:** 269 and 271 amended in place; one new flag on `sylo app remove` (`--account`), `--account` on `run` and `act` now read for a custom tool, no new action, gate or wire change

**Rule 269.** With no words, a search's line for a custom server with several accounts goes on `; accounts: ` and each account's name, numbered as the connectors spec's rule 11 numbers equal labels. `sylo app run` and `sylo app act` of a custom tool go through the account `--account` names (in any case; one the server doesn't have is `not_found` with nothing sent), else the server's first that serves the tool's class, as before; an `act`'s approved object names that account's connection and is carried out through it alone, where it was carried out through whichever account served the class.

**Rule 271.** `sylo app remove --name x-quoll --account "QUOLL #2"` removes that one account; without `--account` every account of the server goes, as before.

**What it costs.** Nothing in the prompt: `--account` was already a flag of `run` and `act`, and `remove` is hidden.
