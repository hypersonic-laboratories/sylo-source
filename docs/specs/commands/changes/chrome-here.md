# A task that names no browser goes to the Chrome on the computer the person is writing from, and an offline choice falls through to the one that is connected

- **PR:** #2222
- **Rules:** 140 (amended in place; no new rule number, action or flag, no wire change, no client protocol minor; deep-gated)

Which of their Chromes a task uses, when it names none, is chosen in one place (`pickChrome`, `apps/edge/src/box/mac-route.ts`) and the first match wins:

1. A browser the task named with `--in`: that one while it is connected, else none.
2. A browser the task already chose: that one while it is connected, else none. It never moves to another Chrome.
3. The Chrome on the computer the person wrote the message from, when that computer has one linked (the Chrome hosts whose reported `machine` is the computer's id; the desktop app's `+m.` mark or the only online Mac's host id says which computer). One connected: it. Two on that computer: the one chosen in Settings among them, else the question. None connected: none, and the task never goes to another computer's Chrome.
4. The Chrome chosen in Settings, while it is connected. When it is not connected the choice is passed over, not a refusal.
5. The only Chrome connected.
6. Otherwise two or more are connected and nothing decides between them: the existing `several` refusal, so Sylo asks which. None connected: `none`.

A message from the phone or the web carries no computer, so rule 3 does not apply and Settings decides. The one Chrome line still serves one browser at a time (`other_browser` is unchanged). Every refusal's words, and the rule that a task their own words did not start never uses their Chrome, are unchanged; nothing here moves a task to Sylo's own browser. The log line `box.link` says `picked` with `by` one of `named`, `own`, `here`, `saved`, `only`, or the refusal word, and never a host or machine id.
