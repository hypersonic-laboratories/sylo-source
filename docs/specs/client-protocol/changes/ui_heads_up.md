# A reply may hold a HeadsUp block: up to three things that need the person now, each with its act and Not now

- **PR:** #3897
- **Rules:** capability `ui_heads_up` (`CAPS`), no new minor and no new rule number; the `sylo-ui` grammar gains one component, `HeadsUp`
- **Deep-gated:** no

The lab mode's Heads-up tells the person only what is new and needs them, at most three things at a time. With the capability `ui_heads_up`:

- A block of `sylo-ui` may hold `HeadsUp(rows)`, at most three rows. A row is `[kind, title, detail?, source, time?, act, later]`: `kind` and `source` are the Brief's (`BRIEF_KINDS`,
  `BRIEF_SOURCES`), `time` is the deadline in the person's words ("by 6 pm"), and `act` and `later` are each `[label, words]`: what the button says, and the words a tap sends as the
  person's own message. The suggested act is one of draft a reply, pay, remind me at a time, keep it, ask for another; `later` is "Not now". A tap sends words like any button's
  (rule 273): it approves, pays and sends nothing by itself, and a payment still waits on the device's own confirmation.
- Code writes every row: which things, their order (soonest deadline first), their number and the buttons. The model only says what each is (its kind, its deadline and its one act).
  An item of the person's own notes is never one.
- A connection that did not say the capability reads the block as plain text, one line a thing: its title, its detail and its deadline. One that says only `ui_brief` or `ui_map`
  is sent a `HeadsUp` block as plain text.
- `sylo ui show` does not print `HeadsUp`: it is written by code, never by the model's own block.
