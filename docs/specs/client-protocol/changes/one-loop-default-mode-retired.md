# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** 172, 222 to 233, 269, 372, 593, 827 to 835, 845, 877 to 881, 978, 1028, 1078, 1087 to 1094, 1096 to 1098, 1117, 1127 to 1142 and 1164 (no rule is renumbered here; no frame, member, value or capability changes with this file, so it takes no name in `caps.ts`)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). Wherever this spec or a change file gives two
behaviours, one for the default mode and one for the lab mode (also written "a lab-family mode", "with no gates" or "a deployment that runs a lab
mode"), the lab one is the rule and the default one is retired. Nothing new is specified for the retired side.

What stands, as the pillars of `AGENTS.md`: the secret never crosses to the model (rules 598 and 819 to 824); the passkey confirmations of rules 222,
821 and 822; a payment's confirm on the person's device; the origin of a message (rules 269 and 1028: typed, dictated, tapped, imported, and which
device or channel it came from), kept as the statement of who the person is and no longer as the source of "limited work"; and the person's own
settings.

**Dead text, for the deletion that follows:**

- **The capability `no_gates`.** A device offers it and the server settles it for an account in lab; with one loop every connection behaves as one
  that speaks it. The name stays in `caps.ts`, as the ledger never drops one, and nothing reads it: rule 593's two sides (asks once, or never asks)
  become the one that never asks, with each login's own switch and the person's level still deciding a Vault fill.
- **The autonomy level as a gate on work:** 222 to 233 and the Settings form of 827 to 835 where they describe what a level holds, asks or lets go.
  The level stays as the person's setting for whether a Vault fill asks on their device first; the passkey checks of 821 and 822 stay.
- **A coding program's question, reminders and Personal Info held by who asked:** the default sides of 845, 877 to 881 and 978.
- **"Only where a loop mode is in effect":** 172, 372, 1078, 1087 to 1094, 1096 to 1098, 1117 and 1164 offer frames "in lab" or "where a lab mode
  runs"; the condition goes and the frames stand. Ghost chats and Uncensored chats (1127 to 1142) are offered by the place (a deployment), not by a
  mode, and a ghost keeps no "limits of work with outside words in view".
- **The dev route's Loop mode section** of the developer screen, and any text on choosing a mode for an account.

The deletion rewrites these rules in place in `v1.md`, removes the retired half and takes no rule number or capability for it.
