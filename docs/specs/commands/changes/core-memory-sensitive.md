# `sylo memory` keeps what is sensitive of the person, and refuses only a secret

- **PR:** #4552
- **Rules:** none added; 245 amended in place; no flag, error code or wire change; the client protocol's rule 372 is amended beside it (change `core_memory_sensitive`); lab only, as rule 245 is; deep-gated (the person's sensitive words in the prompt)

Rule 245's `not_allowed` no longer names the sensitive floor. An entry a write would make is refused when its words have the shape of a secret in itself: the number of a card, an account or an id, a code or a password with its value, an exact address, an email or a phone number ("Not saved: that holds a card, account or id number, an exact address, a credential or a way to reach somebody, which memory never carries.", with the hint to say the fact without it and that their details are kept with `sylo details`, a login in their vault).
A fact that is only sensitive (a condition, an allergy, a medicine, a dose, money, family, belief) is kept as any other. The rest of rule 245 stands: Remember off, a topic the person leaves out, words that read as an order, whose turn may write, and that a turn with outside content in view may only remove.
